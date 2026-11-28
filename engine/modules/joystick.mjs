// USB joystick module (docs/JOYSTICK.md): the native helper reads joysticks and gamepads (gilrs, IOHIDManager on macOS)
// and sends axis moves; the stick steers pan/tilt of the desk selection's moving heads through fixture.set, the same path
// as the desk's on-screen pad, MCP and the APC40 knobs. Read in the engine, so it works whichever window is in front.
// Nothing runs per engine tick: a 20 Hz timer runs only while the stick is pushed past its dead zone.
import {PROFILE_DEFS} from '../model.mjs';import {advancePosition,stickVector} from '../../public/joystick.js';
export const SPEEDS={fine:.025,normal:.1,fast:.25};
export const STEP_MS=50;
// Buttons by HID button number (the number printed on the stick). Defaults from the operator's Extreme 3D Pro
// (2026-11-20): button 3 selects the next moving head of the group, button 4 the previous one. show.settings.modules.
// joystick.buttons overrides them ({"3":"next","4":"back"}; "none" turns one off).
export const BUTTON_ACTIONS=['none','next','back','fine','normal','fast','group','home'];
// Plus 'position:<point id>' (recall a saved position) and 'beam:<beam preset id>' (apply a saved beam look).
export const BUTTON_ACTION_PATTERN='^(none|next|back|fine|normal|fast|group|home|(position|beam):[a-zA-Z0-9_-]{1,64})$';
// Speed buttons (operator, 2026-11-20): 6 = Fine, 1 (the trigger) = Normal, 5 = Fast.
// Button 2 (the thumb button) is quick select: it selects the group in quickGroup, by default the operator's audience
// heads (group `audience`, Audience MH7s), 2026-11-20.
// The base's top row 8 / 10 / 12 are position buttons (8 = home) and its bottom row 7 / 9 / 11 beam buttons, chosen
// in Settings (operator, 2026-11-20).
export const DEFAULT_BUTTONS={1:'normal',2:'group',3:'next',4:'back',5:'fast',6:'fine',8:'home'};
export const DEFAULT_QUICK_GROUP='audience';
const HID_BUTTON_PAGE=0x90000;
// The base dial (throttle) of the Extreme 3D Pro reports HID Generic Desktop Slider (0x10036): +1 at the dial's 0 and −1
// at its 100 (measured 2026-11-20: +0.99 … −0.96), so the level is flipped and its last 2.5% at each end count as 0/100.
export const DIAL_CODE=0x10036;
export const dialLevel=v=>Math.max(0,Math.min(1,((1-Math.max(-1,Math.min(1,Number(v)||0)))/2-.025)/.95));
const PICKUP=.03;
// The top hat is four on/off switches (gilrs DPadUp/Down/Left/Right, measured 2026-11-20). Held, up/down moves zoom and
// right/left focus of the selected fixtures that have them, at a rate set by the speed buttons (full range in 20 s on
// Fine, 5 s on Normal, 2 s on Fast); a tap is one 50 ms step. Up = zoom value up, right = focus value up.
export const HAT={DPadUp:['zoom',1],DPadDown:['zoom',-1],DPadRight:['focus',1],DPadLeft:['focus',-1]};
export const HAT_RATES={fine:.05,normal:.2,fast:.5};
export class Joystick{
 constructor(engine,io,{stepMs=STEP_MS}={}){
  this.engine=engine;this.io=io;this.stepMs=stepMs;this.devices=new Map();this.axes={x:0,y:0};this.timer=null;this.targets=null;this.key='';this.last=0;this.queue=Promise.resolve();this.moves=0;this.warned=false;this.dialAt=undefined;this.dialOn=false;this.dialRev=-1;this.dialMoves=0;this.dialNext=null;this.dialBusy=false;this.hatHeld=new Map();this.hatTimer=null;this.hatState=null;this.hatKey='';this.hatBusy=false;this.hatMoves=0;
  this.offs=[
   io.on('joystick',m=>this.device(m)),
   io.on('axis',m=>this.axis(m)),
   io.on('button',m=>this.button(m)),
   // A restarted helper starts with the joystick closed: its device list is the cue to open it again.
   io.on('devices',()=>this.configure()),
   io.on('stopped',()=>{this.stop();if(this.devices.size)this.engine.log('Joystick lost with the helper; it reconnects when the helper is back');this.devices.clear();}),
  ];
  this.configure();
 }
 cfg(){return this.engine.show.settings.modules?.joystick??{}}
 speed(){const s=this.cfg().speed;return SPEEDS[s]??SPEEDS.normal}
 configure(){this.io.send({op:'joystick.open'})}
 device(m){
  const id=Number(m.id);if(!Number.isFinite(id))return;
  if(m.connected){const d={name:String(m.name??'USB joystick').slice(0,80),vendor:m.vendor??null,product:m.product??null};const had=this.devices.has(id);this.devices.set(id,d);if(!had)this.engine.log(`Joystick connected · ${d.name}`)}
  else{const d=this.devices.get(id);this.devices.delete(id);if(d)this.engine.log(`Joystick disconnected · ${d.name}`);if(!this.devices.size){this.axes={x:0,y:0};this.stop()}}
 }
 // X/Y of the main stick. gilrs reports up as +1, so forward tilts up as on the on-screen pad (invertY flips it).
 axis(m){
  const v=Math.max(-1,Math.min(1,Number(m.value)||0));
  if(Number(m.code)===DIAL_CODE){this.dial(dialLevel(v));return}
  if(m.axis==='LeftStickX')this.axes.x=v;else if(m.axis==='LeftStickY')this.axes.y=v;else return;
  if(this.moving()&&!this.timer){this.last=Date.now();this.targets=null;this.timer=setInterval(()=>this.step(),this.stepMs);this.timer.unref?.();this.step()}
 }
 // A press runs the button's action; releases do nothing. The HID code is usage page 9 + button number.
 button(m){
  if(HAT[m.button]){this.hat(m.button,!!m.pressed);return}
  if(!m.pressed)return;const n=Number(m.code)-HID_BUTTON_PAGE;if(!(n>0&&n<256))return;
  const action=(this.cfg().buttons??{})[n]??DEFAULT_BUTTONS[n];this.lastButton={button:n,action:action??'none'};
  if(action==='next'||action==='back')this.stepHead(action);
  else if(SPEEDS[action])this.setSpeed(action);
  else if(action==='group')this.quickSelect();
  else if(action==='home')this.home();
  else if(action?.startsWith('position:'))this.recall('point.recall',action.slice(9),'position');
  else if(action?.startsWith('beam:'))this.recall('beam.apply',action.slice(5),'beam look');
 }
 // Hat held: a 20 Hz timer runs only while a direction is held (one step at once, so a tap nudges).
 hat(dir,down){
  if(this.cfg().hat==='none')return;
  if(down)this.hatHeld.set(dir,HAT[dir]);else this.hatHeld.delete(dir);
  if(!this.hatHeld.size){clearInterval(this.hatTimer);this.hatTimer=null;this.hatState=null;return}
  if(!this.hatTimer){this.hatState=null;this.hatTimer=setInterval(()=>this.hatStep(),this.stepMs);this.hatTimer.unref?.();this.hatStep()}
 }
 // Each selected fixture that has the attribute moves from where it is now (programmer value, else on stage), kept
 // here between steps; fixtures at the same value go in one fixture.set. One batch in flight at a time.
 hatStep(){
  const e=this.engine,key=e.selection.ids.join(',');if(!this.hatState||key!==this.hatKey){this.hatState=new Map();this.hatKey=key}
  const byId=new Map(e.show.fixtures.map(f=>[f.id,f])),frames=e.raw??e.frames,step=(HAT_RATES[this.cfg().speed]??HAT_RATES.normal)*this.stepMs/1000,sends=new Map();
  for(const [attr,sign] of this.hatHeld.values())for(const id of e.selection.ids){
   if(!PROFILE_DEFS[byId.get(id)?.profile]?.attributes?.includes(attr))continue;const k=id+'|'+attr;
   const cur=this.hatState.get(k)??e.overrides[id]?.[attr]??frames.find(x=>x.id===id)?.[attr]??0,next=+Math.max(0,Math.min(1,cur+sign*step)).toFixed(4);
   if(next===cur)continue;this.hatState.set(k,next);const v=attr+'|'+next,b=sends.get(v)??{ids:[],values:{[attr]:next}};b.ids.push(id);sends.set(v,b)}
  if(!sends.size||this.hatBusy)return;this.hatBusy=true;this.hatMoves++;
  Promise.all([...sends.values()].map(b=>e.command('fixture.set',{ids:b.ids,values:b.values},{lean:true}))).catch(err=>e.log('Joystick hat: '+err.message)).finally(()=>{this.hatBusy=false});
 }
 // Quick select: the whole group becomes the selection and the active group (selection.group, as clicking its pill),
 // so the stick, buttons 3/4, dial and hat then work on it. Nothing changes on stage.
 quickSelect(){
  const e=this.engine,group=this.cfg().quickGroup??DEFAULT_QUICK_GROUP;
  if(group!=='all'&&!e.show.groups.some(g=>g.id===group)){e.log(`Joystick quick select: group “${group}” is not in this show; choose one in Settings → Modules`);return}
  this.queue=this.queue.then(()=>e.command('selection.group',{group},{lean:true})).catch(err=>e.log('Joystick quick select: '+err.message));
 }
 // Home: every selected moving head goes to its own calibration home (heads at the same home share one fixture.set).
 home(){
  const e=this.engine,byId=new Map(e.show.fixtures.map(f=>[f.id,f])),sends=new Map();
  for(const id of e.selection.ids){const f=byId.get(id);if(!PROFILE_DEFS[f?.profile]?.moving)continue;const [pan,tilt]=f.calibration?.home??[.5,.5],k=pan+'|'+tilt,b=sends.get(k)??{ids:[],values:{pan,tilt}};b.ids.push(id);sends.set(k,b)}
  if(!sends.size){e.log('Joystick home: select moving heads first');return}
  for(const b of sends.values())this.queue=this.queue.then(()=>e.command('fixture.set',b,{lean:true})).catch(err=>e.log('Joystick home: '+err.message));
 }
 // A saved position (point.recall) or beam look (beam.apply) on the selection; fixtures it has nothing for are skipped.
 recall(name,id,what){
  const e=this.engine,ids=e.selection.ids,pool=name==='point.recall'?e.show.points:e.show.beamPresets;
  if(!(pool??[]).some(p=>p.id===id)){e.log(`Joystick: the ${what} “${id}” is not in this show; choose one in Settings → Modules`);return}
  if(!ids.length){e.log(`Joystick: select fixtures first for the ${what}`);return}
  this.queue=this.queue.then(()=>e.command(name,{id,ids},{lean:true})).catch(err=>e.log(`Joystick ${what}: `+err.message));
 }
 // Saved in the show like the Settings choice (modules.set), so the desk shows it and it survives a restart.
 setSpeed(speed){if((this.cfg().speed??'normal')===speed)return;this.queue=this.queue.then(()=>this.engine.command('modules.set',{joystick:{speed}},{lean:true})).then(()=>this.engine.log(`Joystick speed · ${speed}`)).catch(err=>this.engine.log('Joystick: '+err.message))}
 // One moving head at a time from the selected group (all moving heads when none is chosen), in group order, wrapping
 // round. From a single head in the list it moves one along; otherwise next starts at the first and back at the last.
 // Plain selection.set: no Highlight, nothing lit, nothing changes on stage. The stick then steers just that head.
 stepHead(direction){
  const e=this.engine,group=e.selection.group,members=group&&group!=='all'?e.show.groups.find(g=>g.id===group)?.fixtures:null,byId=new Map(e.show.fixtures.map(f=>[f.id,f]));
  const list=(members??e.show.fixtures.map(f=>f.id)).filter(id=>{const f=byId.get(id);return f&&f.enabled!==false&&PROFILE_DEFS[f.profile]?.moving});
  if(!list.length){this.engine.log(`Joystick: no moving heads in ${group?'group '+group:'the rig'}`);return}
  const cur=e.selection.ids.length===1?list.indexOf(e.selection.ids[0]):-1,i=cur<0?(direction==='next'?0:list.length-1):(cur+(direction==='next'?1:-1)+list.length)%list.length;
  this.queue=this.queue.then(()=>e.command('selection.set',{ids:[list[i]],...(members?{group}:{})},{lean:true})).catch(err=>e.log('Joystick: '+err.message));
 }
 // The dial sets the intensity of the selected fixtures, only once it is moved and only after it picks up their level
 // (the first selected fixture's programmer value, else what is on stage): until the dial passes that level nothing
 // changes, so a dial left anywhere never makes the lights jump. A new selection has to be picked up again. It ends
 // Highlight, which would hide the level. It is
 // fixture.set like the desk's intensity slider, so limits (face lights 12%), master and blackout still apply on top.
 dial(level){
  const prev=this.dialAt;this.dialAt=level;if(this.cfg().dial==='none')return;
  const e=this.engine,ids=e.selection.ids;if(!ids.length){this.dialOn=false;return}
  if(this.dialRev!==e.selection.revision){this.dialRev=e.selection.revision;this.dialOn=false}
  if(prev===undefined||Math.abs(level-prev)<.004)return;
  if(!this.dialOn){const id=ids[0],cur=e.overrides[id]?.intensity??(e.raw??e.frames).find(x=>x.id===id)?.intensity??0;
   if(Math.abs(level-cur)>PICKUP&&(prev-cur)*(level-cur)>0)return;this.dialOn=true}
  // Highlight holds the selection at full on top of the programmer, so the dial would change nothing visible: moving
  // the intensity dial ends Highlight (and find mode), as setting a level by hand means the operator wants to see it.
  if(e.highlight&&!this.dialBusy&&!this.dialNext){this.dialBusy=true;e.command('highlight.set',{enabled:false},{lean:true}).then(()=>e.log('Joystick dial: Highlight off so the dial level shows')).catch(err=>e.log('Joystick dial: '+err.message)).finally(()=>{this.dialBusy=false;this.queueDial(ids,+level.toFixed(3))});this.dialMoves++;return}
  this.dialMoves++;this.queueDial(ids,+level.toFixed(3));
 }
 // One fixture.set in flight at a time; while it runs only the newest dial value waits, so a fast turn never queues up.
 queueDial(ids,intensity){
  const waiting=!!this.dialNext;this.dialNext={ids:[...ids],intensity};if(waiting||this.dialBusy)return;
  const run=()=>{const n=this.dialNext;this.dialNext=null;if(!n){this.dialBusy=false;return}this.dialBusy=true;
   this.engine.command('fixture.set',{ids:n.ids,values:{intensity:n.intensity}},{lean:true}).catch(err=>this.engine.log('Joystick dial: '+err.message)).finally(run)};
  run();
 }
 vector(){const flip=this.cfg().invertY?1:-1;return stickVector([this.axes.x,this.axes.y*flip])}
 moving(){const v=this.vector();return !!(v.x||v.y)}
 // Selected moving heads with where they point now (programmer value first, then what is on stage).
 heads(){
  const e=this.engine,frames=e.raw??e.frames,byId=new Map(e.show.fixtures.map(f=>[f.id,f]));
  return e.selection.ids.map(id=>{const f=byId.get(id);if(!PROFILE_DEFS[f?.profile]?.moving)return null;const fr=frames.find(x=>x.id===id),o=e.overrides[id]??{};
   return {id,position:{pan:o.pan??fr?.pan??.5,tilt:o.tilt??fr?.tilt??.5},sent:null,calibration:{panRange:f.calibration?.panRange??[0,1],tiltRange:f.calibration?.tiltRange??[0,1]}}}).filter(Boolean);
 }
 step(){
  const now=Date.now(),dt=Math.min(.1,(now-this.last)/1000);this.last=now;
  if(!this.moving()){this.stop();return}
  // The selection changed mid-move: carry on with the new heads from where they are now.
  const key=this.engine.selection.ids.join(',');if(!this.targets||key!==this.key){this.targets=this.heads();this.key=key;if(!this.targets.length&&!this.warned){this.warned=true;this.engine.log('Joystick: select moving heads to steer them')}}
  if(!this.targets.length)return;this.warned=false;
  const v=this.vector(),speed=this.speed();
  for(const t of this.targets){const p=advancePosition(t.position,v,dt,speed,t.calibration);if(p.pan===t.position.pan&&p.tilt===t.position.tilt)continue;t.position=p;this.send(t.id,p)}
 }
 send(id,p){this.moves++;const values={pan:+p.pan.toFixed(5),tilt:+p.tilt.toFixed(5)};this.queue=this.queue.then(()=>this.engine.command('fixture.set',{ids:[id],values},{lean:true})).catch(err=>this.engine.log('Joystick: '+err.message))}
 stop(){clearInterval(this.timer);this.timer=null;this.targets=null;clearInterval(this.hatTimer);this.hatTimer=null;this.hatHeld?.clear();this.hatState=null}
 summary(){return {connected:[...this.devices.values()],speed:this.cfg().speed??'normal',invertY:!!this.cfg().invertY,moving:!!this.timer,moves:this.moves,buttons:{...Object.fromEntries(Object.entries(DEFAULT_BUTTONS).map(([k,v])=>[k,v])),...(this.cfg().buttons??{})},lastButton:this.lastButton??null,dial:{action:this.cfg().dial??'intensity',level:this.dialAt===undefined?null:+this.dialAt.toFixed(3),pickedUp:this.dialOn,moves:this.dialMoves},quickGroup:this.cfg().quickGroup??DEFAULT_QUICK_GROUP,hat:{action:this.cfg().hat??'zoom-focus',held:[...this.hatHeld.keys()],moves:this.hatMoves}}}
 live(){const d=[...this.devices.values()][0];return d?{name:d.name,speed:this.cfg().speed??'normal'}:null}
 checks(){return [{id:'joystick',label:'USB joystick',state:this.devices.size?'pass':'warn',detail:this.devices.size?[...this.devices.values()].map(d=>d.name).join(', '):'No joystick connected'}]}
 close(){this.stop();for(const off of this.offs)off();this.io.send({op:'joystick.close'});this.devices.clear()}
}
