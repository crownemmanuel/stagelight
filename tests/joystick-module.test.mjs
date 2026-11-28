import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';
import {Engine} from '../engine/engine.mjs';import {COMMANDS,validateShow} from '../engine/spec.mjs';
// USB joystick module (docs/JOYSTICK.md): the helper reads the stick, the engine steers the selected moving heads.
process.env.LIGHTS_IO_BIN=path.resolve('tests/fixtures/fake-io.mjs');
const output=()=>({armed:false,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false},async check(){return {ok:true,steps:[]}}});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=2000)=>{const t0=Date.now();while(!fn()){if(Date.now()-t0>ms)throw Error('timed out');await wait(10)}};
const axis=(io,a,value)=>io.receive(JSON.stringify({ev:'axis',id:0,axis:a,code:0,value}));
const pos=(e,id)=>({pan:e.overrides[id]?.pan,tilt:e.overrides[id]?.tilt});

test('Joystick module: off by default, MCP tools exist, modules.set saves it in the show',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});assert.equal(e.mods,null);
 assert.equal((await e.command('modules.status')).joystick.enabled,false);
 assert.match(COMMANDS['modules.set'].description,/joystick/);assert.match(COMMANDS['modules.status'].description,/joystick/,'read back with lights_modules_status');
 await e.command('modules.set',{joystick:{enabled:true,speed:'fast'}});assert.equal(e.show.settings.modules.joystick.speed,'fast');validateShow(e.show);
 await assert.rejects(e.command('modules.set',{joystick:{enabled:true,speed:'warp'}}));
 await until(()=>e.mods.joystick.devices.size);
 const st=(await e.command('modules.status')).joystick;assert.equal(st.connected[0].name,'Extreme 3D pro');assert.equal(st.connected[0].vendor,1133);
 assert.deepEqual(e.runtime().joystick,{name:'Extreme 3D pro',speed:'fast'});assert.equal((await e.command('modules.status')).joystick.enabled,true);
 await e.command('modules.set',{joystick:{enabled:false}});assert.equal(e.mods,null,'all modules off stops the helper');assert.equal(e.runtime().joystick,undefined);
});

test('Joystick steers only selected moving heads, forward tilts up, a resting stick sends nothing',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});const head=e.show.fixtures.find(f=>['mh7','rogue'].includes(f.profile)),wash=e.show.fixtures.find(f=>f.profile==='colorado');
 await e.command('modules.set',{joystick:{enabled:true}});const j=e.mods.joystick;j.stepMs=10;await until(()=>j.devices.size);
 await e.command('selection.set',{ids:[head.id,wash.id]});const start=e.frames.find(f=>f.id===head.id);
 axis(e.mods.io,'LeftStickX',.05);axis(e.mods.io,'LeftStickY',-.05);await wait(60);assert.equal(j.moves,0,'centre drift inside the dead zone sends nothing');assert.equal(j.timer,null);
 axis(e.mods.io,'LeftStickX',1);axis(e.mods.io,'LeftStickY',1);await until(()=>j.moves>3);await wait(30);
 const p=pos(e,head.id);assert.ok(p.pan>start.pan,'right pans up the range');assert.ok(p.tilt>start.tilt,'forward tilts up');assert.equal(e.overrides[wash.id]?.pan,undefined,'non-moving fixtures are skipped');
 axis(e.mods.io,'LeftStickX',0);axis(e.mods.io,'LeftStickY',0);await wait(30);assert.equal(j.timer,null,'stops at rest');const n=j.moves;await wait(60);assert.equal(j.moves,n);
 await e.command('modules.set',{joystick:{enabled:true,invertY:true}});axis(e.mods.io,'LeftStickY',1);await until(()=>j.moves>n+2);axis(e.mods.io,'LeftStickY',0);await wait(30);assert.ok(pos(e,head.id).tilt<p.tilt+1e-9,'invertY flips forward');
 await e.mods.close();e.mods=null;
});

