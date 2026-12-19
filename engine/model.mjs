import {COLOR_WHEELS} from '../public/fixture-colors.js';
import {BEAM200_COLOR_PRESETS} from '../public/beam200-presets.js';
import {BEAM7R_COLOR_PRESETS} from '../public/beam7r-presets.js';
export const PROFILE_DEFS = {
  beam7r:{colorPresets:BEAM7R_COLOR_PRESETS,name:'7R Beam 230W · Hog 16ch · observed colors',channels:16,moving:true,panTravel:540,tiltTravel:270,maxGobo:14,colorMapping:'fixture-calibrated',colorControls:{primary:{channel:1,min:0,max:119},secondary:null},lampControl:{channel:16,strike:101,douse:26,neutral:0,pulseSeconds:5},attributes:['intensity','color','colorWheel','pan','tilt','frost','focus','gobo','goboShake','prism','prismRotation'],source:'Operator-provided Hog 7R Beam 230W 16ch Advanced screenshots, 2026-10-25'},
  beam200:{colorPresets:BEAM200_COLOR_PRESETS,name:'200W Beam · Hog 16ch · observed colors',channels:16,moving:true,panTravel:450,tiltTravel:270,colorMapping:'fixture-calibrated',colorControls:{primary:{channel:9,min:0,max:127},secondary:{channel:10,min:0,max:255}},lampControl:{channel:16,strike:200,douse:100,neutral:0,pulseSeconds:5},attributes:['intensity','color','colorWheel','colorWheel2','pan','tilt','movementSpeed','frost','gobo','goboShake','focus','prism','prismRotation'],source:'Operator-provided Hog 200W Beam Advanced screenshots, 2026-10-25'},
  q120:{name:'MEGA-LITE Colorlite Q120 · 5ch',channels:5,moving:false,attributes:['intensity','color','white'],source:'https://goknight.com/content/documentation/Colorlite%20Q120%20Manual%20V4.pdf'},
  colorado:{name:'COLORado 2 Quad Zoom · AR2.Z',channels:7,moving:false,attributes:['intensity','color','white','zoom'],source:'https://chauvetprofessional.com/wp-content/uploads/2018/01/COLORado_2_Quad_Zoom_UM-Rev5.pdf'},
  // Venue (venuelightingeffects.com) RGBA washes, from Venue's manuals (Tetra 12: 2024/06 and Tetra 6/12 VI/VP 2024/09; Tetra Bar: 2019 and
  // VI/VP 0624, identical charts). All use the same 6-channel block: ch1 red, ch2 green, ch3 blue, ch4 amber, ch5 master dimmer
  // 0-255, ch6 strobe 0-255 (held at 0 = no strobe). Tetra 12: fixture menu I → 6c. Tetra Bar: I → 6c drives the whole bar as one
  // light (profile tetraBar); I → 24 repeats the block per zone at +0/+6/+12/+18, patched as four tetraBarZone fixtures.
  // Never use the 5ch combined dimmer/strobe (0-127 dimmer, 128-227 strobe, 228-255 full) or the 28ch Tetra Control mode.
  tetra12:{name:'Venue Tetra 12 · 6ch (R, G, B, A, dimmer, strobe)',channels:6,moving:false,beamAngle:15,attributes:['intensity','color','white','amber'],source:'https://venuelightingeffects.com/wp-content/uploads/2024/09/Venue-Tetra-6-VP-12-VP-6-VI-12-VI-Manual.pdf'},
  tetraBar:{name:'Venue Tetra Bar · 6ch, whole bar (R, G, B, A, dimmer, strobe)',channels:6,moving:false,beamAngle:15,attributes:['intensity','color','white','amber'],source:'https://venuelightingeffects.com/wp-content/uploads/2024/09/Venue-Tetra-Bar-Manual.pdf'},
  // 3c mode (Tetra 12 and Tetra Bar, Venue manuals: ch1 red, ch2 green, ch3 blue, no dimmer) as the venue's ETC ColorSource drove them
  // (operator photos 2026-12-03, ETC "Show Universes": 130-132, 133-135 … each R, G, B). Brightness = colour × intensity.
  tetra3:{name:'Venue Tetra 12 / Tetra Bar · 3ch (R, G, B)',channels:3,moving:false,beamAngle:15,attributes:['intensity','color'],source:'https://venuelightingeffects.com/wp-content/uploads/2024/09/Venue-Tetra-6-VP-12-VP-6-VI-12-VI-Manual.pdf'},
  tetraBarZone:{name:'Venue Tetra Bar · one zone of 24ch mode (R, G, B, A, dimmer, strobe)',channels:6,moving:false,beamAngle:15,zonesPerBar:4,attributes:['intensity','color','white','amber'],source:'https://venuelightingeffects.com/wp-content/uploads/2024/09/Venue-Tetra-Bar-Manual.pdf'},
  // Cross Way church (docs/CROSS-WAY-PROFILES.md). Mega HEX Par channel charts from ADJ's manual (06-19-2023), pages 16-18:
  // 6ch = R G B W A UV; 11ch adds master dimmer 7, strobe 8 (224-255 LED on), program 9 (0-51 dimming), 10 and 11 unused in dimming mode.
  megahex6:{name:'ADJ Mega HEX Par · 6ch (R G B W A UV)',channels:6,moving:false,attributes:['intensity','color','white'],source:'https://www.adj.com/cdn/shop/files/ADJ_Mega_Hex_Par_-_USER_MANUAL_06-19-2023.pdf'},
  megahex11:{name:'ADJ Mega HEX Par · 11ch',channels:11,moving:false,attributes:['intensity','color','white'],source:'https://www.adj.com/cdn/shop/files/ADJ_Mega_Hex_Par_-_USER_MANUAL_06-19-2023.pdf'},
  // Footprints only, from the operator's myDMX 2.1 patch photos (2026-11-08). No manufacturer chart found yet, so these
  // stay verified:false (preview only, never sent) until the channel layout is confirmed. Never guess their channels.
  tetrabar12:{name:'Tetra bar · myDMX 12ch · layout unconfirmed',channels:12,moving:false,attributes:['intensity','color'],source:'myDMX library "tetra bar"; channels 1-3 labelled Red1, Green1, Blue1'},
  alsbar9:{name:'ALS LED bar 18x10W 4-in-1 · myDMX 9ch · layout unconfirmed',channels:9,moving:false,attributes:['intensity','color','white'],source:'myDMX library "als bar led 18x10 4-in-1 pix"'},
  megapar3:{name:'Mega par · myDMX 3ch · layout unconfirmed',channels:3,moving:false,attributes:['intensity','color'],source:'myDMX library "mega par"'},
  jcyw11:{name:'JCYW 90W moving head · myDMX 11ch · layout unconfirmed',channels:11,moving:true,panTravel:540,tiltTravel:270,attributes:['intensity','color','pan','tilt'],source:'myDMX library "jcyw 90w 11ch"'},
  // Hog "Ovation Reve E-3 12ch" = Chauvet 12Ch: dimmer, dimmer fine, R, G, B, amber, mint, strobe, virtual color wheel, color temperature, hue, gobo rotator. Ch8–12 at 0 = off/no function/index 0.
  reveE3:{name:'Ovation Rêve E-3 · 12ch',channels:12,moving:false,attributes:['intensity','color','white','amber','mint','cct','vcw','hue','strobe','rotator'],source:'https://chauvetprofessional.com/wp-content/uploads/2021/03/Ovation-Reve-E-3_UM_Rev14.pdf'},
  // Hog "RGBW Pendant Light 4ch" house lights. Layout from the Hog Fixture Builder (operator photo 2026-10-28): ch1 Intensity, ch2 Red, ch3 Green, ch4 Blue, each 0-255. No white channel despite the name.
  pendant4:{name:'RGBW Pendant Light · Hog 4ch (dimmer, R, G, B)',channels:4,moving:false,attributes:['intensity','color']},
  // Unbranded vertical fogger driven by the Hog's "Fog Fury Jett 7ch" type. Layout read from the Hog's DMX Output screen
  // (operator photos 2026-11-29, unit 2305 at 6:298): ch1 fog (0 off, 255 fog), ch2-4 red/green/blue levels (the Hog's I Red/
  // Green/Blue: colour and brightness in one), ch5 amber, ch6 strobe 0, ch7 held at 255. Same order as ADJ's Fog Fury Jett 7ch.
  // Chauvet Professional Cloud 9 low-lying fog, 2Ch personality (User Manual Rev. 8): ch1 fan speed, ch2 fog output; each 0–10 no
  // function, 11–255 = 1–100 %. Hog type "Cloud 9 2ch" (99 @ 5:509, 100 @ 5:511).
  cloud9:{name:'Chauvet Cloud 9 · low fog · 2ch',channels:2,moving:false,fog:true,attributes:['fog','fan'],source:'https://es.chauvetprofessional.com/wp-content/uploads/2018/01/Cloud_9_UM_Rev8.pdf'},
  // Plugin devices (docs/PLUGINS.md): a smart plug, switch or bulb reached by a plugin (e.g. TP-Link Kasa), not by DMX. On while
  // intensity is above zero; no channels, so encode() never sends it. The fixture's device {plugin, id} says which device it is.
  switch:{name:'Smart switch · on/off (plugin device)',channels:0,moving:false,plugin:true,attributes:['intensity'],source:'Plugin device: on while intensity is above 0 (docs/PLUGINS.md)'},
  fogjett:{name:'Vertical fog · Hog "Fog Fury Jett 7ch"',channels:7,moving:false,fog:true,attributes:['intensity','color','amber','fog'],source:'https://www.adj.com/cdn/shop/files/ADJ_Fog_Fury_Jett_-_User_Manual_2022-03-16.pdf'},
  rogue:{colorWheel:COLOR_WHEELS.rogue,name:'Rogue R3 Beam · 16ch',prismNames:{1:'5-face',2:'8-face',3:'Both · wide'},prismNote:'Observed on the venue units 2026-10-31: prism 1 (ch10) is the 5-facet narrow spread, prism 2 (ch12) the 8-facet; both in = full spread. Hog soft look = prism 1 in, frost 0, focus 255 (frost alone barely shows).',channels:16,moving:true,attributes:['intensity','color','pan','tilt','movementSpeed','gobo','prism','prismRotation','frost','focus'],source:'https://chauvetprofessional.com/wp-content/uploads/2021/04/Rogue_R3_Beam_UM_Rev6-1.pdf'},
  mh7:{colorWheel:COLOR_WHEELS.mh7,defaultOpticalMode:'beam',defaultGobo:0,opticalModes:['spot','beam'],lampControl:{channel:21,strike:40,douse:70,neutral:0,hold:true},name:'Martin RUSH MH 7 Hybrid · 21ch',channels:21,moving:true,attributes:['intensity','color','pan','tilt','opticalMode','zoom','focus','frost','gobo','prism','prismRotation'],source:'https://www.fullcompass.com/common/files/27391-MartinProfessionalRUSHMH7HybridUserManual.pdf'},
  unknown:{name:'Unverified fixture · preview only',channels:0,moving:true,attributes:['intensity','color','pan','tilt']}
};
export const EFFECTS = {
  strobe:{layer:'intensity',name:'Scattered strobe wave',description:'Staggered dimmer flashes travel forward and back (params.even: every flash at full, no travelling wave); optional alternating pan/tilt fans around a saved position. No hardware strobe channel.'},
  static:{name:'Still look',description:'A palette or a calibrated position, held steadily.'},
  notes:{layer:'intensity',name:'Notes',description:'Hits on exact note times from one list (params.events: t, d, i|is, v), each with attack and decay: a whole MIDI part in one track.'},
  chase:{layer:'intensity',name:'Comet',description:'A bright head with a soft trailing tail across a group.'},
  wave:{layer:'color',name:'Color tide',description:'Smooth brightness waves with a two-color gradient.'},
  mirror:{layer:'color',name:'Center bloom',description:'A wave expanding symmetrically from the group center.'},
  rainbow:{layer:'color',name:'Spectrum',description:'A traveling spectrum with staggered intensity.'},
  pulse:{layer:'intensity',name:'Alternating pulse',description:'Smooth complementary pulses on alternating fixtures.'},
  sweep:{layer:'position',name:'Mirrored sweep',description:'Slow position sweeps with phase spread, inside fixture limits.'},
  orbit:{layer:'position',name:'Ellipse',description:'A continuous pan/tilt ellipse inside each calibrated range.'},
  sparkle:{layer:'intensity',name:'Constellation',description:'Deterministic soft glints; no high-frequency strobe.'},
  fade:{layer:'intensity',name:'Fade',description:'Ramps intensity in or out (params.direction) across the whole track. Combine with cue.hold to keep the end state.'},
  step:{layer:'intensity',name:'Note step',description:'One light at a time across the group, advanced by each hit of a master\'s step-mode sound trigger (or masters.step), not by time. Dark until the first hit; the light holds until the next. Crossfades scale with how fast the hits come.'},
  breathe:{layer:'intensity',name:'Breathe',description:'All fixtures swell and relax together with a slow two-color drift.'},
  figure8:{layer:'position',name:'Figure eight',description:'Pan/tilt figure-eight inside each calibrated range. Moving heads only.'},
  path:{layer:'position',name:'Path',description:'Flows through saved positions (params.points, in order, looping) on a smooth curve that never stops between them; params.lap = seconds per lap at speed 1. Follows the cue tempo like every effect.'},
  ballyhoo:{layer:'position',name:'Ballyhoo',description:'Wide, uneven pan and tilt swings across the group. Moving heads only.'},
  // Code effects (docs/CODE-EFFECTS.md): the effect is params.code, a JavaScript function run in a sandbox once per fixture per frame.
  code:{layer:'intensity',code:true,name:'Code effect',description:'Any effect, written as code: params.code is a small JavaScript function (t, f, base, p, ctx) returning the attributes to set on each fixture; params.args are its named settings. Read schema.code for the contract, helpers and examples, and check code with effect.test before saving it. A preset or track may give layer (intensity, color or position); the code still sets every attribute it returns.'}
};
// One-click starting points for people programming by hand. Agents can use
// them through effect.apply or compose any cue directly with cue.save.
const preset=(name,icon,category,effect,params,extra={})=>({name,icon,category,effect,params,duration:20,loop:true,...extra});
export const EFFECT_PRESETS={
  'strobe':preset('Strobe','strobe','intensity','strobe',{color:'#ffffff',frequency:4,duty:.3,strobePattern:'scatter',brightness:1},{description:'Fast dimmer flashes. Not the hardware strobe channel.'}),
  'fade-in':preset('Fade in','fade-in','intensity','fade',{color:'#ffffff',direction:'in',brightness:.9},{duration:5,loop:false,hold:true,description:'Rise from dark and hold.'}),
  'fade-out':preset('Fade out','fade-out','intensity','fade',{color:'#ffffff',direction:'out',brightness:.9},{duration:5,loop:false,hold:true,description:'Dim to dark and hold positions.'}),
  'breathe':preset('Breathe','breathe','intensity','breathe',{color:'#ffb84a',secondary:'#ff7a3d',speed:.5,brightness:.85}),
  'chase':preset('Chase','chase','intensity','chase',{color:'#52d3ff',secondary:'#6833e8',speed:1,width:.25,brightness:.9}),
  'alternate':preset('Alternate','alternate','intensity','pulse',{color:'#ffb84a',secondary:'#326dff',speed:.8,brightness:.85}),
  'twinkle':preset('Twinkle','twinkle','intensity','sparkle',{color:'#e8f1ff',speed:.8,brightness:.8}),
  'rainbow':preset('Rainbow','rainbow','color','rainbow',{speed:.8,brightness:.85}),
  'color-tide':preset('Color tide','tide','color','wave',{color:'#24dbd9',secondary:'#ee4ace',speed:.8,brightness:.8}),
  'bloom':preset('Center bloom','bloom','color','mirror',{color:'#dd54f1',secondary:'#4a5cf5',speed:.8,brightness:.9}),
  'circle':preset('Circle','circle','movement','orbit',{color:'#ffffff',speed:.6,panAmplitude:.045,tiltAmplitude:.035,brightness:.85},{movers:true}),
  'figure8':preset('Figure 8','figure8','movement','figure8',{color:'#ffffff',speed:.5,panAmplitude:.05,tiltAmplitude:.025,brightness:.85},{movers:true}),
  'sweep':preset('Pan sweep','sweep','movement','sweep',{color:'#ffffff',speed:.5,panAmplitude:.06,tiltAmplitude:.01,brightness:.85},{movers:true}),
  'ballyhoo':preset('Ballyhoo','ballyhoo','movement','ballyhoo',{color:'#ffffff',speed:.6,panAmplitude:.06,tiltAmplitude:.05,brightness:.9},{movers:true})
};
// Built-in LED wall art lives in public/led and is always available.
export const BUILTIN_MEDIA=[
  {id:'sunrise',name:'Sunrise',kind:'image',src:'/led/sunrise.svg'},
  {id:'starfield',name:'Starfield',kind:'image',src:'/led/starfield.svg'},
  {id:'stained-glass',name:'Stained glass',kind:'image',src:'/led/stained-glass.svg'},
  {id:'cross-glow',name:'Cross glow',kind:'image',src:'/led/cross-glow.svg'},
  {id:'ocean',name:'Ocean',kind:'image',src:'/led/ocean.svg'}
];
// Fixtures by id, built once per fixtures array (the engine replaces the show object on every update). Render, encode,
// effects and Look Link measures all run per tick over hundreds of fixtures; a linear find for each would be quadratic.
const indexes=new WeakMap();
export function fixtureIndex(show){const list=show.fixtures;let m=indexes.get(list);if(!m||m.size!==list.length){m=new Map(list.map(f=>[f.id,f]));indexes.set(list,m)}return m}
// Look Link zone members: its groups' fixtures then its own, each once, in order (enabled or not).
export const zoneFixtures=(show,zone)=>[...new Set([...(zone.groups??[]).flatMap(g=>show.groups.find(x=>x.id===g)?.fixtures??[]),...(zone.fixtures??[])])];
// Masters start blank and flash: slots 1–9 on the home row A S D F G H J K L, Highlight on Shift+H (docs/MASTERS-AND-SCENES.md).
export const MASTER_KEYS=['a','s','d','f','g','h','j','k','l'];
export const defaultMasters=()=>({slots:Array.from({length:18},(_,i)=>({id:'m'+(i+1),...(MASTER_KEYS[i]?{key:MASTER_KEYS[i]}:{}),action:'flash',fade:0})),desk:{highlight:'shift+h',clear:'c',blackout:'b',tap:'t'}});
// Shows saved before pages existed get one page holding every cue, in order.
// Parent groups (docs/GROUPS.md): a group with children always holds its children's fixtures, in child order, so every
// consumer (cue tracks, selection, find, park) keeps reading group.fixtures. Run after any group change and on load.
export function syncGroups(show){
 const byId=new Map(show.groups.map(g=>[g.id,g])),done=new Map();
 const resolve=(g,stack)=>{if(done.has(g.id))return done.get(g.id);if(!g.children?.length||stack.has(g.id)){done.set(g.id,g.fixtures??[]);return g.fixtures??[]}
  stack.add(g.id);const out=[...new Set(g.children.flatMap(c=>byId.has(c)?resolve(byId.get(c),stack):[]))];stack.delete(g.id);if(out.length)g.fixtures=out;done.set(g.id,g.fixtures??[]);return g.fixtures??[]};
 for(const g of show.groups){if(g.children)g.children=g.children.filter(c=>byId.has(c)&&c!==g.id);if(g.children&&!g.children.length)delete g.children;resolve(g,new Set())}
 return show;
}
// Page groups (docs/PAGE-GROUPS.md), as LiveStage keeps scene groups: every group's pages sit together at the place of its
// first page, page links to missing groups are dropped, and groups with no pages are removed. Run after every show edit.
export function normalizePageGroups(show){
 if(!show.pageGroups&&!show.pages?.some(p=>p.group!==undefined))return show;
 const ids=new Set((show.pageGroups??[]).map(g=>g.id));for(const p of show.pages)if(p.group!==undefined&&!ids.has(p.group))delete p.group;
 const out=[],placed=new Set();for(const p of show.pages){if(!p.group)out.push(p);else if(!placed.has(p.group)){placed.add(p.group);out.push(...show.pages.filter(x=>x.group===p.group))}}
 show.pages=out;show.pageGroups=(show.pageGroups??[]).filter(g=>placed.has(g.id));if(!show.pageGroups.length)delete show.pageGroups;
 return show;
}
// Rows of the page list: a loose page, or a group with its pages, top first.
export function pageRows(show){const rows=[];for(const p of show.pages){const last=rows.at(-1);if(p.group&&last?.group===p.group)last.pages.push(p);else rows.push(p.group?{group:p.group,pages:[p]}:{page:p})}return rows}
// Attribute families, like the Hog's I/C/P/B record masks: what a cue saved with only some parts records and plays.
export const ATTRIBUTE_FAMILIES={intensity:['intensity','fog','fan'],color:['color','white','amber','mint','colorWheel','colorWheel2','cct','vcw','hue'],position:['pan','tilt','movementSpeed'],beam:['gobo','goboShake','prism','prismRotation','frost','focus','zoom','opticalMode','rotator','strobe']};
export function migrate(show){
 if(!show.pages)show.pages=[{id:'scene-1',name:'Scene 1',color:'#8bc9d0',cues:show.cues.map((c,i)=>({id:'entry-'+(i+1),cue:c.id,fade:2,follow:'manual'}))}];
 if(!show.groups.some(g=>g.id==='movers'))show.groups.push({id:'movers',name:'All moving heads',fixtures:show.fixtures.filter(f=>f.enabled&&['rogue','mh7','beam200','beam7r','jcyw11'].includes(f.profile)).map(f=>f.id)});
 show.media??=[];show.beamPresets??=[];show.playback??={clearFade:3,blindFade:2};show.presets??=[];show.targets??=[];show.triggers??=[];show.zones??=[];show.visualizer??={hiddenGroups:[],hiddenFixtures:[]};show.ledWall??={media:'starfield',brightness:.85,fit:'cover'};
 // The Salvation title art was removed in 0.4.1; a show still showing it gets the default instead.
 if(show.ledWall.media==='salvation-title')show.ledWall.media='starfield';
 show.scenes??=[];show.masters??=defaultMasters();show.playback.sceneFade??=2;
 if(!show.masters.desk.tap&&!Object.values(show.masters.desk).includes('t')&&!show.masters.slots.some(m=>m.key==='t'))show.masters.desk.tap='t';
 // Cues written with "… at 102.975 BPM" in their notes follow tap tempo at that tempo (docs/MIDI-AND-SOUND.md).
 for(const c of show.cues){if(c.bpm!==undefined)continue;const m=/\bat\s+(\d+(?:\.\d+)?)\s*BPM\b/i.exec(c.description??'');if(m&&+m[1]>=20&&+m[1]<=400)c.bpm=+m[1]}
 show.settings.modules??={sound:{enabled:false},midi:{enabled:false,virtualPort:true}};
 syncGroups(show);normalizePageGroups(show);
 // Rêve E-3 warm white from its own colour temperature channel (ch10 = 38: the 3200–3300 K band of Chauvet's chart). Added once
 // where face lights exist and no palette has that id; other fixture types get an approximate 3200 K RGB.
 if(show.fixtures?.some(f=>f.profile==='reveE3')&&Array.isArray(show.palettes)&&!show.palettes.some(p=>p.id==='reve-3200k'))show.palettes.push({id:'reve-3200k',name:'Warm white 3200K',color:'#ffc58a',profiles:[{profile:'reveE3',color:'#000000',amber:0,mint:0,cct:38}]});
 // Intensity limits are only what the operator sets with limit.set: none are added by migration. The face lights' ~12%
 // is a programming guideline (.claude/skills/face-light-levels), not a cap (operator, 2026-12-14).
 show.limits??=[];
 return show;
}
const track=(group,effect,start,duration,params={})=>({group,effect,start,duration,params,fadeIn:1,fadeOut:1});
export function defaults(){
 const fixtures=[];
 for(let i=0;i<8;i++)fixtures.push({id:String(401+i),name:`Backlight ${i+1}`,profile:'colorado',universe:3,address:1+7*i,enabled:true,verified:true,position:[-7+i*2,4.7,-3.5],calibration:{home:[.5,.53],panRange:[0,1],tiltRange:[0,1],invertPan:false,invertTilt:false,reviewed:true}});
 const xs=[-7,-5.5,-4,4,5.5,7];
 for(let i=0;i<6;i++)fixtures.push({id:String(301+i),name:`Rogue ${i+1}`,profile:'rogue',universe:i<4?4:5,address:106+(i<4?i:i-4)*16,enabled:true,verified:true,position:[xs[i],6.3,(i===1||i===4)?0:2],calibration:{home:[.49,.5625],panRange:[0,1],tiltRange:[0,1],invertPan:false,invertTilt:false,reviewed:false}});
 fixtures.push(...mh7Fixtures(),...gridFixtures());
 fixtures.push(...rearHeadFixtures());
 return migrate({version:1,name:'Salvation · lighting study',fixtures,
  groups:[{id:'rear-heads',name:'Rear heads',fixtures:rearHeadFixtures().map(f=>f.id)},...gridGroups(),{id:'mh7s',name:'MH7s · provisional positions',fixtures:mh7Fixtures().map(f=>f.id)},{id:'audience',name:'Audience MH7s',fixtures:['3101','3102']},{id:'backlights',name:'Backlights',fixtures:fixtures.slice(0,8).map(f=>f.id)},{id:'rogues',name:'Front beams',fixtures:fixtures.slice(8,14).map(f=>f.id)},{id:'left',name:'Stage left',fixtures:['401','402','403','404','301','302','303']},{id:'right',name:'Stage right',fixtures:['405','406','407','408','304','305','306']}],
  palettes:[{id:'white',name:'White',color:'#ffffff'},{id:'midnight',name:'Midnight',color:'#335dff'},{id:'orchid',name:'Orchid',color:'#d949f3'},{id:'gold',name:'Gold',color:'#ffb84a'},{id:'ice',name:'Ice',color:'#72e5ff'}],
  points:[],effects:[{id:'ocean-comet',name:'Ocean comet',group:'backlights',effect:'chase',params:{color:'#58ceff',secondary:'#6946e8',speed:1,brightness:.85,width:.25}}],
  cues:[{id:'first-light',name:'First light',description:'A quiet blue wash with a gentle beam fan.',duration:20,loop:true,tracks:[track('backlights','wave',0,20,{color:'#4285ff',secondary:'#aa5cf5',brightness:.5,speed:.35}),track('rogues','sweep',0,20,{color:'#73dcff',brightness:.32,speed:.3,panAmplitude:.025,tiltAmplitude:.01})]},
   {id:'prism-dance',name:'Prism dance',description:'Six beams answer eight washes. A one-minute choreography.',duration:60,loop:false,tracks:[
    track('backlights','chase',0,10,{color:'#52d3ff',secondary:'#6833e8',brightness:.85,speed:1.2,width:.25}),track('rogues','sweep',0,10,{color:'#53d5ff',brightness:.55,speed:.4,panAmplitude:.025,tiltAmplitude:.01}),
    track('backlights','wave',10,10,{color:'#24dbd9',secondary:'#ee4ace',brightness:.8,speed:1}),track('rogues','orbit',10,10,{color:'#de40ef',brightness:.6,speed:.45,panAmplitude:.03,tiltAmplitude:.018,prism:1}),
    track('backlights','pulse',20,10,{color:'#ffb84a',secondary:'#326dff',brightness:.85,speed:.8}),track('rogues','sweep',20,10,{color:'#ffb84a',brightness:.55,speed:.55,panAmplitude:.035,tiltAmplitude:.015,prism:2,gobo:2}),
    track('backlights','mirror',30,10,{color:'#dd54f1',secondary:'#4a5cf5',brightness:.9,speed:.8}),track('rogues','sweep',30,10,{color:'#b75aff',brightness:.65,speed:.4,panAmplitude:.035,tiltAmplitude:.02,prism:1}),
    track('backlights','rainbow',40,10,{brightness:.8,speed:1.1}),track('rogues','orbit',40,10,{color:'#5bdcff',brightness:.7,speed:.6,panAmplitude:.03,tiltAmplitude:.018,prism:2}),
    track('backlights','wave',50,7,{color:'#dee9ff',secondary:'#5864ff',brightness:1,speed:1.2}),track('rogues','sweep',50,7,{color:'#ffffff',brightness:.75,speed:.45,panAmplitude:.025,tiltAmplitude:.01,prism:1,frost:.08}),
    {...track('backlights','static',57,3,{color:'#ffe2ba',brightness:.8}),fadeIn:.3,fadeOut:2.5},{...track('rogues','static',57,3,{color:'#fff0d7',brightness:.65}),fadeIn:.3,fadeOut:2.5}]},
   {id:'afterglow',name:'Afterglow',description:'A slow gold and lavender breathing look.',duration:30,loop:true,tracks:[track('backlights','wave',0,30,{color:'#f1b65b',secondary:'#9f72e8',brightness:.45,speed:.25}),track('rogues','static',0,30,{color:'#ffb54a',brightness:.22,prism:1,frost:.3})]}],
  pages:[{id:'scene-1',name:'Opening',color:'#8bc9d0',cues:[{id:'entry-1',cue:'first-light',fade:3,follow:'manual'},{id:'entry-2',cue:'prism-dance',fade:2,follow:'auto'},{id:'entry-3',cue:'afterglow',fade:4,follow:'manual'}]}],
  media:[],ledWall:{media:'starfield',brightness:.85,fit:'cover'},
  settings:{source:'10.0.0.50',target:'10.0.0.1',port:6454,fps:30,mappings:{3:2,4:3,5:4}},stage:{width:19,depth:10,height:7,estimated:true,notes:'Approximate geometry traced from the stage photo. Fixture order for Rogue IDs is provisional; calibrate in the room.'}});
}

