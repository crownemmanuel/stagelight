// Plugin system and the built-in TP-Link Kasa plugin (docs/PLUGINS.md), against stand-in devices and a stand-in Kasa
// cloud on 127.0.0.1 (tests/fixtures/fake-kasa.mjs). Nothing here reaches a real plug or tplinkcloud.com.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';import {validateShow,COMMANDS} from '../engine/spec.mjs';import {HUMAN_ONLY,assistantTools,toolName} from '../engine/assistant.mjs';import {REMOTE_REFUSED} from '../engine/remote.mjs';
import {create} from '../engine/plugins/kasa/plugin.mjs';import {encrypt,decrypt,parseSysinfo,setCommand} from '../engine/plugins/kasa/protocol.mjs';
import {FakeDevice,FakeCloud} from './fixtures/fake-kasa.mjs';

const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=3000,what='condition')=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await wait(20)}assert.fail('timed out waiting for '+what)};
const A='A'.repeat(40),B='B'.repeat(40),C='C'.repeat(40),D='D'.repeat(40);

async function kit({strip=false,password='secret'}={}){
 const fan=await new FakeDevice({id:A,alias:'Fan 1'}).listen();
 const lamp=await new FakeDevice({id:D,alias:'Lobby lamp',kind:'bulb',model:'KL110(US)'}).listen();
 const devs=[fan,lamp];let st=null;
 if(strip){st=await new FakeDevice({id:B,alias:'Strip',model:'HS300(US)',children:[{id:'00',alias:'Hazer',on:false},{id:'01',alias:'Spare',on:true}]}).listen();devs.push(st)}
 const away=new FakeDevice({id:C,alias:'Back fan',model:'KP125M(US)'});devs.push(away);
 const cloud=await new FakeCloud(devs,{password}).listen();
 const targets=[fan,lamp,...(st?[st]:[])].map(d=>d.target);
 const close=async()=>{await cloud.close();for(const d of [fan,lamp,st])if(d?.udp)await d.unplug()};
 return {fan,lamp,strip:st,away,cloud,targets,close};
}
const options=k=>({cloudUrl:k.cloud.url,discoveryTargets:k.targets,localPollMs:100,cloudPollMs:500,statePollMs:300,timeoutMs:400});

function rig(k,{dataDir}={}){
 let time=0;const output={armed:false,send(){},status(){return {armed:this.armed}},async arm(){this.armed=true},close(){this.armed=false}};
 const e=new Engine({output,dataDir,clock:()=>time,plugins:{options:{kasa:options(k)},minInterval:0,backoff:20}});
 return {e,output,tick:()=>{time+=0.05;e.tick()}};
}
async function enabled(e,k){
 await e.command('plugin.enable',{id:'kasa',enabled:true});
 await until(async()=>(await e.command('plugin.devices',{})).devices.filter(d=>d.reach?.startsWith('local')).length>=2,3000,'local discovery');
}

test('Kasa local protocol: autokey cipher matches the known vector and round-trips; sysinfo and set commands per kind',()=>{
 assert.equal(encrypt('{"system":{"get_sysinfo":{}}}').toString('hex'),'d0f281f88bff9af7d5ef94b6d1b4c09fec95e68fe187e8caf08bf68bf6');
 assert.equal(decrypt(encrypt('{"a":"é"}')),'{"a":"é"}');
 const plug=parseSysinfo({deviceId:A,alias:'Fan',model:'HS103(US)',type:'IOT.SMARTPLUGSWITCH',relay_state:1});assert.equal(plug.on,true);assert.equal(plug.kind,'plug');
 const bulb=parseSysinfo({deviceId:D,alias:'Lamp',model:'KL110(US)',mic_type:'IOT.SMARTBULB',light_state:{on_off:0}});assert.equal(bulb.on,false);assert.equal(bulb.kind,'bulb');
 assert.deepEqual(setCommand('plug',true),{system:{set_relay_state:{state:1}}});
 assert.ok(setCommand('bulb',false)['smartlife.iot.smartbulb.lightingservice']);
 assert.deepEqual(setCommand('plug',true,B+'00').context,{child_ids:[B+'00']});
});

