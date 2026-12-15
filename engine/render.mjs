import {PROFILE_DEFS,fixtureIndex,EFFECTS} from './model.mjs';
import {nearestWheel,fixtureWheel} from '../public/fixture-colors.js';
import {runCodeEffect,codeArgs} from './code-effects.mjs';
export const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));
export const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255);
const mix=(a,b,t)=>a.map((v,i)=>v*(1-t)+b[i]*t);
function hsv(h){return [0,4,2].map(n=>{const k=(n+h*6)%6;return 1-Math.max(0,Math.min(k,4-k,1))})}
const smooth=x=>{x=clamp(x);return x*x*(3-2*x)};
export function baseState(f){return {id:f.id,intensity:0,color:[1,1,1],white:0,movementSpeed:1,pan:f.calibration.home[0],tilt:f.calibration.home[1],opticalMode:'beam',zoom:.5,gobo:0,goboShake:0,prism:0,prismRotation:0,frost:0,focus:.5}}
// Extent of a profile's enabled fixtures along an axis, once per show rather than once per fixture per tick.
const bounds=new WeakMap();
function spatialBounds(show,profile,axis){let m=bounds.get(show.fixtures);if(!m){m=new Map();bounds.set(show.fixtures,m)}const key=profile+axis;if(!m.has(key)){const c=show.fixtures.filter(x=>x.enabled&&x.profile===profile).map(x=>x.position[axis]);m.set(key,[Math.min(...c),Math.max(...c)])}return m.get(key)}
function effectPose(f,i,n,type,p,time,show,length=1,center=null){
 let a=rgb(p.color??'#6ddcff'),b=rgb(p.secondary??'#9955ee');
 const speed=p.speed??1,phase=(n>1?i/(n-1):0),q=time*speed,spread=p.spread??1;
 let intensity=1,color=a,pan=center?.pan??f.calibration.home[0],tilt=center?.tilt??f.calibration.home[1];
 const ph=phase*spread*Math.PI*2;
 switch(type){
 case 'notes':intensity=noteLevel(p,i,time);break;
 case 'strobe':{
  let position=phase;
  if(p.spatialAxis==='x'||p.spatialAxis==='z'){
   const axis=p.spatialAxis==='x'?0:2,[lo,hi]=spatialBounds(show,f.profile,axis);position=hi>lo?(f.position[axis]-lo)/(hi-lo):0;
  }
  const head=.5-.5*Math.cos(time*(p.travelSpeed??.15)*Math.PI*2);
  const seed=[...f.id].reduce((v,c)=>(v*31+c.charCodeAt(0))>>>0,17),offset=p.strobePattern==='wave'?position*spread:(seed*.61803398875)%1;
  const pulse=(time*(p.frequency??3)+offset)%1,band=p.even?1:Math.exp(-2*(((position-head)/(p.width??.3))**2));
  intensity=pulse<(p.duty??.4)?(.12+.88*band):0;color=mix(a,b,head);break;
 }
 // Note step: params.step/stepAt/stepFade are written into the running copy of the cue by Engine.stepMaster, never saved.
 case 'step':{const s=p.step??-1,k=s<0?0:(p.stepFade>0&&time>=(p.stepAt??0)?clamp((time-p.stepAt)/p.stepFade):1),cur=((s%n)+n)%n,prev=(((s-1)%n)+n)%n;intensity=s<0?0:i===cur?smooth(k):(s>0&&i===prev&&cur!==prev)?1-smooth(k):0;break}
 case 'chase':{const head=(q*.23)%1,dist=(head-i/n+1)%1;intensity=Math.exp(-dist/(p.width??.2)*4);color=mix(a,b,clamp(dist*4));break}
 case 'wave':intensity=.12+.88*(.5+.5*Math.sin(q*2-ph));color=mix(a,b,.5+.5*Math.sin(q*.7-ph));break;
 case 'mirror':intensity=.06+.94*(.5+.5*Math.cos(Math.abs(phase-.5)*9-q*2.5))**3;color=mix(a,b,Math.abs(phase-.5)*2);break;
 case 'rainbow':color=hsv((phase-q*.1+100)%1);intensity=.15+.85*(.5+.5*Math.cos(q*3-ph))**2;break;
 case 'pulse':intensity=.05+.95*(.5+.5*Math.cos(q*Math.PI*1.4+i*Math.PI))**2;color=i%2?a:b;break;
 case 'sparkle':intensity=.08+.92*Math.max(0,Math.sin(q*1.7+i*12.9898)*Math.sin(q*.9+i*4.141))**4;break;
 case 'sweep':pan+=(p.panAmplitude??.03)*Math.sin(q*.9+(i%2?Math.PI:0));tilt+=(p.tiltAmplitude??.015)*Math.sin(q*.6+ph*.3);intensity=.35+.65*(.5+.5*Math.sin(q*1.2-ph));break;
 case 'orbit':pan+=(p.panAmplitude??.03)*Math.sin(q*.8+ph);tilt+=(p.tiltAmplitude??.015)*Math.cos(q*.8+ph);break;
 // Fade ramps across the whole track; its own envelope replaces the track fade.
 case 'fade':{const k=smooth(time/Math.max(.001,length));intensity=p.direction==='out'?1-k:k;break}
 // depth: how far a breath dips (0.92 default; lower keeps it subtle, never fully off).
 case 'breathe':{const d=p.depth??.92;intensity=1-d+d*(.5+.5*Math.sin(q*1.6-ph*.25))**2}color=mix(a,b,.5+.5*Math.sin(q*.4));break;
 case 'figure8':pan+=(p.panAmplitude??.04)*Math.sin(q*.7+ph);tilt+=(p.tiltAmplitude??.02)*Math.sin(2*(q*.7+ph));break;
 // Path: Catmull-Rom through each fixture's saved positions, so it passes every point without stopping.
 case 'path':{const pts=(p.points??[]).map(id=>show.points.find(x=>x.id===id)?.positions?.[f.id]).filter(Boolean),m=pts.length;if(m<2)break;
  const u=(((time*speed/(p.lap??10))%1)+1)%1*m,k=Math.floor(u),s=u-k,P=j=>pts[((k+j)%m+m)%m],cr=(a,b,c,d)=>.5*(2*b+(c-a)*s+(2*a-5*b+4*c-d)*s*s+(3*b-a-3*c+d)*s*s*s);
  pan=cr(P(-1).pan,P(0).pan,P(1).pan,P(2).pan);tilt=cr(P(-1).tilt,P(0).tilt,P(1).tilt,P(2).tilt);break}
 case 'ballyhoo':pan+=(p.panAmplitude??.05)*Math.sin(q*.55+ph);tilt+=(p.tiltAmplitude??.05)*Math.sin(q*1.3+ph*1.7);break;
 }
 if(p.pointA){const pa=show.points.find(x=>x.id===p.pointA)?.positions?.[f.id],pb=show.points.find(x=>x.id===p.pointB)?.positions?.[f.id];if(pa){const w=pb?(1-Math.cos(q*.8))/2:0;pan=pa.pan*(1-w)+(pb?.pan??pa.pan)*w;tilt=pa.tilt*(1-w)+(pb?.tilt??pa.tilt)*w;}}
 if(type==='strobe'){
  const sign=i%2?-1:1;
  pan+=(p.panAmplitude??0)*Math.sin(q*.8)*sign*(f.calibration.alignment?.panSign??1);
  tilt+=(p.tiltAmplitude??0)*Math.sin(q*.6+ph)*(f.calibration.alignment?.tiltSign??1);
 }
 return {intensity:intensity*(p.brightness??.8),color,...(p.colorWheel===undefined?{}:{colorWheel:p.colorWheel}),...(p.colorWheel2===undefined?{}:{colorWheel2:p.colorWheel2}),white:p.white??0,movementSpeed:p.movementSpeed??1,pan:clamp(pan,...f.calibration.panRange),tilt:clamp(tilt,...f.calibration.tiltRange),opticalMode:p.opticalMode??'beam',zoom:p.zoom??.5,gobo:p.gobo??0,goboShake:p.goboShake??0,prism:p.prism??0,prismRotation:p.prismRotation??0,frost:p.frost??0,focus:p.focus??.5};
}
// compose = cue only; applyOverrides = programmer; finish = master, blackout, limits.
// Crossfades and override release blend between compose/applyOverrides results.
export const trackFixtures=(show,tr)=>tr.fixtures??show.groups.find(g=>g.id===tr.group)?.fixtures??[];
// Layered effects modify the state they land on: position circles the current aim, intensity scales
// the current level (or the effect level when dark), color recolors. Used by programmer effects and layer tracks.
// notes: the level of fixture i at time t, the loudest hit sounding then. A hit ramps up over attack, holds for d (at least the
// attack), then falls to 0 over decay. Events are sorted once per list and searched from t minus the longest hit, so hundreds
// of notes cost a handful of checks per fixture per frame.
const noteCache=new WeakMap();
function noteLevel(p,i,t){const ev=p.events;if(!Array.isArray(ev)||!ev.length)return 0;const a=p.attack??0,dec=p.decay??.15;
 let c=noteCache.get(ev);if(!c){const list=[...ev].sort((x,y)=>x.t-y.t);c={list,span:Math.max(...list.map(e=>Math.max(e.d??0,a)))+dec};noteCache.set(ev,c)}
 const {list,span}=c;let lo=0,hi=list.length;while(lo<hi){const m=(lo+hi)>>1;if(list[m].t<t-span)lo=m+1;else hi=m}
 let out=0;for(let k=lo;k<list.length&&list[k].t<=t;k++){const e=list[k];if(e.i!==undefined?e.i!==i:e.is?!e.is.includes(i):false)continue;
  const x=t-e.t,held=Math.max(e.d??0,a),lvl=x<a?x/a:x<=held?1:dec>0?1-(x-held)/dec:0;if(lvl>0)out=Math.max(out,lvl*(e.v??1))}
 return out}
