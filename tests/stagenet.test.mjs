// StageNet (engine/stagenet.mjs, docs/STAGENET.md): StageLight announces itself to StageMics and LiveStage on UDP 1449 and
// lists what it hears. Fake sockets on a stand-in network; one real-socket loopback test on a spare port that sends no
// broadcast at all. Nothing here arms output or sends Art-Net.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';import {StageNet,STAGENET_COMMANDS} from '../engine/stagenet.mjs';
import {encodeStageNet,decodeStageNet,STAGENET_MAX_BYTES} from '../shared/stagenet.ts';
import {COMMANDS} from '../engine/spec.mjs';import {assistantTools} from '../engine/assistant.mjs';

// A stand-in show network: each socket has an ip and a port (0 = ephemeral, given one); a datagram to x.x.x.255 or
// 255.255.255.255 reaches every socket bound to that port, anything else only the socket at that ip and port.
function lan(){const sockets=[];let next=50000;const sent=[];
 const deliver=(from,fromPort,buf,port,host)=>{sent.push({from,host,port,m:decodeStageNet(buf.toString())});for(const s of sockets)if(!s.closed&&s.port===port&&(host===s.ip||host.endsWith('.255')))setImmediate(()=>s.h.message?.(buf,{address:from,port:fromPort}))};
 const factory=ip=>kind=>{const h={},s={ip,kind,h,closed:false,port:null,on(ev,f){h[ev]=f},once(ev,f){h[ev]=f},removeListener(ev){delete h[ev]},bind(port,cb){s.port=port||next++;sockets.push(s);setImmediate(cb)},address(){return {port:s.port}},setBroadcast(){},send(buf,port,host,cb){deliver(ip,s.port,buf,port,host);setImmediate(()=>cb?.(null))},close(){s.closed=true}};return s};
 // Another app on the network, speaking StageNet by hand.
 const app=(ip,here)=>{const listen=factory(ip)('listen'),ctl=factory(ip)('ctl'),got=[];listen.bind(1449,()=>{});ctl.bind(0,()=>{});
  const on=s=>s.on('message',(buf,r)=>{const m=decodeStageNet(buf.toString());got.push({m,r});if(m?.t==='who')ctl.send(Buffer.from(encodeStageNet({...here,ctl:ctl.port})),r.port,r.address);if(m?.t==='ping')ctl.send(Buffer.from(encodeStageNet({t:'pong',id:here.id,n:m.n,app:here.app,version:here.version})),r.port,r.address)});
  on(listen);on(ctl);const say=(m,host='10.0.0.255',port=1449)=>ctl.send(Buffer.from(encodeStageNet(m)),port,host);
  // Like a real app starting: its first here goes out by broadcast (and is heard by anyone already listening).
  setImmediate(()=>say({...here,ctl:ctl.port},ip.replace(/\.\d+$/,'.255')));return {got,ctl,say}};
 return {factory,app,sent,sockets}}
const card=ip=>[{name:'en0',address:ip,netmask:'255.255.255.0',internal:false},{name:'lo0',address:'127.0.0.1',netmask:'255.0.0.0',internal:true}];
const settle=(ms=30)=>new Promise(r=>setTimeout(r,ms));
const fakeOutput=ip=>({armed:false,status(){return {armed:this.armed,failing:false,packets:0,interfaces:card(ip)}},async arm(){this.armed=true},close(){this.armed=false},send(){}});
const mics=(over={})=>({t:'here',id:'mics-1',app:'stagemics',name:'Sound Mac',version:'0.2.4',host:'sound-mac',addrs:['10.0.0.70'],ctl:0,ports:{http:1450,osc:1451},protocols:{stagenet:1,sound:3},show:'Easter',showMachine:true,busy:null,status:'Desk connected · 192.168.1.70',links:[{to:'dlive',target:'192.168.1.70:51325',ok:true}],...over});

async function rig({ip='10.0.0.50',...opts}={}){const net=lan(),e=new Engine({output:fakeOutput(ip)});
 e.stagenet=new StageNet({socketFactory:net.factory(ip),listInterfaces:()=>card(ip),name:'Light Mac',version:'9.9.9',state:()=>e.stageNetState(),beatMs:40,staleMs:150,limitedBroadcast:false,...opts});
 await e.stagenet.start();return {net,e}}