test('Joystick buttons 3/4 step one moving head at a time through the group, wrapping, without Highlight',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});
 const heads=e.show.fixtures.filter(f=>['mh7','rogue'].includes(f.profile)).slice(0,3).map(f=>f.id),wash=e.show.fixtures.find(f=>f.profile==='colorado').id;
 await e.command('group.save',{id:'jtest',name:'J test',fixtures:[heads[0],wash,heads[1],heads[2]]});
 await e.command('modules.set',{joystick:{enabled:true}});const j=e.mods.joystick;await until(()=>j.devices.size);
 const press=n=>e.mods.io.receive(JSON.stringify({ev:'button',id:0,button:'Unknown',code:0x90000+n,pressed:true}));
 await e.command('selection.group',{group:'jtest'});
 const sel=async n=>{press(n);await j.queue;return e.selection.ids};
 assert.deepEqual(await sel(3),[heads[0]],'next from a whole group starts at the first head');
 assert.deepEqual(await sel(3),[heads[1]],'the wash light is skipped');
 assert.deepEqual(await sel(3),[heads[2]]);assert.deepEqual(await sel(3),[heads[0]],'wraps round');
 assert.deepEqual(await sel(4),[heads[2]],'previous wraps back');assert.equal(e.selection.group,'jtest','the group stays chosen');
 assert.equal(e.highlight,false,'no Highlight');
 press(7);await j.queue;assert.deepEqual(e.selection.ids,[heads[2]],'unmapped buttons do nothing');
 await e.command('modules.set',{joystick:{enabled:true,buttons:{'1':'next','3':'none'}}});
 assert.deepEqual(await sel(3),[heads[2]],'a button set to none does nothing');assert.deepEqual(await sel(1),[heads[0]],'remapped trigger steps');
 const st=(await e.command('modules.status')).joystick;assert.equal(st.buttons['1'],'next');assert.equal(st.buttons['4'],'back');assert.deepEqual(st.lastButton,{button:1,action:'next'});
 await assert.rejects(e.command('modules.set',{joystick:{enabled:true,buttons:{'2':'fly'}}}));
});

test('Joystick buttons 6 / 1 / 5 set Fine / Normal / Fast, saved in the show, without re-running the sound set-up',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});
 await e.command('modules.set',{sound:{enabled:true,device:'Dante Virtual Soundcard'},joystick:{enabled:true}});const j=e.mods.joystick;await until(()=>j.devices.size);
 let soundSetups=0;const configure=e.mods.sound.configure.bind(e.mods.sound);e.mods.sound.configure=()=>{soundSetups++;configure()};
 const press=async n=>{e.mods.io.receive(JSON.stringify({ev:'button',id:0,button:'Unknown',code:0x90000+n,pressed:true}));await j.queue};
 await press(6);assert.equal(e.show.settings.modules.joystick.speed,'fine');assert.equal(j.speed(),.025);assert.equal(e.runtime().joystick.speed,'fine');
 await press(5);assert.equal(e.show.settings.modules.joystick.speed,'fast');assert.equal(j.speed(),.25);
 await press(1);assert.equal(e.show.settings.modules.joystick.speed,'normal');assert.equal(e.show.settings.modules.joystick.enabled,true);
 assert.equal(soundSetups,0,'speed buttons never touch the sound module (its set-up lets go of follow cues)');
 await e.command('modules.set',{sound:{enabled:true,device:'MacBook Pro Microphone'}});assert.equal(soundSetups,1,'a real sound change still sets it up');
});

test('Joystick dial sets the selection intensity only once moved and picked up, so the lights never jump',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});
 const ids=e.show.fixtures.filter(f=>f.profile==='colorado').slice(0,2).map(f=>f.id);
 await e.command('modules.set',{joystick:{enabled:true}});const j=e.mods.joystick;await until(()=>j.devices.size);
 const dial=async pct=>{e.mods.io.receive(JSON.stringify({ev:'axis',id:0,axis:'Unknown',code:0x10036,value:1-2*(.025+.95*pct)}));await wait(5);while(j.dialBusy)await wait(5)};
 const level=()=>e.overrides[ids[0]]?.intensity;
 await e.command('selection.set',{ids});await e.command('fixture.set',{ids,values:{intensity:.6}});
 await dial(.1);assert.equal(level(),.6,'a dial sitting elsewhere changes nothing');
 await dial(.3);assert.equal(level(),.6,'moving below the current level does not take over yet');
 await dial(.62);assert.ok(Math.abs(level()-.62)<.002,'crossing the level picks it up');assert.ok(Math.abs(e.overrides[ids[1]].intensity-.62)<.002,'every selected fixture follows');
 await dial(.2);assert.ok(Math.abs(level()-.2)<.002,'then it follows the dial both ways');
 await dial(1);assert.equal(level(),1);
 const other=e.show.fixtures.find(f=>f.profile==='colorado'&&!ids.includes(f.id)).id;
 await e.command('selection.set',{ids:[other]});await e.command('fixture.set',{ids:[other],values:{intensity:.4}});
 await dial(.9);assert.equal(e.overrides[other].intensity,.4,'a new selection has to be picked up again');
 await dial(.41);assert.ok(Math.abs(e.overrides[other].intensity-.41)<.002);
 assert.equal((await e.command('modules.status')).joystick.dial.pickedUp,true);
 await e.command('modules.set',{joystick:{enabled:true,dial:'none'}});await dial(.1);assert.ok(Math.abs(e.overrides[other].intensity-.41)<.002,'dial none does nothing');
});