export function layerEffect(st,f,i,n,type,p,t,show,layer,envelope=1,length=1e9){
 const out={...st},pose=effectPose(f,i,n,type,p,t,show,length,{pan:st.pan,tilt:st.tilt}),level=p.brightness??.8;
 if(layer==='position'){out.pan=st.pan+(pose.pan-st.pan)*envelope;out.tilt=st.tilt+(pose.tilt-st.tilt)*envelope}
 // A lit fixture is modulated (the track's fade blends between its level and the effect). A dark one has nothing to modulate,
 // so it rises from dark to the effect with the fade: before 2026-12-08 it took full level at once and fade-in/out never ramped.
 else if(layer==='intensity'){const shape=clamp(pose.intensity/Math.max(.001,level));out.intensity=st.intensity>.001?st.intensity*(1-envelope+envelope*shape):level*shape*envelope}
 else if(layer==='color'){out.color=mix(st.color,pose.color,envelope);if(!(st.intensity>.001))out.intensity=level*envelope}
 else{Object.assign(out,pose);out.intensity*=envelope}
 return out;
}
// Order mirrors live playback: base look, full tracks, look entries marked over (recorded changes), layer tracks.
// Code effects (docs/CODE-EFFECTS.md): one sandbox call per frame for all of a track's fixtures. Each fixture takes the
// attributes the code returned over what it shows; a failed frame leaves every fixture as it was.
const rigs=new WeakMap(),argsCache=new WeakMap(),DARK={intensity:0,color:[1,1,1],white:0,pan:.5,tilt:.5,zoom:.5,focus:.5,frost:0,gobo:0,prism:0,prismRotation:0};
function codeRig(show,ids){
 let r=rigs.get(ids);if(r?.fixtures===show.fixtures)return r;
 const byId=fixtureIndex(show),list=ids.map(id=>byId.get(id)).filter(Boolean),n=list.length,scale=a=>{const c=list.map(f=>f.position[a]),lo=Math.min(...c),hi=Math.max(...c);return v=>hi>lo?+((v-lo)/(hi-lo)).toFixed(4):.5},[u,v,w]=[0,1,2].map(scale);
 r={fixtures:show.fixtures,ids:list.map(f=>f.id),json:JSON.stringify(list.map((f,i)=>({id:f.id,i,n,phase:n>1?i/(n-1):0,x:f.position[0],y:f.position[1],z:f.position[2],u:u(f.position[0]),v:v(f.position[1]),w:w(f.position[2]),profile:f.profile,moving:!!PROFILE_DEFS[f.profile]?.moving,home:{pan:f.calibration.home[0],tilt:f.calibration.home[1]}})))};
 rigs.set(ids,r);return r;
}
export function codeEffect(show,ids,params,time,stateOf,set,{duration=1e9,bpm=120,envelope=1,label}={}){
 const rig=codeRig(show,ids);if(!rig.ids.length)return false;
 let p=argsCache.get(params);if(!p){p=codeArgs(params);argsCache.set(params,p)}
 const below=rig.ids.map(id=>stateOf(id)),c={time,duration,progress:clamp(time/Math.max(.001,duration)),bpm,beat:time*bpm/60,step:params.step??-1,sinceStep:params.step===undefined?0:Math.max(0,time-(params.stepAt??0))};
 const out=runCodeEffect(params.code,{t:time*(params.speed??1),b:below.map(st=>st??DARK),p,c},{label,fJson:rig.json});if(!out)return false;
 rig.ids.forEach((id,i)=>{const o=out[i],st=below[i];if(!o||!st)return;const next={...st,...o};if(o.color){delete next.colorWheel;delete next.colorWheel2}
  if(o.intensity!==undefined&&params.brightness!==undefined)next.intensity=o.intensity*params.brightness;set(id,envelope>=1?next:blendState(st,next,envelope))});
 return true;
}
export function compose(show,cue,seconds){
 const states=Object.fromEntries(show.fixtures.map(f=>[f.id,baseState(f)]));
 const look=over=>{for(const entry of cue?.look??[]){if(!!entry.over!==over||!states[entry.id])continue;Object.assign(states[entry.id],entry.values);if(entry.values.color)states[entry.id].color=rgb(entry.values.color)}};
 const tracks=layered=>{if(cue)for(const tr of cue.tracks){if(!!tr.layer!==layered||seconds<tr.start||seconds>=tr.start+tr.duration)continue;
  const ids=trackFixtures(show,tr),t=seconds-tr.start,byId=fixtureIndex(show);
  // A fade of 0 is a cut: no ramp at all, so a tick landing right on a cue start or loop point is never caught mid-ramp.
  const ramp=(x,f)=>f>0?smooth(x/f):1,envelope=tr.effect==='fade'?1:ramp(t,tr.fadeIn??.5)*ramp(tr.duration-t,tr.fadeOut??.5);
  if(tr.effect==='code'){codeEffect(show,ids,tr.params,t,id=>states[id],(id,st)=>{states[id]=st},{duration:tr.duration,bpm:cue.bpm??120,envelope,label:cue.name});continue}
  ids.forEach((id,i)=>{const f=byId.get(id);if(!f||!states[id])return;
   if(layered)states[id]=layerEffect(states[id],f,i,ids.length,tr.effect,tr.params,t,show,tr.layer,envelope,tr.duration);
   // An unlayered track of an effect that does not move heads (static, colour and intensity effects) keeps the position under
   // it: before 2026-12-08 it rebuilt pan/tilt from home, so each flash of a static track jumped moving heads to home and back.
   // Position effects and a params.pointA still set position as before.
   else{const keep=EFFECTS[tr.effect]?.layer!=='position'&&!tr.params?.pointA,pose=effectPose(f,i,ids.length,tr.effect,tr.params,t,show,tr.duration);
    if(keep){delete pose.pan;delete pose.tilt}Object.assign(states[id],pose);states[id].intensity*=envelope}});
 }};
 look(false);tracks(false);look(true);tracks(true);
 return Object.values(states);
}
export function applyOverrides(show,states,overrides={}){
 return states.map(s=>{const o=overrides[s.id];if(!o)return s;const base={...s};if(typeof o.color==='string'){delete base.colorWheel;delete base.colorWheel2}const st={...base,...o};if(typeof o.color==='string')st.color=rgb(o.color);return st});
}
export function finish(show,states,master=1,blackout=false){
 const byId=fixtureIndex(show);
 return states.map(s=>{const f=byId.get(s.id),st={...s};if(!f)return st;st.pan=clamp(st.pan,...f.calibration.panRange);st.tilt=clamp(st.tilt,...f.calibration.tiltRange);st.intensity=blackout||!f.enabled?0:clamp(st.intensity*master);if(st.fog)st.fog=blackout||!f.enabled?0:clamp(st.fog*master);if(st.fan&&(blackout||!f.enabled))st.fan=0;return st});
}
export function render(show,cue,seconds,overrides={},master=1,blackout=false){return finish(show,applyOverrides(show,compose(show,cue,seconds),overrides),master,blackout)}
const TETRA=new Set(['tetra12','tetraBar','tetraBarZone']);
const CONTINUOUS=['intensity','white','amber','mint','pan','tilt','zoom','frost','focus','prismRotation','movementSpeed','goboShake'];
// Linear crossfade; discrete wheel attributes switch at the midpoint.
export function blendState(a,b,k){
 if(!a)return b;const st={...(k<.5?a:b)};
 for(const key of CONTINUOUS)if(typeof a[key]==='number'&&typeof b[key]==='number')st[key]=a[key]*(1-k)+b[key]*k;
 // Fog and fan fade like intensity; a side without them counts as 0 (a fog effect starting from a look with no fog value).
 for(const key of ['fog','fan'])if(typeof a[key]==='number'||typeof b[key]==='number'){const v=(a[key]??0)*(1-k)+(b[key]??0)*k;if(v||key in a||key in b)st[key]=v}
 st.color=mix(a.color,b.color,k);return st;
}
export function blend(from,to,k){const byId=new Map(from.map(s=>[s.id,s]));return to.map(s=>blendState(byId.get(s.id),s,clamp(k)))}
// Rogue wheel centers from Chauvet's 16-channel chart. Pick the nearest solid color.
export function wheelColor(c){return nearestWheel('rogue',c).value}
export function encode(show,states,{physical=false}={}){
 const universes=new Map();const byte=v=>Math.round(clamp(v)*255),byId=new Map(states.map(s=>[s.id,s]));
 for(const f of show.fixtures){if(!f.enabled||!f.verified||!PROFILE_DEFS[f.profile]?.channels)continue;let st=byId.get(f.id);if(!st)continue;
  const u=show.settings.mappings[f.universe];if(u===undefined)continue;
  if(!universes.has(u))universes.set(u,Buffer.alloc(512));const d=universes.get(u),base=f.address-1;
  if(f.profile==='q120')d.set([byte(st.intensity),...st.color.map(byte),byte(st.white)],base);
  if(f.profile==='colorado')d.set([byte(st.intensity),...st.color.map(byte),byte(st.white),byte(st.zoom),0],base);
  // Rêve E-3 12ch: 16-bit dimmer, RGB from color, amber (ch6) and mint (ch7) from their own attributes, else white drives both; strobe, VCW, CCT, hue and gobo rotator are raw bytes from their own attributes (0 when unset).
  // Pendant 4ch per the Hog Fixture Builder: dimmer, red, green, blue.
  if(f.profile==='pendant4')d.set([byte(st.intensity),...st.color.map(byte)],base);
  // Venue Tetra 12 / Tetra Bar 6ch block (Venue manuals): R, G, B, amber (own attribute, else white drives it), master dimmer, strobe 0.
  // Tetra 3c: red, green, blue only, so intensity scales the colour.
  // ADJ Mega HEX Par: 6ch has no dimmer, so intensity scales the colours; 11ch uses its master dimmer, strobe 255 = LED on, program 0 = dimming mode.
  if(f.profile==='megahex6'){const i=clamp(st.intensity),w=byte(st.white*i);d.set([...st.color.map(c=>byte(c*i)),w,0,0],base)}
  if(f.profile==='megahex11')d.set([...st.color.map(byte),byte(st.white),0,0,byte(st.intensity),st.intensity>0?255:0,0,0,0],base);
  if(f.profile==='tetra3'){const k=clamp(st.intensity);d.set(st.color.map(v=>byte(v*k)),base)}
  if(TETRA.has(f.profile))d.set([...st.color.map(byte),byte(st.amber??st.white),byte(st.intensity),0],base);
  // Vertical fog (Hog "Fog Fury Jett 7ch", from the Hog DMX output 2026-11-29): ch1 = fog level, RGB/amber = colour x level, so
  // colour and level stay separate; ch7 held at 255 like the Hog. Every dark state zeroes fog in the engine (darkFrame, finish,
  // kills), so fog needs no light: it is its own level.
  // Cloud 9: fog ch2 from fog; fan ch1 from fan when set (manual, also alone to clear fog), else full while fog is on.
  // Every dark path zeroes fog and fan (darkFrame, blackout in finish), so a stop or blackout stops both.
  if(f.profile==='cloud9'){const lvl=v=>v>0?Math.round(11+clamp(v)*244):0,fog=lvl(st.fog??0);d.set([st.fan!==undefined?lvl(st.fan):fog?255:0,fog],base)}
  if(f.profile==='fogjett'){const k=clamp(st.intensity);d.set([byte(st.fog??0),...st.color.map(v=>byte(v*k)),byte((st.amber??0)*k),0,255],base)}
  if(f.profile==='reveE3'){const dim=Math.round(clamp(st.intensity)*65535),raw=v=>Math.max(0,Math.min(255,Math.round(v??0)));d.set([dim>>8,dim&255,...st.color.map(byte),byte(st.amber??st.white),byte(st.mint??st.white),raw(st.strobe),raw(st.vcw),raw(st.cct),raw(st.hue),raw(st.rotator)],base)}
  if(f.profile==='mh7'){
   const fine=v=>Math.round(clamp(v)*65535),dim=fine(st.intensity),pan=fine(f.calibration.invertPan?1-st.pan:st.pan),tilt=fine(f.calibration.invertTilt?1-st.tilt:st.tilt),zoom=fine(st.zoom),focus=fine(st.focus);
   const color=nearestWheel('mh7',st.color).value;
   const prism=st.prism===1?1:st.prism>=2?2:0,rotation=st.prismRotation??0;
   const select=prism?(rotation?(prism===1?128:192):(prism===1?32:96)):0;
   const rotate=rotation>0?Math.round(93-clamp(rotation)*61):rotation<0?Math.round(128+clamp(-rotation)*61):0;
   const gobo=Math.min(12,Math.max(0,Math.round(st.gobo??0))),beam=st.opticalMode!=='spot';
   // Default MH7 open beam is physically confirmed on universe 6; shutter 255 matches the working Hog output (manual open range 224–255). Ch21 defaults neutral; explicit transient lamp commands are overlaid by Engine.
   d.set([dim>>8,dim&255,st.intensity>0?255:0,color,beam?0:16,0,0,gobo?(gobo===12?131:gobo*11):(beam?0:142),select,rotate,0,st.frost>=.5?255:0,zoom>>8,zoom&255,focus>>8,focus&255,pan>>8,pan&255,tilt>>8,tilt&255,0],base);
  }
  if(f.profile==='beam7r'){
   const wheel=fixtureWheel(f,st);
   const fine=v=>Math.round(clamp(v)*65535),pan=fine(f.calibration.invertPan?1-st.pan:st.pan),tilt=fine(f.calibration.invertTilt?1-st.tilt:st.tilt),rotation=st.prismRotation??0;
   const rotate=rotation>0?Math.round(190-clamp(rotation)*62):rotation<0?Math.round(193+clamp(-rotation)*62):191;
   const gobo=Math.min(14,Math.max(0,Math.round(st.gobo??0))),shake=clamp(st.goboShake??0),ranges=[[160,166],[167,172],[173,179],[180,185],[186,191],[192,198],[199,204],[205,211],[212,217],[218,223],[224,230],[231,236],[237,243],[244,249]];
   const range=ranges[gobo-1],goboValue=shake&&range?Math.round(range[0]+shake*(range[1]-range[0])):gobo*4;
   // Dimmer-curve neutral pending slot data; reset/lamp idle.
   d.set([wheel.value,st.intensity>0?255:0,byte(st.intensity),goboValue,st.prism?255:0,rotate,0,byte(st.frost),byte(st.focus),pan>>8,pan&255,tilt>>8,tilt&255,0,0,0],base);
  }
  if(f.profile==='beam200'){
   const wheel=fixtureWheel(f,st);
   const fine=v=>Math.round(clamp(v)*65535),pan=fine(f.calibration.invertPan?1-st.pan:st.pan),tilt=fine(f.calibration.invertTilt?1-st.tilt:st.tilt);
   const speed=clamp(st.movementSpeed??1),timing=speed===1?0:1+Math.round((1-speed)*254),rotation=st.prismRotation??0;
   const rotate=rotation>0?Math.round(191-clamp(rotation)*63):rotation<0?Math.round(192+clamp(-rotation)*63):64;
   const gobo=Math.min(17,Math.max(0,Math.round(st.gobo??0)));
   // Hog screenshots establish color channels 9/10; names are calibrated per fixture.
   // Lamp/reset ch16 stays neutral except explicit engine lamp pulses.
   d.set([pan>>8,tilt>>8,pan&255,tilt&255,timing,byte(st.frost),255,byte(st.intensity),wheel.value,wheel.secondary,gobo?4+7*gobo:0,byte(st.goboShake??0),byte(st.focus),st.prism?255:0,rotate,0],base);
  }
  if(f.profile==='rogue'){
   const pan=Math.round(clamp(f.calibration.invertPan?1-st.pan:st.pan)*65535),tilt=Math.round(clamp(f.calibration.invertTilt?1-st.tilt:st.tilt)*65535);
   const rotate=st.prismRotation===0?0:st.prismRotation>0?Math.round(189-clamp(st.prismRotation)*50):Math.round(194+clamp(-st.prismRotation)*50);
   d.set([pan>>8,pan&255,tilt>>8,tilt&255,byte(1-(st.movementSpeed??1)),byte(st.intensity),st.intensity>0?255:0,wheelColor(st.color),st.gobo===0?0:4+(st.gobo-1)*3,st.prism===1||st.prism===3?255:0,rotate,st.prism===2||st.prism===3?255:0,rotate,byte(st.frost),byte(st.focus),0],base);
  }
 }
 return universes;
}
export function artDmx(universe,data,sequence=0){const p=Buffer.alloc(18+data.length);p.write('Art-Net\0',0,'ascii');p.writeUInt16LE(0x5000,8);p.writeUInt16BE(14,10);p[12]=sequence;p.writeUInt16LE(universe,14);p.writeUInt16BE(data.length,16);data.copy(p,18);return p}