test('announces itself on start: who and here to every network\'s broadcast address, with what StageMics and LiveStage show',async()=>{
 const {net,e}=await rig();try{await settle();
  const out=net.sent.filter(x=>x.from==='10.0.0.50');
  assert.ok(out.some(x=>x.m.t==='who'&&x.host==='10.0.0.255'&&x.port===1449),'who on start');
  const h=out.find(x=>x.m.t==='here').m;assert.equal(net.sent.some(x=>x.host==='127.255.255.255'),false,'not on the loopback card');
  assert.equal(h.app,'stagelight');assert.equal(h.name,'Light Mac');assert.equal(h.version,'9.9.9');assert.deepEqual(h.addrs,['10.0.0.50']);assert.ok(h.ctl>0);
  assert.equal(h.ports.osc,1461);assert.equal(h.ports.http,undefined,'no http port while Other computers is off');assert.equal(h.protocols.stagenet,1);
  assert.equal(h.showMachine,false);assert.equal(h.busy,null);assert.equal(h.status,'Not armed');
  assert.deepEqual(h.links[0],{to:'artnet',target:`${e.show.settings.target}:6454`,ok:null});
  assert.ok(Buffer.byteLength(encodeStageNet(h))<=STAGENET_MAX_BYTES);
  // Other computers on: its HTTP port is announced. Armed: show machine, busy, status line, sent at once (not on the next beat).
  e.remote={enabled:true,listening:true,port:1462};e.output.armed=true;const before=net.sent.length;e.stagenet.sync();
  const now=net.sent.slice(before).find(x=>x.m.t==='here').m;assert.equal(now.ports.http,1462);assert.equal(now.showMachine,true);assert.equal(now.busy,'Output armed');assert.match(now.status,/^Output armed · /);
  const n=net.sent.length;e.stagenet.sync();assert.equal(net.sent.length,n,'nothing new: nothing sent');
  // Manual takeover: announced at once, so LiveStage and StageMics show it.
  const t0=net.sent.length;e.takeover.set(true,'the desk');e.stagenet.sync();const tk=net.sent.slice(t0).find(x=>x.m.t==='here')?.m;
  assert.equal(tk?.takeover,true);assert.match(tk.status,/^MANUAL TAKEOVER · /);
  e.takeover.set(false,'the desk');e.stagenet.sync();assert.equal(net.sent.at(-1).m.takeover,undefined);
  // It keeps the same id across restarts of the same install (data dir), and never puts it in the show.
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stagenet-'));const a=new StageNet({dataDir:dir,socketFactory:net.factory('10.0.0.9')}),b=new StageNet({dataDir:dir,socketFactory:net.factory('10.0.0.9')});
  assert.equal(a.id,b.id);assert.equal(JSON.stringify(e.show).includes(e.stagenet.id),false);fs.rmSync(dir,{recursive:true,force:true});
 }finally{e.stagenet.close();e.output.armed=false}
});

test('lists apps it hears, answers who with here to the asker and ping with pong; ignores outline?; forgets on bye and expiry',async()=>{
 const {net,e}=await rig();try{
  const m=net.app('10.0.0.70',mics());await settle(60);
  let peers=(await e.command('network.peers')).peers;assert.equal(peers.length,1,'its first here was heard');
  const p=peers[0];assert.equal(p.app,'stagemics');assert.equal(p.label,'StageMics');assert.equal(p.ip,'10.0.0.70');assert.equal(p.name,'Sound Mac');assert.equal(p.show,'Easter');assert.equal(p.showMachine,true);assert.equal(p.online,true);assert.equal(p.links[0].to,'dlive');
  // who → here, to the address and port the who came from (the asker's own socket).
  m.got.length=0;m.say({t:'who',id:'mics-1',app:'stagemics'});await settle();
  const ans=m.got.find(x=>x.m?.t==='here'&&x.m.app==='stagelight');assert.ok(ans,'answered');assert.equal(ans.r.address,'10.0.0.50');
  // ping → pong at once.
  m.got.length=0;m.say({t:'ping',id:'mics-1',n:42},'10.0.0.50',e.stagenet.ctlPort());await settle();
  const pong=m.got.find(x=>x.m?.t==='pong');assert.deepEqual({n:pong.m.n,app:pong.m.app,version:pong.m.version},{n:42,app:'stagelight',version:'9.9.9'});
  // outline? is LiveStage's to answer.
  m.got.length=0;m.say({t:'outline?',id:'mics-1',req:1},'10.0.0.50',e.stagenet.ctlPort());await settle();assert.equal(m.got.filter(x=>x.r.address==='10.0.0.50'&&x.m?.t!=='here').length,0,'no answer (the beat\'s here aside)');
  // bye forgets at once; a silent app goes after staleMs.
  m.say({t:'bye',id:'mics-1'});await settle();assert.equal((await e.command('network.peers')).peers.length,0);
  m.say(mics({id:'ls-1',app:'livestage',name:'Video Mac',ctl:m.ctl.port}));await settle();assert.equal((await e.command('network.peers')).peers[0].app,'livestage');
  m.ctl.close();await settle(220);assert.equal((await e.command('network.peers')).peers.length,0,'expired');
 }finally{e.stagenet.close()}
});