// Patch transcribed from the operator's Hog fixture window. Positions provisional.
export function mh7Fixtures(){
 const rows=[['705',6,1,[-5,.7,-2.9]],['707',6,43,[-2,.7,-2.9]],['708',6,64,[2,.7,-2.9]],['706',6,22,[5,.7,-2.9]],['3101',1,337,[-5.5,6.3,8]],['3102',1,358,[5.5,6.3,8]],['3103',6,235,[-8.5,.7,2]],['3104',6,256,[8.5,.7,2]]];
 return rows.map(([id,universe,address,position])=>({id,name:`MH7 ${id} · ${id==='3101'?'audience left?':id==='3102'?'audience right?':'location provisional'}`,profile:'mh7',universe,address,enabled:true,verified:true,position,calibration:{home:[.5,.5],panRange:[0,1],tiltRange:[0,1],invertPan:false,invertTilt:false,reviewed:false}}));
}

// Six rows, back to front; ascending IDs left to right. Last two positions unknown.
export function gridFixtures(){
 const patches=[[4,1],[4,6],[4,36],[4,11],[4,16],[4,21],[4,26],[4,31],[4,41],[4,46],[4,51],[5,56],[5,61],[5,66],[5,71],[5,76],[5,81],[5,86],[5,91],[5,96],[5,101]];
 const counts=[5,3,4,3,5,3];let index=0;
 return counts.flatMap((count,row)=>Array.from({length:count},(_,col)=>{
  const i=index++,known=i<patches.length;const [universe,address]=patches[i]??[0,0];
  const x=row===0?[-7,-5.8,-1,3,7][col]:-7+14*col/(count-1);
  return {id:known?String(201+i):`grid-pending-${i-20}`,name:`Grid row ${row+1} · ${col+1}${known?'':' · patch unknown'}`,profile:known?'q120':'unknown',universe,address,enabled:known,verified:known,position:[x,6.1,-3.6+row*1.6],calibration:{home:[.5,.5],panRange:[0,1],tiltRange:[0,1],invertPan:false,invertTilt:false,reviewed:known}};
 }));
}
export function gridGroups(){const fixtures=gridFixtures();let offset=0;return [{id:'grid',name:'Ceiling grid · 21 patched / 23 positions',fixtures:fixtures.map(f=>f.id)},...[5,3,4,3,5,3].map((n,i)=>{const ids=fixtures.slice(offset,offset+n).map(f=>f.id);offset+=n;return {id:`grid-row-${i+1}`,name:`Grid row ${i+1} · back to front`,fixtures:ids}})];}

// Hog patches and operator-confirmed left-to-right rear bar order.
export function rearHeadFixtures(){
 return [['4104',120,'7R Beam 230W 16ch'],['4102',78,'7R Beam 230W 16ch'],['3901',162,'200W Beam'],['4103',99,'7R Beam 230W 16ch'],['4101',57,'7R Beam 230W 16ch']].map(([id,address,label],i)=>({id,name:`${id} · ${label}`,colorSlots:structuredClone(id==='3901'?BEAM200_COLOR_PRESETS:BEAM7R_COLOR_PRESETS),profile:id==='3901'?'beam200':'beam7r',universe:3,address,enabled:true,verified:true,position:[-6+i*3,5,-3.5],calibration:{home:[.5,.53],panRange:[0,1],tiltRange:[0,1],invertPan:false,invertTilt:false,reviewed:false}}));
}
