// MIDI (docs/MIDI-AND-SOUND.md): a virtual "StageLight" output port that ProPresenter and other apps can map notes from,
// and native controllers (APC40 mkII) with a default profile the operator changes in the visual editor. Every control
// goes through the same engine commands as the desk, MCP and OSC, one at a time in the order they arrive.
import * as APC from '../controllers/apc40mk2.mjs';import {PROFILE_DEFS} from '../model.mjs';import {masterColor,padColor,quickColor} from '../../public/pad-colors.js';

export class Midi{
 constructor(engine,io){
  this.engine=engine;this.io=io;this.cycles=new Map();this.sent=[];this.apc=null;this.bank=0;this.queue=Promise.resolve();this.leds=new Map();this.last=null;this.resetKeys();this.faders=new Map();this.beat=null;
  // After the helper stops, everything it had open is gone: forget it, and the restarted helper's device list reopens
  // the virtual port and the APC40 (configure). Shift and fader pickup start over, as they do on a fresh connection.
  this.offs=[io.on('midi',m=>{if(m.port==='apc'&&Array.isArray(m.bytes))this.input(m.bytes)}),io.on('devices',()=>this.configure()),io.on('stopped',()=>{if(this.apc)this.engine.log('APC40 mkII lost with the helper; it reconnects when the helper is back');this.apc=null;this.leds.clear();this.virtualName=undefined;this.resetKeys();for(const f of this.faders.values())f.engaged=false;this.metronome()})];
 }
 cfg(){return this.engine.show.settings.modules?.midi??{}}
 // Never throws: it runs from helper events and from commands that do not await it.
 configure(){try{this.connect()}catch(e){this.engine.log('MIDI: '+e.message)}}
 connect(){
  const name=this.cfg().virtualPort===false?null:'StageLight';if(name!==this.virtualName){this.virtualName=name;this.io.send({op:'midi.virtual',name})}
  const ins=this.io.devices?.midiIn??[],outs=this.io.devices?.midiOut??[],input=ins.find(n=>/APC40 mkII/i.test(n)),output=outs.find(n=>/APC40 mkII/i.test(n));
  if(input&&!this.apc){this.apc={input,output};this.leds.clear();this.io.send({op:'midi.open',id:'apc',input,output});this.io.send({op:'midi.send',port:'apc',bytes:APC.INTRO});this.engine.log('APC40 mkII connected');this.changed(true)}
  else if(!input&&this.apc){this.apc=null;this.resetKeys();this.io.send({op:'midi.close',id:'apc'});this.engine.log('APC40 mkII disconnected')}
  if(!!this.apc!==!!this.beat||this.beatBpm!==this.bpm())this.metronome();
 }
 profile(){return APC.profile(this.engine.show)}
 // Quick cues on the pads (docs/QUICK-CUES.md): the 40 pads mapped to master.press fire the quick cue on the same pad instead.
 quickPads(){return APC.quickPads(this.engine.show)}
 quickAt(n){return (this.engine.show.quickCues??[]).find(q=>q.pad===n)}
 padNumber(c){const m=/^pad-(\d+)$/.exec(c.id);return m?+m[1]:null}
 // A note on the virtual port; GO sends turn themselves off after offMs so ProPresenter sees a clean press.
 note({note,channel=1,velocity=100},down,offMs){
  this.io.send({op:'midi.send',port:'virtual',bytes:down?[0x90|(channel-1),note,velocity]:[0x80|(channel-1),note,0]});
  this.sent.unshift({note,channel,velocity,on:down,at:new Date().toISOString()});this.sent.length=Math.min(this.sent.length,20);
  if(down&&offMs){const t=setTimeout(()=>this.note({note,channel},false),offMs);t.unref?.()}
 }
 resetKeys(){
  clearTimeout(this.shiftTimer);clearTimeout(this.bankTimer);this.shift=false;this.viewer=null;
 }
 input(bytes){
  if(!bytes.length||!bytes.every(b=>Number.isInteger(b)&&b>=0&&b<=255))return;if(bytes[0]===0xF0)return this.intro(bytes);const ev=APC.parse(bytes);if(!ev)return;
  if(ev.control==='shift'){
   clearTimeout(this.shiftTimer);this.shift=!!ev.value;
   if(this.shift)this.shiftTimer=setTimeout(()=>{this.shift=false},15000).unref();
   return;
  }
  // Latch the chord on Bank down. Either release order is safe, even with old show bindings.
  if(ev.control==='bank-lock'){
   clearTimeout(this.bankTimer);
   if(!ev.value)this.viewer=null;
   else{
    this.viewer??=this.shift?'joystick':'apc';
    this.bankTimer=setTimeout(()=>{this.viewer=null},15000).unref();
   }
   return;
  }
  this.last={control:ev.control,value:ev.value,at:Date.now()};const map=this.profile().map,action=(this.shift&&map[`shift-${ev.control}`])||map[ev.control];
  if(action&&action.do!=='none')this.run(action,ev,APC.control(ev.control),this.shift&&map['shift-'+ev.control]?'shift-'+ev.control:ev.control);
 }
 // The unit answers the introduction with its nine fader positions, which fader pickup starts from.
 intro(bytes){if(bytes[4]!==0x61||bytes.length<16)return;for(let i=0;i<9;i++)this.faders.set(i<8?`fader-${i+1}`:'master-fader',{value:bytes[7+i]/127,engaged:false})}
 slotAt(n,bank=false){const s=this.engine.show.masters.slots;return s[bank?this.bank*8+n-1:n-1]}
 run(a,ev,c,key=ev.control){
  const e=this.engine,cmd=(name,args)=>{this.queue=this.queue.then(()=>e.command(name,args,{lean:true})).catch(err=>e.log(`APC40 · ${ev.control}: ${err.message}`))};
  const press=c.kind==='pad'||c.kind==='button',down=ev.value===1,slot=a.do.startsWith('master.')?this.slotAt(a.n):a.do.startsWith('bank.')&&a.n?this.slotAt(a.n,true):null;
  if(a.do==='master.press'&&this.padNumber(c)&&this.quickPads()){const q=this.quickAt(this.padNumber(c));if(q&&press)cmd('quick.trigger',{id:q.id,down});return}
  switch(a.do){
   case 'master.press':case 'bank.press':if(slot?.cue&&press)cmd('masters.trigger',{slot:slot.id,down});else if(slot?.cue&&!press)cmd('masters.level',{slot:slot.id,level:ev.value});return;
   case 'master.sound':case 'bank.sound':if(slot?.sound&&down)cmd('masters.sound',{slot:slot.id});return;
   case 'master.kill':case 'bank.kill':if(slot?.cue&&slot.soloKill&&down)cmd('kill.set',{slot:slot.id});return;
   case 'master.release':case 'bank.release':if(slot?.cue&&down&&e.running().some(r=>r.cue.id===slot.cue))cmd('cue.release',{id:slot.cue,fade:slot.fade??0});return;
   case 'master.level':case 'bank.level':if(slot&&this.pickup(ev,this.levelOf(slot)))cmd('masters.level',{slot:slot.id,level:+ev.value.toFixed(3)});return;
   case 'palette.intensity':{
    const ids=a.group?e.show.groups.find(g=>g.id===a.group)?.fixtures:e.selection.ids;
    if(!ids?.length)return;
    const binding=JSON.stringify([a,ids,e.blind]),previous=this.faders.get(ev.control);
    if(previous?.binding!==binding)this.faders.delete(ev.control);
    const target=(e.blind?e.blindOverrides:e.overrides)[ids[0]]?.intensity??(e.raw??e.frames).find(x=>x.id===ids[0])?.intensity??0;
    if(this.pickup(ev,target,a.pickup===false)){
     // Reacquire the current level when moving between two palettes on the same group.
     for(const [control,f] of this.faders)if(control!==ev.control&&f.binding&&!f.direct&&f.group===a.group)f.engaged=false;
     cmd('palette.apply',{id:a.palette,ids:[...ids],keepManualColor:true,intensity:+ev.value.toFixed(4)});
    }
    Object.assign(this.faders.get(ev.control),{binding,group:a.group,direct:a.pickup===false});return}
   case 'fixture.intensity':{
    if(!['knob','fader'].includes(c.kind))return;
    const id=a.ids[0],f=this.faders.get(ev.control);
    if(f?.fixture!==id||f.direct!==(a.pickup===false))this.faders.delete(ev.control);
    const target=(e.blind?e.blindOverrides:e.overrides)[id]?.intensity??(e.raw??e.frames).find(x=>x.id===id)?.intensity??0;
    if(this.pickup(ev,target,a.pickup===false))cmd('fixture.set',{ids:a.ids,values:{intensity:+ev.value.toFixed(4)}});
    Object.assign(this.faders.get(ev.control),{fixture:id,direct:a.pickup===false});return}
   case 'fixture.colors':{
    if(!press)return;
    const signature=JSON.stringify(a);
    let state=this.cycles.get(key);
    if(state?.signature!==signature){state={signature,next:0};this.cycles.set(key,state)}
    if(state.down===down)return;
    state.down=down;
    if(!down&&!a.toggle)return;
    this.queue=this.queue.then(async()=>{
     const color=a.colors[state.next];
     await e.command('fixture.set',{ids:a.ids,values:{color},fade:0},{lean:true});
     state.color=color;state.next=(state.next+1)%a.colors.length;delete state.error;
    }).catch(err=>{state.error=err.message;e.log('APC40 · '+key+': '+err.message)});return}
   case 'grand':if(this.pickup(ev,e.master))cmd('master.set',{value:+ev.value.toFixed(3)});return;
   // Intensity, pan or tilt of the desk selection (pan/tilt only on moving heads). The knob picks up from the first
   // fixture's value, and again after the selection changes, so heads never jump.
   case 'selection.intensity':case 'selection.pan':case 'selection.tilt':{const k=a.do.slice(10),ids=e.selection.ids.filter(id=>k==='intensity'||PROFILE_DEFS[e.show.fixtures.find(f=>f.id===id)?.profile]?.moving);if(!ids.length)return;
    const f=this.faders.get(ev.control);if(f&&f.rev!==e.selection.revision){f.engaged=false;f.rev=e.selection.revision}if(this.pickup(ev,e.overrides[ids[0]]?.[k]??(e.raw??e.frames).find(x=>x.id===ids[0])?.[k]??0)){this.faders.get(ev.control).rev=e.selection.revision;cmd('fixture.set',{ids,values:{[k]:+ev.value.toFixed(4)}})}return}
   case 'tempo.fine':if(c.kind==='encoder'&&ev.value)cmd('tempo.nudge',{delta:ev.value*.1});return;
  }
  if(press&&!down)return;
  switch(a.do){
   case 'bank.prev':case 'bank.next':{const max=Math.max(0,Math.ceil(e.show.masters.slots.length/8)-1);this.bank=Math.max(0,Math.min(max,this.bank+(a.do==='bank.next'?1:-1)));for(const f of this.faders.values())f.engaged=false;this.changed(true);return}
   case 'scene':{const sc=e.show.scenes[(a.n??1)-1];if(sc)cmd(e.scene?.id===sc.id?'scene.release':'scene.go',e.scene?.id===sc.id?{}:{id:sc.id});return}
   case 'scene.release':cmd('scene.release',{});return;
   case 'go':{const page=e.activePage()??e.show.pages[0];if(page)cmd('page.go',{id:page.id});return}
   case 'back':cmd('page.back',{});return;
   case 'stop':cmd('cue.stop',{});return;
   case 'clear':cmd('override.release',{});return;
   // Quick select: the group becomes the desk selection, as if clicked on the desk (the device knobs then work on it).
   case 'select.group':if(a.group)cmd('selection.group',{group:a.group});return;
   case 'highlight':cmd('highlight.set',{enabled:!e.highlight});return;
   case 'blackout':cmd('blackout.set',{enabled:!e.blackout});return;
   case 'tap':cmd('tempo.tap',{});return;
   case 'tempo.nudge':cmd('tempo.nudge',{delta:a.delta??1});return;
   case 'tempo.half':cmd('tempo.scale',{factor:.5});return;
   case 'tempo.double':cmd('tempo.scale',{factor:2});return;
   case 'tempo.reset':cmd('tempo.set',{});return;
  }
 }
 levelOf(slot){const running=this.engine.running().some(r=>r.cue.id===slot.cue);return running?this.engine.levels.get(slot.id)??1:0}
 // Soft takeover: after a bank change or at start, a fader only takes over once it reaches the value it controls,
 // so nothing jumps when the physical fader is somewhere else.
 pickup(ev,target,direct=false){
  const f=this.faders.get(ev.control)??{value:ev.value,engaged:false},prev=f.value;f.value=ev.value;f.target=target;if(direct)f.engaged=true;
  if(!f.engaged&&(Math.abs(ev.value-target)<.04||(prev-target)*(ev.value-target)<=0))f.engaged=true;this.faders.set(ev.control,f);return f.engaged;
 }
 // LEDs: what every control should show now, diffed against what the unit already shows, so only changes are sent.
 changed(force=false){try{this.sendLeds(force)}catch(e){this.engine.log('APC40 LEDs: '+e.message)}}
 sendLeds(force){
  if(!this.apc)return;for(const [id,msgs] of this.wanted()){const key=JSON.stringify(msgs);if(!force&&this.leds.get(id)===key)continue;this.leds.set(id,key);for(const m of msgs)this.io.send({op:'midi.send',port:'apc',bytes:m})}
 }
 // Also read by the editor, so it mirrors the LEDs even with no unit plugged in.
 wanted(){
  const e=this.engine,want=new Map(),running=new Map(e.running().map(r=>[r.cue.id,r])),held=new Set(e.mastersStatus().held);
  const color=s=>masterColor(e.show,s);
  const pad=(id,hex,state)=>{if(!hex||state==='empty')return want.set(id,[[...APC.ledMessage(id,0)]]);const full=APC.nearestColor(hex,1),dim=APC.dimColor(hex);
   want.set(id,state==='held'?[APC.ledMessage(id,dim,APC.LED.solid),APC.ledMessage(id,full,APC.LED.pulse)]:state==='paused'?[APC.ledMessage(id,full,APC.LED.solid),APC.ledMessage(id,dim,APC.LED.blink)]:[APC.ledMessage(id,state==='running'?full:dim,APC.LED.solid)])};
  const stateOf=s=>!s?.cue?'empty':held.has(s.id)?'held':running.get(s.cue)?.paused?'paused':running.has(s.cue)?'running':'idle';
  const map=this.profile().map,quick=this.quickPads()?e.quickRuntime():null,qOn=new Set(quick?.on),qHeld=new Set(quick?.held);
  for(const c of APC.CONTROLS){const a=map[c.id];if(!c.led)continue;
   if(a?.do==='master.press'&&c.led==='rgb'&&this.padNumber(c)&&this.quickPads()){const q=this.quickAt(this.padNumber(c));pad(c.id,q&&quickColor(q),!q?'empty':qHeld.has(q.id)?'held':qOn.has(q.id)?'running':'idle');continue}
   if(a?.do==='master.press'||a?.do==='bank.press'||a?.do==='bank.release'){const s=a.do==='master.press'?this.slotAt(a.n):this.slotAt(a.n,true),st=stateOf(s);
    if(c.led==='rgb')pad(c.id,s&&color(s),st);else want.set(c.id,[APC.ledMessage(c.id,st==='empty'||st==='idle'?0:c.led==='clip'&&st==='paused'?2:1)])}
   else if(a?.do==='master.sound'||a?.do==='bank.sound'){const s=a.do==='master.sound'?this.slotAt(a.n):this.slotAt(a.n,true),on=!!s?.sound&&s.sound.enabled!==false;if(c.led==='rgb')pad(c.id,s?.sound?'#4fd18b':null,!s?.sound?'empty':on?'running':'idle');else want.set(c.id,[APC.ledMessage(c.id,on?1:0)])}
   else if(a?.do==='master.kill'||a?.do==='bank.kill'){const s=a.do==='master.kill'?this.slotAt(a.n):this.slotAt(a.n,true);want.set(c.id,[APC.ledMessage(c.id,s?.soloKill&&e.kills.has('slot:'+s.id)?1:0)])}
   else if(a?.do==='select.group'&&c.led==='rgb'){const g=e.show.groups.find(x=>x.id===a.group);pad(c.id,a.group==='all'||g?(g?.color??'#7fd3dc'):null,!a.group?'empty':e.selection.group===a.group?'running':'idle')}
   else if(a?.do==='scene'){const sc=e.show.scenes[(a.n??1)-1];pad(c.id,sc&&(sc.color??'#eac28a'),!sc?'empty':e.scene?.id===sc.id?'held':'idle')}
   else if(c.led==='single'||c.led==='clip'){const on=a?.do==='blackout'?e.blackout:a?.do==='highlight'?e.highlight:a?.do==='select.group'?!!a.group&&e.selection.group===a.group:a?.do==='go'?!!(e.stackStatus()?.next??e.show.pages[0]):a?.do==='bank.prev'?this.bank>0:a?.do==='bank.next'?(this.bank+1)*8<e.show.masters.slots.length:false;want.set(c.id,[APC.ledMessage(c.id,on?1:0)])}
   else if(c.led==='rgb')want.set(c.id,[APC.ledMessage(c.id,0)]);
  }
  return want;
 }
 // The Metronome button blinks on the beat while a tempo is known (a timer only while the module is on).
 // The tempo, kept to 20–300 BPM so the blink timer can never run faster than about 7 times a second.
 bpm(){const b=this.engine.tempo.bpm??this.engine.playback?.cue.bpm;return typeof b==='number'&&Number.isFinite(b)&&b>0?Math.max(20,Math.min(300,b)):null}
 metronome(){
  clearInterval(this.beat);this.beat=null;const bpm=this.bpm();this.beatBpm=bpm;if(!this.apc||!bpm)return;let on=false;
  this.beat=setInterval(()=>{on=!on;this.io.send({op:'midi.send',port:'apc',bytes:APC.ledMessage('metronome',on?1:0)})},30000/bpm);this.beat.unref?.();
 }
 async command(name,args){
  if(name==='midi.test'){this.note(args,true,200);return {sent:args}}
  if(['shift','bank-lock'].includes(args.control))return {control:args.control,action:null,reserved:true};
  const a=this.profile().map[args.control],c=APC.control(args.control);if(!c)throw Error('Unknown control '+args.control);if(!a||a.do==='none')return {control:args.control,action:null};
  const v=args.value??1;if(a.do==='fixture.colors'&&a.toggle)this.run(a,{control:c.id,value:this.cycles.get(c.id)?.down?0:1},c);else {this.run(a,{control:args.control,value:c.kind==='encoder'?1:v},c);if(c.kind==='pad'||c.kind==='button')this.run(a,{control:args.control,value:0},c)}await this.queue;return {control:args.control,action:a};
 }
 live(){if(!this.apc)return null;if(this.bpm()!==this.beatBpm)this.metronome();return {connected:true,bank:this.bank,viewer:this.viewer,last:this.last}}
 async status(){await this.io.ready();return {virtualPort:this.cfg().virtualPort===false?null:'StageLight',ports:{in:this.io.devices?.midiIn??[],out:this.io.devices?.midiOut??[]},controller:this.apc?{model:'apc40mk2',...this.apc,bank:this.bank}:null,profile:this.profile(),levels:Object.fromEntries([...this.faders].map(([k,{value,target,engaged}])=>[k,{value,target,engaged}])),cycles:Object.fromEntries([...this.cycles].map(([k,{color,next,error}])=>[k,{color,next,error}])),masterColors:this.engine.show.masters.slots.map((s,i)=>{const c=masterColor(this.engine.show,s);return {master:i+1,slot:s.id,color:c,pad:padColor(c),own:!!s.color}}),defaults:APC.DEFAULT_MAP,controls:APC.CONTROLS,palette:APC.PALETTE,leds:Object.fromEntries(this.wanted()),last:this.last,sent:this.sent}}
 summary(){return {virtualPort:this.cfg().virtualPort!==false,controller:this.apc?'APC40 mkII':null}}
 checks(){return [{id:'midi',label:'MIDI',state:'pass',detail:this.cfg().virtualPort===false?'No virtual port':'Virtual port “StageLight” open'},{id:'apc',label:'APC40 mkII',state:this.apc?'pass':'warn',detail:this.apc?'Connected':'Not connected'}]}
 close(){this.resetKeys();for(const off of this.offs)off();clearInterval(this.beat);this.beat=null;if(this.apc)this.io.send({op:'midi.close',id:'apc'});this.io.send({op:'midi.virtual',name:null});this.apc=null}
}