test('Joystick dial still respects a group limit such as the face lights 12%',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});
 const lamp=e.show.fixtures.find(f=>f.profile==='colorado').id;await e.command('group.save',{id:'jface',name:'Face stand-in',fixtures:[lamp]});const face={fixtures:[lamp]};
 await e.command('limit.set',{group:'jface',max:.12});
 await e.command('modules.set',{joystick:{enabled:true}});const j=e.mods.joystick;await until(()=>j.devices.size);
 const id=face.fixtures[0];await e.command('selection.set',{ids:[id]});
 for(const pct of [0,.02,.5,1]){e.mods.io.receive(JSON.stringify({ev:'axis',id:0,axis:'Unknown',code:0x10036,value:1-2*(.025+.95*pct)}));await wait(5);while(j.dialBusy)await wait(5)}
 e.tick();assert.ok(e.frames.find(f=>f.id===id).intensity<=.12+1e-9,'output stays at or under 12%');
});

test('Moving the dial ends Highlight, which would otherwise hide the level at full',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});
 const id=e.show.fixtures.find(f=>f.profile==='colorado').id;
 await e.command('modules.set',{joystick:{enabled:true}});const j=e.mods.joystick;await until(()=>j.devices.size);
 await e.command('selection.set',{ids:[id]});await e.command('fixture.set',{ids:[id],values:{intensity:.5}});await e.command('highlight.set',{enabled:true});
 const dial=async pct=>{e.mods.io.receive(JSON.stringify({ev:'axis',id:0,axis:'Unknown',code:0x10036,value:1-2*(.025+.95*pct)}));await wait(5);while(j.dialBusy)await wait(5)};
 await dial(.2);assert.equal(e.highlight,true,'a dial left elsewhere does not end Highlight');
 await dial(.5);await dial(.3);assert.equal(e.highlight,false,'taking over ends Highlight');assert.ok(Math.abs(e.overrides[id].intensity-.3)<.002);
 e.tick();assert.ok(Math.abs(e.frames.find(f=>f.id===id).intensity-.3)<.01,'the dial level is what shows');
});

test('Top hat held moves zoom (up/down) and focus (right/left) of fixtures that have them; a tap nudges; release stops',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});
 const col=e.show.fixtures.find(f=>f.profile==='colorado').id,rogue=e.show.fixtures.find(f=>f.profile==='rogue').id;
 await e.command('modules.set',{joystick:{enabled:true}});const j=e.mods.joystick;j.stepMs=10;await until(()=>j.devices.size);
 const hat=(b,pressed)=>e.mods.io.receive(JSON.stringify({ev:'button',id:0,button:b,code:589840,pressed}));
 const settle=async()=>{await wait(5);while(j.hatBusy)await wait(5)};
 await e.command('selection.set',{ids:[col,rogue]});await e.command('fixture.set',{ids:[col,rogue],values:{zoom:.5,focus:.5}});
 hat('DPadUp',true);hat('DPadUp',false);await settle();
 assert.ok(e.overrides[col].zoom>.5&&e.overrides[col].zoom<.52,'a tap nudges zoom up a little');assert.equal(e.overrides[rogue].zoom,.5,'no zoom on a Rogue');
 hat('DPadUp',true);await wait(150);hat('DPadUp',false);await settle();const z=e.overrides[col].zoom;assert.ok(z>.52,'holding keeps zooming');
 await wait(40);assert.equal(e.overrides[col].zoom,z,'release stops');assert.equal(j.hatTimer,null);
 hat('DPadDown',true);await wait(80);hat('DPadDown',false);await settle();assert.ok(e.overrides[col].zoom<z,'down zooms the other way');
 hat('DPadRight',true);await wait(80);hat('DPadRight',false);await settle();assert.ok(e.overrides[rogue].focus>.5,'right raises focus');assert.equal(e.overrides[col].focus,.5,'no focus on a Colorado');
 hat('DPadLeft',true);await wait(400);hat('DPadLeft',false);await settle();assert.ok(e.overrides[rogue].focus<.5);
 await e.command('modules.set',{joystick:{enabled:true,speed:'fast',hat:'none'}});const f=e.overrides[rogue].focus;hat('DPadRight',true);await wait(40);hat('DPadRight',false);await settle();assert.equal(e.overrides[rogue].focus,f,'hat none does nothing');
 assert.equal((await e.command('modules.status')).joystick.hat.action,'none');
});