test('Kasa plugin: finds devices on the network, signs in, switches locally with readback, strip outlets, cloud-only devices, token renewal and fallback to the cloud',async()=>{
 const k=await kit({strip:true});let saved=null;let changes=0;
 const p=create({id:'kasa',name:'TP-Link Kasa',options:options(k),store:{get:()=>saved,set:v=>{saved=structuredClone(v)}},log:()=>{},changed:()=>changes++});
 try{
  await p.start();await until(()=>p.list().some(d=>d.id===A&&d.reach==='local'),3000,'fan found locally');
  await until(()=>p.list().some(d=>d.id===B+'00'),3000,'strip outlets');
  assert.ok(!p.list().some(d=>d.id===C),'cloud-only device is not visible before sign-in');
  await assert.rejects(p.login({email:'op@example.com',password:'wrong'}),/password/i);
  await p.login({email:'op@example.com',password:'secret'});assert.equal(saved.email,'op@example.com');assert.ok(saved.token);
  assert.ok(!('password' in p.status()),'status never carries the password');assert.ok(!JSON.stringify(p.status()).includes('secret'));
  await until(()=>p.list().some(d=>d.id===C&&d.reach==='cloud'),3000,'cloud-only device');
  let r=await p.set(A,true);assert.deepEqual([r.on,r.confirmed,r.via],[true,true,'local']);assert.equal(k.fan.on,true);
  r=await p.set(D,true);assert.equal(r.on,true);assert.equal(k.lamp.on,true);
  r=await p.set(B+'00',true);assert.equal(r.on,true);assert.equal(k.strip.children[0].on,true);assert.equal(k.strip.children[1].on,true,'other outlet untouched');
  r=await p.set(C,true);assert.equal(r.via,'cloud');assert.equal(k.away.on,true);
  k.cloud.expireTokens();r=await p.set(C,false);assert.equal(r.on,false,'expired token renewed with the saved password');assert.equal(k.away.on,false);
  await k.fan.unplug();r=await p.set(A,false);assert.equal(r.via,'cloud','unplugged from the LAN: falls back to the cloud');assert.equal(k.fan.on,false);
  k.away.cloudOnline=false;await assert.rejects(p.set(C,true),/offline/i);
  assert.ok(changes>0,'changes are reported to the host');
  await p.logout?.();assert.equal(saved?.password,undefined);assert.equal(saved?.token,undefined);
 }finally{p.close();await k.close()}
});

test('Plugin host: enable, patch into a group, switch directly while disarmed, follow the show only while armed, blackout hold, rate and retries',async()=>{
 const k=await kit();const {e,tick}=rig(k);
 try{
  const list=await e.command('plugin.list');const kasa=list.plugins.find(x=>x.id==='kasa');assert.ok(kasa);assert.equal(kasa.enabled,false);
  await assert.rejects(e.command('plugin.patch',{plugin:'kasa',devices:[{device:A}]}),/off on this computer/);
  await enabled(e,k);
  await e.command('plugin.login',{id:'kasa',fields:{email:'op@example.com',password:'secret'}});
  const r=await e.command('plugin.patch',{plugin:'kasa',devices:[{device:A,onBlackout:'hold'},{device:D}],group:'fans',groupName:'Fans & practicals'});
  assert.deepEqual(r.created.fixtures,['9001','9002']);
  const g=e.show.groups.find(x=>x.id==='fans');assert.deepEqual(g.fixtures,['9001','9002']);assert.equal(g.name,'Fans & practicals');
  const f=e.show.fixtures.find(x=>x.id==='9001');assert.equal(f.profile,'switch');assert.deepEqual(f.device,{plugin:'kasa',id:A,onBlackout:'hold'});
  assert.equal(k.fan.on,false);assert.equal(k.lamp.on,false,'patching never switches anything');
  // Patching the same device again updates the fixture instead of adding another.
  await e.command('plugin.patch',{plugin:'kasa',devices:[{device:A,name:'Stage fan',onBlackout:'hold'}]});assert.equal(e.show.fixtures.filter(x=>x.device?.id===A).length,1);assert.equal(e.show.fixtures.find(x=>x.id==='9001').name,'Stage fan');
  const dl=await e.command('plugin.devices',{plugin:'kasa'});assert.equal(dl.devices.find(d=>d.id===A).fixture,'9001');assert.deepEqual(dl.devices.find(d=>d.id===A).groups,['fans']);

  // Disarmed: plugin.switch is a direct command and waits for each device to confirm.
  let s=await e.command('plugin.switch',{group:'fans',on:true});
  assert.ok(s.results.every(x=>x.confirmed&&x.on===true),JSON.stringify(s.results));assert.equal(k.fan.on,true);assert.equal(k.lamp.on,true);
  assert.equal(e.overrides['9001'].intensity,1,'the programmer agrees with what was switched');
  s=await e.command('plugin.switch',{ids:['9001','9002'],on:false});assert.equal(k.fan.on,false);assert.equal(k.lamp.on,false);
  await e.command('override.release',{fade:0});tick();
  // Disarmed, the show does not drive devices.
  await e.command('fixture.set',{ids:['9002'],values:{intensity:1}});tick();await wait(150);assert.equal(k.lamp.on,false,'disarmed: the show does not switch devices');
  await assert.rejects(e.command('plugin.sync',{}),/Arm output first/);
  await e.command('override.release',{fade:0});tick();

  await e.command('output.arm',{confirmation:'ENABLE_PHYSICAL_OUTPUT',keepLook:true});tick();await wait(150);
  assert.equal(k.fan.on,false);assert.equal(k.lamp.on,false,'arming with nothing lit switches nothing');
  await e.command('fixture.set',{ids:['9001','9002'],values:{intensity:0.6}});tick();
  await until(()=>k.fan.on&&k.lamp.on,2000,'armed: programmer switches devices on');
  await until(()=>e.runtime().switches?.['9001']?.on===true&&!e.runtime().switches['9001'].pending,2000,'runtime readback');
  await e.command('blackout.set',{enabled:true});tick();await until(()=>!k.lamp.on,2000,'blackout switches the lamp off');await wait(100);assert.equal(k.fan.on,true,'hold: blackout leaves the fan on');
  await e.command('blackout.set',{enabled:false});tick();await until(()=>k.lamp.on,2000,'back on after blackout');
  // Someone switched the lamp by hand: plugin.sync puts it back to what the show has.
  k.lamp.on=false;s=await e.command('plugin.sync',{});assert.equal(k.lamp.on,true);assert.ok(s.results.length>=2);

  // A device that never confirms is retried, then reported.
  const lampOffs=()=>k.lamp.commands.filter(c=>c['smartlife.iot.smartbulb.lightingservice']?.transition_light_state?.on_off===0).length,before=lampOffs();
  k.lamp.stuck=true;await e.command('fixture.set',{ids:['9002'],values:{intensity:0}});tick();
  await until(()=>/after 3 tries/.test(e.runtime().switches?.['9002']?.error??''),3000,'unconfirmed switch gives up after its retries');
  assert.match(e.runtime().switches['9002'].error,/after 3 tries/);
  assert.ok(e.runtime().health.some(h=>h.id==='switch'),'shows in health');
  assert.equal(lampOffs()-before,3,'three tries, then it stops');
  k.lamp.stuck=false;
  assert.equal(e.runtime().plugins.kasa.signedIn,true);assert.equal(e.runtime().plugins.kasa.running,true);
 }finally{await e.close();await k.close()}
});