test('network.test pings over StageNet and, for StageMics, reads GET /api/ping; network.add asks an address on another subnet',async()=>{
 const calls=[];const fetch=async(url,o)=>{calls.push({url,method:o.method});return {ok:true,status:200,json:async()=>({ok:true,app:'StageMics'})}};
 const {net,e}=await rig({fetch});try{
  net.app('10.0.0.70',mics());await settle(60);
  const r=await e.command('network.test',{peer:'mics-1'});
  assert.equal(r.ok,true);assert.deepEqual(r.steps.map(s=>s.id),['stagenet','http']);assert.ok(r.steps[0].ms>=0);
  assert.deepEqual(calls,[{url:'http://10.0.0.70:1450/api/ping',method:'GET'}],'read-only GET on its HTTP port');
  assert.equal((await e.command('network.test',{peer:'10.0.0.70'})).peer.id,'mics-1','by ip too');
  // A computer that does not answer: a clear failure, quickly, and no HTTP step without a known StageMics.
  const t0=Date.now();e.stagenet.ping=(ip,port)=>Promise.resolve(null);const bad=await e.command('network.test',{peer:'10.0.0.99'});
  assert.equal(bad.ok,false);assert.match(bad.steps[0].label,/No StageNet answer/);assert.equal(bad.steps.length,1);assert.ok(Date.now()-t0<1000);
  await assert.rejects(e.command('network.test',{peer:'nobody'}),/No app nobody/);
  // Another subnet: broadcasts do not get there, a unicast who does, and it is kept (on this computer, not in the show).
  delete e.stagenet.ping;net.app('192.168.5.20',mics({id:'ls-9',app:'livestage',name:'Wall Mac'}));
  const add=await e.command('network.add',{address:'192.168.5.20'});
  assert.equal(add.asked,true);assert.equal(add.found[0].name,'Wall Mac');assert.equal(add.found[0].manual,true);assert.deepEqual(add.manual,['192.168.5.20']);
  await settle(200);assert.ok((await e.command('network.peers')).peers.some(p=>p.id==='ls-9'),'asked again every beat, so it stays');
  assert.deepEqual((await e.command('network.add',{address:'192.168.5.20',remove:true})).manual,[]);
  await assert.rejects(e.command('network.add',{address:'my-mac'}),/address/);
 }finally{e.stagenet.close()}
});

test('without StageNet (a test engine, or LIGHTS_STAGENET_PORT=off) network.peers says so; commands are declared read-only and offered over MCP',async()=>{
 const e=new Engine({output:fakeOutput('10.0.0.50')});
 const r=await e.command('network.peers');assert.equal(r.listening,false);assert.match(r.error,/not running/);
 await assert.rejects(e.command('network.test',{peer:'10.0.0.1'}),/not running/);
 assert.equal(COMMANDS['network.peers'].mutates,false);assert.equal(COMMANDS['network.test'].mutates,false);assert.equal(COMMANDS['network.add'].live,false);
 for(const k of STAGENET_COMMANDS)assert.ok(COMMANDS[k],k);
 assert.ok(assistantTools().length<=128);
 // MCP exposure: lights_network_peers / _test / _add with readOnlyHint for the two reads.
 const p=spawn(process.execPath,['mcp/server.mjs'],{env:{...process.env,LIGHTS_URL:'http://127.0.0.1:9'},stdio:['pipe','pipe','ignore']});
 let buf='';p.stdout.on('data',d=>buf+=d.toString());const done=()=>buf.split('\n').slice(0,-1),lines={some:f=>done().some(f),find:f=>done().find(f)};
 p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})+'\n');
 for(let i=0;i<100&&!lines.some(l=>l.includes('"id":1'));i++)await settle(20);p.kill();
 const tools=JSON.parse(lines.find(l=>l.includes('"id":1'))).result.tools,by=Object.fromEntries(tools.map(t=>[t.name,t]));
 assert.equal(by.lights_network_peers.annotations.readOnlyHint,true);assert.equal(by.lights_network_test.annotations.readOnlyHint,true);assert.equal(by.lights_network_add.annotations.destructiveHint,false);
});

test('real sockets on loopback: two StageLights on a spare port find each other by address and ping; no broadcast is sent',async()=>{
 const port=41449+Math.floor(Math.random()*500),none=()=>[];
 const a=new StageNet({port,listInterfaces:none,limitedBroadcast:false,name:'A',beatMs:100});
 const b=new StageNet({port:port+1,listInterfaces:none,limitedBroadcast:false,name:'B',beatMs:100});
 try{await a.start();await b.start();assert.equal(a.listening,true,a.error);assert.equal(b.listening,true,b.error);
  // b asks a's shared port directly (as for another subnet).
  b.port=port;const r=await b.add('127.0.0.1',{waitMs:1500});assert.equal(r.found[0]?.name,'A');
  const t=await b.test(a.id);assert.equal(t.ok,true);assert.ok(t.steps[0].ms<500);
 }finally{a.close();b.close()}
});
