import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Engine} from '../engine/engine.mjs';import {routeOSC} from '../engine/osc-routes.mjs';import {TRIGGER_COMMANDS,COMMANDS} from '../engine/spec.mjs';
import {compose,encode,baseState} from '../engine/render.mjs';import {outputRGB,reveCctKelvin} from '../public/fixture-colors.js';
// Requests from the Salvation show programming (Final Mix, 2026-12-08). Stand-in output only: never armed, nothing sent to a console.
const outputs=[];const standIn=()=>{const o={armed:false,arms:0,sends:0,send(){if(o.armed)o.sends++},status(){return {armed:false,packets:0}},close(){},retarget(){},async check(){return {steps:[]}},async arm(){o.arms++;throw Error('A test must never arm output')}};outputs.push(o);return o};
const seed=fs.readFileSync(new URL('../data/show.json',import.meta.url),'utf8'),dirs=[];
const fresh=()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'prog-'));fs.writeFileSync(path.join(dir,'show.json'),seed);dirs.push(dir);return new Engine({dataDir:dir,output:standIn()})};
test.after(()=>{for(const d of dirs)fs.rmSync(d,{recursive:true,force:true})});
const look=(id,fx,values)=>({cue:{id,name:id,duration:30,loop:true,tracks:[],look:[{id:fx,values}]}});
async function twoPages(e){
 await e.command('cue.save',look('old-loop','301',{intensity:1,pan:.3,tilt:.4}));await e.command('cue.save',look('new-look','401',{intensity:1,color:'#ff0000'}));
 await e.command('page.save',{page:{id:'tls14',name:'TLS14',cues:[{id:'a',cue:'old-loop',fade:0,follow:'manual'}]}});
 await e.command('page.save',{page:{id:'tls2',name:'TLS2',cues:[{id:'b',cue:'new-look',fade:0,follow:'manual'}]}});
}
const runningIds=e=>e.running().map(r=>r.cue.id).sort();

test('#1 one page or one cue can be released from a trigger or OSC; the other pages keep running',async()=>{
 const e=fresh();await twoPages(e);await e.command('page.go',{id:'tls14'});await e.command('page.go',{id:'tls2'});assert.deepEqual(runningIds(e),['new-look','old-loop']);
 assert.ok(TRIGGER_COMMANDS.includes('page.release')&&TRIGGER_COMMANDS.includes('cue.release'));
 await e.command('trigger.save',{trigger:{id:'tls2-clear',name:'tls2-clear',command:'page.release',args:{id:'tls14',fade:0}}});
 await e.command('trigger.fire',{id:'tls2-clear'});assert.deepEqual(runningIds(e),['new-look'],'only TLS14 let go');
 const rt={stack:null,output:{armed:false},revision:1};
 assert.deepEqual(routeOSC('/stagelight/page/release',['TLS14',0],e.show,rt),{command:'page.release',args:{id:'tls14',fade:0}});
 assert.deepEqual(routeOSC('/stagelight/page/release',['tls2'],e.show,rt),{command:'page.release',args:{id:'tls2'}});
 assert.deepEqual(routeOSC('/stagelight/cue/release',['new-look',2],e.show,rt),{command:'cue.release',args:{id:'new-look',fade:2}});
 assert.throws(()=>routeOSC('/stagelight/page/release',['nope'],e.show,rt),/Unknown page/);
 await e.command('cue.release',{id:'new-look',fade:0},{origin:{kind:'osc',ip:'127.0.0.1'}});assert.deepEqual(runningIds(e),[]);
 await e.close?.();
});

test('#2 a page (or entry) with releaseOthers lets go of every other page’s cues on GO',async()=>{
 const e=fresh();await twoPages(e);await e.command('page.go',{id:'tls14'});
 await e.command('page.save',{page:{id:'tls2',name:'TLS2',releaseOthers:true,cues:[{id:'b',cue:'new-look',fade:0,follow:'manual'}]}});
 await e.command('page.go',{id:'tls2'});assert.deepEqual(runningIds(e),['new-look'],'the old page did not survive the GO');
 // An entry can turn it off for itself.
 await e.command('page.go',{id:'tls14'});await e.command('page.save',{page:{id:'tls2',name:'TLS2',releaseOthers:true,cues:[{id:'b',cue:'new-look',fade:0,follow:'manual',releaseOthers:false}]}});
 await e.command('page.go',{id:'tls2',entry:'b'});assert.deepEqual(runningIds(e),['new-look','old-loop']);
 await e.close?.();
});

test('#3 point.save takes explicit positions, with or without capturing live ones',async()=>{
 const e=fresh();await e.command('point.save',{id:'light-set',name:'Light set',positions:{705:{pan:.2,tilt:.682},706:{pan:.8,tilt:.682}}});
 assert.deepEqual(e.show.points.find(p=>p.id==='light-set').positions,{705:{pan:.2,tilt:.682},706:{pan:.8,tilt:.682}});
 await e.command('point.save',{id:'mix',name:'Mix',fixtures:['707','705'],positions:{705:{pan:.1,tilt:.1}}});const mix=e.show.points.find(p=>p.id==='mix').positions;
 assert.deepEqual(mix['705'],{pan:.1,tilt:.1},'explicit wins');assert.ok(typeof mix['707'].pan==='number','707 captured live');
 await assert.rejects(e.command('point.save',{id:'x',name:'X'}),/Give fixtures/);await assert.rejects(e.command('point.save',{id:'x',name:'X',positions:{nope:{pan:0,tilt:0}}}),/Unknown fixture/);
 await assert.rejects(e.command('point.save',{id:'x',name:'X',positions:{705:{pan:2,tilt:0}}}));
 await e.close?.();
});

