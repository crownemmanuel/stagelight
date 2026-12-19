import {labelDeviceKnobs} from '../../public/controller-labels.js';
import {CONTROLS,profile,quickPads} from './apc40mk2.mjs';
import {DEFAULT_BUTTONS,DEFAULT_QUICK_GROUP} from './joystick.mjs';
import {masterColor,quickColor} from '../../public/pad-colors.js';

const names={grand:'Grand master',go:'GO',back:'Back',stop:'Stop all',clear:'Clear',highlight:'Highlight',blackout:'Blackout',tap:'Tap tempo',
 'bank.prev':'Bank ◀','bank.next':'Bank ▶','scene.release':'Release scene','tempo.half':'Half time','tempo.double':'Double time','tempo.reset':'Reset BPM','tempo.fine':'Fine BPM',
 'selection.intensity':'Intensity','selection.pan':'Pan','selection.tilt':'Tilt'};
const empty=detail=>({text:'Unassigned',detail,empty:true});
const lookup=(pool,id)=>pool?.find(x=>x.id===id)?.name??id;
const groupName=(show,id)=>id==='all'?'All fixtures':lookup(show.groups,id);

// Resolve only on request, including when the helper is disabled.
export function controllerMaps(show,midi){
 const {map,pads}=profile(show),quick=quickPads(show,pads),bank=midi?.bank??0;
 function binding(c,a){
  const b=describe(c,a);
  if(a?.label){b.detail=[b.text,b.detail].filter(Boolean).join(' · ');b.text=a.label}
  const f=midi?.faders?.get(c.id);
  if(!f?.engaged&&Number.isFinite(f?.target)&&a?.do?.endsWith('.intensity'))
   b.detail+=' · Match '+Math.round(f.target*100)+'% (knob '+Math.round(f.value*100)+'%)';
  return b;
 }
 function describe(c,a){
  if(!a||a.do==='none')return empty();
  const op=a.do,n=a.n??1;
  if(quick&&op==='master.press'&&c.id.startsWith('pad-')){
   const q=show.quickCues?.find(q=>q.pad===Number(c.id.slice(4)));
   return q?{text:q.name??lookup(show.cues,q.cue),detail:'Quick cue · '+q.action,color:quickColor(q)}:empty('Empty quick cue pad');
  }
  if(op==='scene'){
   const sc=show.scenes?.[n-1];
   return sc?{text:sc.name,detail:'Toggle scene '+n,color:sc.color}:empty('Empty scene '+n);
  }
  if(op==='palette.intensity')return {text:lookup(show.palettes,a.palette),detail:'Intensity · '+(a.group?groupName(show,a.group):'Selection')+(a.pickup===false?' · immediate':' · pickup'),color:show.palettes.find(p=>p.id===a.palette)?.color};
  if(op==='fixture.intensity'||op==='fixture.colors'){
   const ids=a.ids.join(', ');
   return {text:(op==='fixture.colors'?'Colors ':'Level ')+ids,detail:op==='fixture.colors'?'Cycle '+a.colors.join(' → ')+(a.toggle?' · both edges':''):a.pickup===false?'Fixed intensity · immediate':'Fixed intensity · pickup',color:a.colors?.[0]};
  }
  if(op==='select.group')return {text:groupName(show,a.group),detail:'Select group'};
  if(op==='tempo.nudge')return {text:(a.delta??1)+' BPM'};
  if(names[op])return {text:names[op],detail:op.startsWith('selection.')?'Current selection':undefined};
  const number=n+(op.startsWith('bank.')?bank*8:0),s=show.masters.slots[number-1],verb=op.split('.')[1];
  const action={press:'Play',release:'Stop',sound:'Sound',kill:'Kill',level:'Level'}[verb];
  const target='M'+number,detail=action+' · '+target;
  if(!s||!(verb==='sound'?s.sound:s.cue)||verb==='kill'&&!s.soloKill)return empty(detail+' · '+(verb==='kill'?'Solo kill disabled':verb==='sound'?'No sound trigger':'No cue'));
  const cue=lookup(show.cues,s.cue)??target;
  return {text:verb==='press'?(s.label??cue):action+' '+number,detail:detail+' · '+cue+' · '+s.action,color:masterColor(show,s)};
 }
 const controls=CONTROLS.map(c=>{
  const reserved=c.id==='shift'||c.id==='bank-lock';
  const normal=reserved?{text:c.id==='shift'?'Shift':'APC map'}:binding(c,map[c.id]);
  const shift=c.id==='bank-lock'?{text:'Joystick map'}:!reserved&&map['shift-'+c.id]?binding(c,map['shift-'+c.id]):undefined;
  return {...c,normal,shift};
 });
 labelDeviceKnobs(show,controls);
 const cfg=show.settings.modules?.joystick??{},buttons={...DEFAULT_BUTTONS,...cfg.buttons};
 const labels={normal:'Normal speed',fine:'Fine speed',fast:'Fast speed',next:'Next head',back:'Previous head',group:groupName(show,cfg.quickGroup??DEFAULT_QUICK_GROUP),home:'Home'};
 const joystick=Array.from({length:12},(_,i)=>{
  const action=buttons[i+1]??'none',[type,id]=action.split(':');
  const text=labels[action]??(id?lookup(type==='beam'?show.beamPresets:show.points,id):action);
  return {id:String(i+1),label:'Button '+(i+1),normal:action==='none'?empty():{text,detail:action}};
 });
 for(const [id,label,text] of [['stick','Stick',cfg.invertY?'Pan / inverted tilt':'Pan / tilt'],['twist','Twist',null],['hat','Hat',cfg.hat==='none'?null:'↑↓ Zoom · ←→ Focus'],['dial','Throttle',cfg.dial==='none'?null:'Intensity · pickup']])
  joystick.push({id,label,normal:text?{text}:empty()});
 return {bank,held:midi?.viewer??null,pads:quick?'Quick cues':'Masters',apc:controls,joystick};
}