test('Plugin host: newest wanted state wins and devices get at most one command per interval',async()=>{
 const k=await kit();let time=0;const output={armed:false,send(){},status(){return {armed:this.armed}},async arm(){this.armed=true},close(){this.armed=false}};
 const e=new Engine({output,clock:()=>time,plugins:{options:{kasa:options(k)},minInterval:300,backoff:20}});const tick=()=>{time+=0.05;e.tick()};
 try{
  await enabled(e,k);await e.command('plugin.patch',{plugin:'kasa',devices:[{device:A}]});
  await e.command('output.arm',{confirmation:'ENABLE_PHYSICAL_OUTPUT',keepLook:true});tick();
  const sets=()=>k.fan.commands.filter(c=>c.system?.set_relay_state).length;
  await e.command('fixture.set',{ids:['9001'],values:{intensity:1}});tick();await until(()=>sets()===1,1000,'first send');
  for(let i=0;i<6;i++){await e.command('fixture.set',{ids:['9001'],values:{intensity:i%2}});tick()}
  await e.command('fixture.set',{ids:['9001'],values:{intensity:0}});tick();
  await until(()=>!k.fan.on&&!e.runtime().switches['9001'].pending,2000,'settles off');
  assert.ok(sets()<=3,`coalesced to ${sets()} sends`);
 }finally{await e.close();await k.close()}
});