test('#4 programmer-held fixtures under a running cue are reported, with the fixtures to clear',async()=>{
 const e=fresh();await e.command('cue.save',look('down','301',{intensity:1,pan:.5,tilt:.2}));await e.command('cue.play',{id:'down'});
 assert.ok(!e.health().some(h=>h.id==='programmer'));
 await e.command('fixture.set',{ids:['301'],values:{pan:.9,tilt:.9}});
 const h=e.health().find(h=>h.id==='programmer');assert.ok(h);assert.deepEqual(h.clear,['301']);assert.match(h.message,/1 fixture is held by the programmer \(pan, tilt\) while down runs.*Clear \(C\)/);
 await e.command('override.release',{ids:h.clear,fade:0});assert.ok(!e.health().some(h=>h.id==='programmer'));
 await e.close?.();
});

test('#5 Rêve E-3 channels 8–12 are attributes; the 3200 K palette uses its colour temperature channel',async()=>{
 assert.equal(reveCctKelvin(5),null);assert.equal(reveCctKelvin(38),3200);assert.equal(reveCctKelvin(63),3600);assert.equal(reveCctKelvin(203),5600);assert.equal(reveCctKelvin(250),8000);
 const e=fresh(),f=e.show.fixtures.find(x=>x.profile==='reveE3');
 // The Hog face look: dimmer 255/205, RGB 180/255/103, ch9–12 128/63/50/143, copied byte for byte.
 const st={...baseState(f),intensity:(255*256+205)/65535,color:[180/255,1,103/255],amber:0,mint:0,vcw:128,cct:63,hue:50,rotator:143};
 const p=encode(e.show,[st]).get(e.show.settings.mappings[f.universe]),b=f.address-1;assert.deepEqual([...p.subarray(b,b+12)],[255,205,180,255,103,0,0,0,128,63,50,143]);
 const warm=outputRGB('reveE3',[0,0,0],0,f,{cct:38});assert.ok(warm[0]===1&&warm[2]<warm[1]&&warm[1]<1,'preview shows warm white');
 const pal=e.show.palettes.find(p=>p.id==='reve-3200k');assert.equal(pal.profiles[0].cct,38);
 await e.command('palette.apply',{id:'reve-3200k',ids:[f.id]});assert.equal(e.overrides[f.id].cct,38);
 await e.command('fixture.set',{ids:[f.id],values:{color:'#ff0000'}});assert.equal(e.overrides[f.id].cct,undefined,'a plain colour clears the colour temperature');
 assert.ok(COMMANDS['fixture.set'].schema.properties.values.properties.cct);
 await e.close?.();
});

test('#6 a group limit holding fixtures below what is asked is reported',async()=>{
 const e=fresh(),face=e.show.groups.find(g=>g.id==='face-lights').fixtures.slice(0,3);assert.ok(!e.show.limits.some(l=>l.group==='face-lights'),'no face-light cap unless the operator sets one');await e.command('limit.set',{group:'face-lights',max:.12});
 e.tick();assert.ok(!e.health().some(h=>h.id==='limit:face-lights'));
 await e.command('master.set',{value:1});await e.command('fixture.set',{ids:face,values:{intensity:.2}});e.tick();
 const h=e.health().find(h=>h.id==='limit:face-lights');assert.ok(h);assert.match(h.message,/3 fixtures capped at 12% by the group limit \(asked for up to 20%\)/);
 assert.ok(e.frames.filter(f=>face.includes(f.id)).every(f=>f.intensity<=.12+1e-9),'still capped');
 await e.command('fixture.set',{ids:face,values:{intensity:.1}});e.tick();assert.ok(!e.health().some(h=>h.id==='limit:face-lights'));
 await e.close?.();
});

test('#7 a static track without a layer keeps the look’s pan and tilt',async()=>{
 const e=fresh();await e.command('cue.save',{cue:{id:'fill',name:'fill',duration:2,loop:true,look:[{id:'705',values:{intensity:1,pan:.2,tilt:.682}}],
  tracks:[{fixtures:['705'],effect:'static',start:0,duration:.1,fadeIn:0,fadeOut:0,params:{color:'#ffffff',brightness:1}},{fixtures:['706'],effect:'sweep',start:0,duration:2,params:{}}]}});
 const cue=e.show.cues.find(c=>c.id==='fill'),at=s=>compose(e.show,cue,s).find(x=>x.id==='705');
 assert.deepEqual([at(.05).pan,at(.05).tilt],[.2,.682],'during the flash');assert.deepEqual([at(.5).pan,at(.5).tilt],[.2,.682],'after it');
 assert.equal(at(.05).intensity,1);
 // A position effect still moves its heads.
 const sw=s=>compose(e.show,cue,s).find(x=>x.id==='706');assert.ok(Math.abs(sw(.3).pan-sw(1.3).pan)+Math.abs(sw(.3).tilt-sw(1.3).tilt)>1e-3,'the sweep moves 706');
 await e.close?.();
});

test('nothing here armed output or sent toward a console',()=>{assert.ok(outputs.length>=7);for(const o of outputs){assert.equal(o.arms,0);assert.equal(o.sends,0)}});