test('Thumb button 2 quick-selects a group (default audience), changeable in the show settings',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});
 const heads=e.show.fixtures.filter(f=>['mh7','rogue'].includes(f.profile)).slice(0,2).map(f=>f.id),col=e.show.fixtures.find(f=>f.profile==='colorado').id;
 await e.command('modules.set',{joystick:{enabled:true}});const j=e.mods.joystick;await until(()=>j.devices.size);
 const press=async n=>{e.mods.io.receive(JSON.stringify({ev:'button',id:0,button:'East',code:0x90000+n,pressed:true}));await j.queue};
 await e.command('modules.set',{joystick:{enabled:true,quickGroup:'gone'}});await e.command('selection.set',{ids:[col]});await press(2);assert.deepEqual(e.selection.ids,[col],'a group not in the show changes nothing');
 await e.command('modules.set',{joystick:{enabled:true,quickGroup:'audience'}});await e.command('group.save',{id:'audience',name:'Audience MH7s',fixtures:heads});
 await press(2);assert.deepEqual(e.selection.ids,heads);assert.equal(e.selection.group,'audience','it becomes the active group');
 await press(3);assert.deepEqual(e.selection.ids,[heads[0]],'buttons 3/4 then step through it');
 await e.command('group.save',{id:'washes',name:'Washes',fixtures:[col]});await e.command('modules.set',{joystick:{enabled:true,quickGroup:'washes'}});
 await press(2);assert.deepEqual(e.selection.ids,[col]);assert.equal((await e.command('modules.status')).joystick.quickGroup,'washes');
 await e.command('modules.set',{joystick:{enabled:true,quickGroup:'all'}});await press(2);assert.equal(e.selection.group,'all');
});

test('Base buttons: 8 sends heads home, position:<id> recalls a saved position, beam:<id> applies a beam look',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});
 const heads=e.show.fixtures.filter(f=>f.profile==='rogue').slice(0,2),ids=heads.map(f=>f.id);
 await e.command('modules.set',{joystick:{enabled:true}});const j=e.mods.joystick;await until(()=>j.devices.size);
 const press=async n=>{e.mods.io.receive(JSON.stringify({ev:'button',id:0,button:'Unknown',code:0x90000+n,pressed:true}));await j.queue};
 await e.command('selection.set',{ids});await e.command('fixture.set',{ids,values:{pan:.9,tilt:.1}});
 await press(8);for(const f of heads){assert.equal(e.overrides[f.id].pan,f.calibration.home[0]);assert.equal(e.overrides[f.id].tilt,f.calibration.home[1])}
 await e.command('fixture.set',{ids,values:{pan:.3,tilt:.7}});await e.command('point.save',{id:'jpos',name:'J pos',fixtures:ids});
 await e.command('fixture.set',{ids,values:{focus:.8,frost:.4}});await e.command('beam.capture',{id:'jbeam',name:'J beam',ids:[ids[0]]});
 await e.command('fixture.set',{ids,values:{pan:.5,tilt:.5,focus:.1,frost:0}});
 await e.command('modules.set',{joystick:{enabled:true,buttons:{'10':'position:jpos','7':'beam:jbeam','9':'beam:missing'}}});
 await press(10);assert.equal(e.overrides[ids[1]].pan,.3);assert.equal(e.overrides[ids[1]].tilt,.7);
 await press(7);assert.equal(e.overrides[ids[1]].focus,.8);assert.equal(e.overrides[ids[1]].pan,.3,'a beam look keeps position');
 await press(9);assert.equal(e.overrides[ids[1]].focus,.8,'a missing look does nothing');
 await assert.rejects(e.command('modules.set',{joystick:{enabled:true,buttons:{'11':'beam:'}}}));
 const st=(await e.command('modules.status')).joystick;assert.equal(st.buttons['8'],'home');assert.equal(st.buttons['10'],'position:jpos');
});