test('Cues drive switches: record, play and stop while armed; patching while armed never switches a device',async()=>{
 const k=await kit();const {e,tick}=rig(k);
 try{
  await enabled(e,k);await e.command('plugin.patch',{plugin:'kasa',devices:[{device:A},{device:D}],group:'fans'});
  await e.command('fixture.set',{ids:['9001','9002'],values:{intensity:1}});tick();
  await e.command('cue.record',{id:'fans-on',name:'Fans on'});
  const cue=e.show.cues.find(c=>c.id==='fans-on');assert.ok(cue.look.some(x=>x.id==='9001'&&x.values.intensity===1));
  await e.command('override.release',{fade:0});tick();assert.equal(k.fan.on,false,'recording while disarmed switched nothing');
  await e.command('output.arm',{confirmation:'ENABLE_PHYSICAL_OUTPUT',keepLook:true});tick();
  await e.command('cue.play',{id:'fans-on'});for(let i=0;i<60&&!(k.fan.on&&k.lamp.on);i++){tick();await wait(20)}
  assert.ok(k.fan.on&&k.lamp.on,'cue switches them on');
  await e.command('cue.stop',{fade:0});for(let i=0;i<60&&(k.fan.on||k.lamp.on);i++){tick();await wait(20)}
  assert.ok(!k.fan.on&&!k.lamp.on,'stopping the cue switches them off');
  // A plug that is on by hand, patched while armed, keeps its state until the show changes it.
  const extra=await new FakeDevice({id:'E'.repeat(40),alias:'Hazer',on:true}).listen();
  try{
   k.targets.push(extra.target);// the plugin scans the same list it was given
   await until(async()=>(await e.command('plugin.devices',{})).devices.some(d=>d.id==='E'.repeat(40)),3000,'hazer found');
   await e.command('plugin.patch',{plugin:'kasa',devices:[{device:'E'.repeat(40)}]});for(let i=0;i<10;i++){tick();await wait(20)}
   assert.equal(extra.on,true,'patching while armed does not switch the device off');
   assert.equal(extra.commands.filter(c=>c.system?.set_relay_state).length,0);
  }finally{await extra.unplug()}
 }finally{await e.close();await k.close()}
});

test('Show rules: a switch needs one device, a device belongs to one fixture, only switches carry devices',()=>{
 const e=new Engine({output:{armed:false,send(){},status(){return {armed:false}},async arm(){},close(){}},plugins:{options:{}}});
 try{
  const base=structuredClone(e.show),sw=(id,dev)=>({id,name:'S'+id,profile:'switch',universe:0,address:0,enabled:true,verified:true,position:[0,0,0],calibration:{home:[.5,.5],panRange:[0,1],tiltRange:[0,1],invertPan:false,invertTilt:false,reviewed:false},device:{plugin:'kasa',id:dev}});
  validateShow({...base,fixtures:[...base.fixtures,sw('9001',A)]});
  assert.throws(()=>validateShow({...base,fixtures:[...base.fixtures,sw('9001',A),sw('9002',A)]}),/device/i);
  assert.throws(()=>validateShow({...base,fixtures:[...base.fixtures,{...sw('9001',A),device:undefined}]}),/device/i);
  const dimmer=base.fixtures.find(f=>f.profile!=='switch');
  assert.throws(()=>validateShow({...base,fixtures:base.fixtures.map(f=>f===dimmer?{...f,device:{plugin:'kasa',id:A}}:f)}),/device/i);
 }finally{e.close()}
});

test('The Kasa account is kept owner-only on this computer and never in the show',async()=>{
 const pw='pw-Zq81-unique';const k=await kit({password:pw});const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sl-plugins-'));const {e}=rig(k,{dataDir:dir});
 try{
  await enabled(e,k);await e.command('plugin.login',{id:'kasa',fields:{email:'op@example.com',password:pw}});
  const file=path.join(dir,'plugin-accounts','kasa.json');assert.ok(fs.existsSync(file));
  if(process.platform!=='win32')assert.equal(fs.statSync(file).mode&0o777,0o600);
  const show=fs.readFileSync(path.join(dir,'show.json'),'utf8');assert.ok(!show.includes(pw));assert.ok(!show.includes('op@example.com'));
  const back=await e.command('plugin.list');assert.ok(!JSON.stringify(back).includes(pw));
  assert.ok(!e.logs.some(l=>JSON.stringify(l).includes(pw)));
 }finally{await e.close();await k.close();fs.rmSync(dir,{recursive:true,force:true})}
});

test('Plugin commands: in the spec, person-only sign-in, refused from other computers, within the assistant tool limit',async()=>{
 for(const c of ['plugin.list','plugin.enable','plugin.login','plugin.logout','plugin.devices','plugin.patch','plugin.switch','plugin.sync'])assert.ok(COMMANDS[c],c);
 for(const c of ['plugin.enable','plugin.login','plugin.logout']){assert.ok(HUMAN_ONLY.has(c));assert.ok(REMOTE_REFUSED.has(c))}
 const tools=assistantTools();assert.ok(tools.length<=128,`${tools.length} assistant tools`);
 const names=tools.map(t=>t.name);for(const c of ['plugin.devices','plugin.patch','plugin.switch'])assert.ok(names.includes(toolName(c)),c);
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{stdio:['pipe','pipe','inherit']});let out='';child.stdout.on('data',d=>out+=d);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');while(!out.includes('\n'))await wait(20);child.kill();
 const mcp=JSON.parse(out.split('\n')[0]).result.tools.map(t=>t.name);
 for(const c of ['list','enable','login','logout','devices','patch','switch','sync'])assert.ok(mcp.includes('lights_plugin_'+c),c);
});
