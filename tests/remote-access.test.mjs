// Other computers (docs/REMOTE-ACCESS.md): one switch lets computers on this Mac's local network reach StageLight (OSC,
// wall video, HTTP for agents), with an optional numeric code. No allowlist, no key.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import net from 'node:net';import dgram from 'node:dgram';import {spawn} from 'node:child_process';
import {RemoteAccess,localAddress,remoteRefusal,REMOTE_REFUSED} from '../engine/remote.mjs';
import {Engine} from '../engine/engine.mjs';import {HUMAN_ONLY,assistantTools} from '../engine/assistant.mjs';import {COMMANDS} from '../engine/spec.mjs';
import {encodeOSC,decodePacket} from '../engine/osc.mjs';
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'lights-remote-'));
const freePort=()=>new Promise(r=>{const s=net.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p))})});
const output=(armed=false)=>({armed,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false}});
const post=(port,body,headers={},host='127.0.0.1')=>fetch(`http://${host}:${port}/api/command`,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)}).then(async r=>({status:r.status,body:await r.json()}));
const bearer=k=>({authorization:'Bearer '+k});
const lanIP=()=>Object.values(os.networkInterfaces()).flat().find(i=>i&&(i.family==='IPv4'||i.family===4)&&!i.internal)?.address??null;

test('same network: private ranges, Tailscale, this Mac\'s own subnets; nothing from the internet',()=>{
 for(const ip of ['10.0.0.60','192.168.1.20','172.20.1.1','169.254.3.4','100.101.2.3','127.0.0.1','::ffff:10.0.0.7','::1'])assert.equal(localAddress(ip),true,ip);
 for(const ip of ['8.8.8.8','172.32.0.1','1.2.3.4','fe80::1','not-an-ip',''])assert.equal(localAddress(ip),false,ip);
 assert.equal(localAddress('81.2.3.40',[{address:'81.2.3.9',netmask:'255.255.255.0'}]),true,'a venue LAN with public addresses');
 assert.equal(localAddress('81.2.4.40',[{address:'81.2.3.9',netmask:'255.255.255.0'}]),false);
});

test('other computers can never arm, unlock, import, open, or change this; live HTTP commands need allowLive while armed',()=>{
 for(const k of ['output.arm','resume.apply','show.import','show.open','show.restore','performance.lock','output.configure','network.configure','remote.configure','assistant.configure'])assert.match(remoteRefusal(k),/only be done at the show computer/,k);
 for(const k of HUMAN_ONLY)if(k!=='schema'&&k!=='agent.hello')assert.ok(REMOTE_REFUSED.has(k),k);
 assert.equal(remoteRefusal('schema'),null);assert.equal(remoteRefusal('agent.hello'),null);assert.equal(remoteRefusal('remote.status'),null);assert.equal(remoteRefusal('status'),null);
 const live=Object.keys(COMMANDS).find(k=>COMMANDS[k].live&&!REMOTE_REFUSED.has(k));
 assert.equal(remoteRefusal(live,{armed:false}),null);assert.match(remoteRefusal(live,{armed:true}),/armed/);assert.equal(remoteRefusal(live,{armed:true,allowLive:true}),null);
 assert.ok(!assistantTools().some(t=>t.key==='remote.configure'),'the built-in assistant is never offered remote.configure');
 assert.ok(COMMANDS['remote.status']&&COMMANDS['remote.configure'].mutates);
});

test('admit: off, not local, no code, code once per address, wrong-code lockout, code change',async()=>{
 const logs=[],r=new RemoteAccess({log:m=>logs.push(m),interfaces:()=>[],portOverride:await freePort()});
 assert.equal(r.admit('10.0.0.60').code,'off');assert.equal(r.admit('127.0.0.1'),null,'this Mac is always let in');
 await r.configure({enabled:true});await r.close();
 assert.equal(r.admit('10.0.0.60'),null,'no code: any computer on this network');assert.equal(r.admit('8.8.8.8').code,'not-local');
 await assert.rejects(r.configure({code:'12ab'}),/4 to 12 digits/);await assert.rejects(r.configure({code:'123'}),/4 to 12 digits/);
 await r.configure({code:'345677'});await r.close();
 assert.equal(r.admit('10.0.0.60').code,'code');assert.match(r.admit('10.0.0.60').error,/needs its code/);
 assert.equal(r.admit('10.0.0.60','345677'),null,'the right code');assert.equal(r.admit('10.0.0.60'),null,'then that address stays in');
 assert.equal(r.admit('10.0.0.61').code,'code','another address still needs it');
 for(let i=0;i<5;i++)assert.equal(r.admit('10.0.0.62','111111').code,'wrong-code');
 assert.equal(r.admit('10.0.0.62','345677').code,'locked-out','five wrong codes lock the address out');assert.ok(logs.some(l=>/5 wrong codes/.test(l)));
 await r.configure({code:'999999'});await r.close();assert.equal(r.admit('10.0.0.60').code,'code','a new code lets everyone out');
 assert.equal(r.status().code,'999999');assert.equal(r.status({showCode:false}).code,undefined);assert.equal(r.status({showCode:false}).hasCode,true);
 await r.configure({code:''});await r.close();assert.equal(r.status().hasCode,false);assert.equal(r.admit('10.0.0.70'),null);
 await assert.rejects(r.configure({enabled:true},{locked:true}),/performance lock/);await r.configure({enabled:false},{locked:true});assert.equal(r.admit('10.0.0.60').code,'off');
});

test('the engine refuses and logs commands from other computers with their address; the code is only shown on this Mac',async()=>{
 const dir=tmp(),e=new Engine({output:output(),dataDir:dir});e.remote=new RemoteAccess({dataDir:dir,log:m=>e.log(m)});
 try{
  await assert.rejects(e.command('output.arm',{confirm:true},{remote:{ip:'10.0.0.5'}}),/show computer/);
  await e.command('cue.play',{id:'first-light'},{remote:{ip:'10.0.0.5'}});
  await e.command('agent.hello',{session:'mcp-abc',client:'Claude'},{remote:{ip:'10.0.0.5'}});
  assert.match(e.connectedAgents?.().map(a=>a.client).join()??'',/Claude · remote 10\.0\.0\.5/);
  assert.ok(e.logs.some(l=>l.message==='Remote 10.0.0.5 · output.arm refused'));assert.ok(e.logs.some(l=>l.message==='Remote 10.0.0.5 · cue.play'));
  const st=await e.command('remote.status');assert.equal(st.clients[0].ip,'10.0.0.5');assert.equal(st.clients[0].refused,1);assert.equal(st.clients[0].commands,2);assert.match(st.clients[0].client,/Claude/);assert.equal(st.lastAccess.command,'cue.play');
  await e.command('remote.configure',{code:'4321'});await e.remote.close();
  assert.equal((await e.command('remote.status')).code,'4321');assert.equal((await e.command('remote.status',{},{remote:{ip:'10.0.0.5'}})).code,undefined,'never to another computer');
  // network.configure bind is the same switch.
  await e.command('network.configure',{bind:'lan'});assert.equal(e.remote.enabled,true);assert.equal((await e.command('network.status')).listener.bind,'lan');assert.equal((await e.command('network.status')).listener.code,true);
  await e.command('network.configure',{bind:'loopback'});assert.equal(e.remote.enabled,false);
  e.output.armed=true;
  await assert.rejects(e.command('cue.stop',{},{remote:{ip:'10.0.0.5'}}),/armed/);
  await e.remote.configure({allowLive:true});await e.command('cue.stop',{},{remote:{ip:'10.0.0.5'}});
  e.output.armed=false;
 }finally{await e.remote.close();await e.close();fs.rmSync(dir,{recursive:true,force:true})}
});

test('the HTTP listener: off by default, code by Bearer or x-stagelight-code, browsers refused, settings kept, old files carried over',async()=>{
 const dir=tmp(),port=await freePort(),routed=[];
 const route=(req,res,ctx)=>{routed.push(ctx.ip);res.writeHead(200,{'content-type':'application/json'});res.end('{"ok":true}')};
 const r=new RemoteAccess({dataDir:dir,portOverride:port,route,trustLoopback:false});
 try{
  await r.apply();assert.equal(r.listening,false,'off by default');assert.equal(r.status().enabled,false);
  await r.configure({enabled:true});assert.equal(r.listening,true);
  assert.equal((await post(port,{command:'status'})).status,200,'no code: straight in');
  assert.equal((await post(port,{command:'status'},{origin:'http://evil.example'})).status,403,'browsers are refused');
  await r.configure({code:'345677'});
  const no=await post(port,{command:'status'});assert.equal(no.status,401);assert.equal(no.body.code,'code');
  assert.equal((await post(port,{command:'status'},bearer('000000'))).status,401);
  assert.equal((await post(port,{command:'status'},{'x-stagelight-code':'345677'})).status,200);
  r.admitted.clear();assert.equal((await post(port,{command:'status'},bearer('345677'))).status,200);
  const saved=JSON.parse(fs.readFileSync(path.join(dir,'remote-access.json'),'utf8'));assert.deepEqual({v:saved.version,on:saved.enabled,code:saved.code},{v:2,on:true,code:'345677'});
  assert.equal(fs.statSync(path.join(dir,'remote-access.json')).mode&0o777,0o600);
  await r.close();const r2=new RemoteAccess({dataDir:dir,portOverride:port,route,trustLoopback:false});await r2.apply();
  try{assert.equal(r2.listening,true,'a restart keeps it on');assert.equal((await post(port,{},bearer('345677'))).status,200)}finally{await r2.close()}
  // A file from before 2026-11-29 (allowlist and key hash) keeps on as on, and drops the rest.
  fs.writeFileSync(path.join(dir,'remote-access.json'),JSON.stringify({enabled:true,port:1462,bind:'0.0.0.0',allow:['10.0.0.9'],keyHash:'ab'.repeat(32),keyHint:'wxyz'}));
  const old=new RemoteAccess({dataDir:dir});assert.equal(old.enabled,true);assert.equal(old.status().hasCode,false);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir,'remote-access.json'),'utf8'))).sort(),['allowLive','code','enabled','port','version']);
  // The show's old OSC "Show network" turns it on once, for a Mac that never had the file.
  fs.rmSync(path.join(dir,'remote-access.json'));assert.equal(new RemoteAccess({dataDir:dir,legacyLan:true}).enabled,true);
  assert.equal(new RemoteAccess({dataDir:tmp()}).enabled,false);
 }finally{await r.close();fs.rmSync(dir,{recursive:true,force:true})}
});

// The whole path: server.mjs, its listeners, and mcp/server.mjs pointed at it.
async function start(dir){
 const port=await freePort(),osc=await freePort(),remote=await freePort(),env={...process.env,LIGHTS_PORT:String(port),LIGHTS_OSC_PORT:String(osc),LIGHTS_REMOTE_PORT:String(remote),LIGHTS_WALL_PORT:'off',LIGHTS_DATA_DIR:dir,LIGHTS_SHOWS_DIR:path.join(dir,'shows')};
 const child=spawn(process.execPath,[path.resolve('server.mjs')],{env,stdio:['ignore','pipe','pipe']});const exit=new Promise(r=>child.once('exit',r));
 await new Promise((r,j)=>{child.stdout.on('data',d=>{if(String(d).includes('LIGHTS_READY'))r()});exit.then(()=>j(Error('server exited')))});
 const base=`http://127.0.0.1:${port}`;
 return {port,osc,remote,base,async stop(){if(child.exitCode===null){child.kill();await exit}},async command(command,args={}){const {token}=await fetch(base+'/api/session').then(r=>r.json());return post(port,{command,args},{'x-lights-token':token})}};
}
function mcp(env){
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{env:{...process.env,LIGHTS_KEY:'',LIGHTS_CODE:'',...env},stdio:['pipe','pipe','pipe']});let out='',err='';child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);let id=0;
 return {child,err:()=>err,exit:new Promise(r=>child.once('exit',r)),async call(method,params){const n=++id;child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method,params})+'\n');
  for(let i=0;i<500;i++){const line=out.split('\n').find(l=>l&&JSON.parse(l).id===n);if(line)return JSON.parse(line);await new Promise(r=>setTimeout(r,20))}throw Error('no MCP reply')}};
}
// OSC from this Mac's network address (not loopback), so the code rule applies.
async function oscFrom(host,port,address,args){const s=dgram.createSocket('udp4');await new Promise(r=>s.bind(0,host,r));const got=[];s.on('message',m=>got.push(...decodePacket(m)));
 s.send(encodeOSC(address,args),port,host);await new Promise(r=>setTimeout(r,250));s.close();return got}

test('server + MCP + OSC: one switch, an IP and an optional code; HUMAN_ONLY stays local',async()=>{
 const dir=tmp(),s=await start(dir),ip=lanIP();let m;
 try{
  const st=(await s.command('remote.status')).body;assert.equal(st.enabled,false);assert.equal(st.listening,false);
  assert.equal(await fetch(`http://127.0.0.1:${s.remote}/api/session`).then(()=>'open',()=>'closed'),'closed','nothing listens while off');
  const on=(await s.command('remote.configure',{enabled:true})).body;assert.equal(on.ok,true,JSON.stringify(on));assert.equal(on.listening,true);assert.equal(on.oscPort,s.osc);
  if(ip)assert.ok(on.addresses.some(a=>a.address===ip&&a.osc===`${ip}:${s.osc}`),JSON.stringify(on.addresses));
  const ses=await fetch(`http://127.0.0.1:${s.remote}/api/session`).then(r=>r.json());assert.equal(ses.remote,true);assert.equal(ses.token,undefined,'no desk token over the network');
  assert.equal((await fetch(`http://127.0.0.1:${s.remote}/index.html`)).status,404,'no desk on this port');
  const r=await post(s.remote,{command:'cue.play',args:{id:'first-light'}});assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.runtime.brief,true,'brief runtime over the network');assert.equal(r.body.runtime.frames,undefined);
  const arm=await post(s.remote,{command:'output.arm',args:{confirm:true}});assert.equal(arm.status,400);assert.match(arm.body.error,/show computer/);
  assert.match((await post(s.remote,{command:'remote.configure',args:{enabled:false}})).body.error,/show computer/);
  // MCP: just the address, no key.
  m=mcp({LIGHTS_URL:`http://127.0.0.1:${s.remote}`,LIGHTS_CODE:''});
  await m.call('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'Remote test',version:'1'}});
  const ov=await m.call('tools/call',{name:'lights_overview',arguments:{}});assert.equal(ov.result.isError,undefined,ov.result.content?.[0]?.text);
  const refused=await m.call('tools/call',{name:'lights_output_arm',arguments:{confirm:true}});assert.equal(refused.result.isError,true);assert.match(refused.result.content[0].text,/show computer/);
  m.child.kill();
  // OSC from this Mac's own network address: heard with no code; with a code, refused until a ping carries it.
  if(ip){
   const hello=await oscFrom(ip,s.osc,'/stagelight/ping',[]);assert.equal(hello[0]?.address,'/stagelight/hello','no code: heard from the network');
   await s.command('remote.configure',{code:'345677'});
   const need=await oscFrom(ip,s.osc,'/stagelight/go',[]);assert.equal(need[0]?.address,'/stagelight/error');assert.match(need[0].args[1],/needs its code/);
   const wrong=await oscFrom(ip,s.osc,'/stagelight/ping',['000000']);assert.match(wrong[0].args[1],/Wrong code/);
   const right=await oscFrom(ip,s.osc,'/stagelight/ping',['345677']);assert.equal(right[0]?.address,'/stagelight/hello');
   const after=await oscFrom(ip,s.osc,'/stagelight/ping',[]);assert.equal(after[0]?.address,'/stagelight/hello','that address stays in');
   // HTTP from the same address is in too (it sent the code once); a new code locks it out again.
   assert.equal((await post(s.remote,{command:'status'},{},ip)).status,200);
   await s.command('remote.configure',{code:'111222'});assert.equal((await post(s.remote,{command:'status'},{},ip)).status,401);
   const mc=mcp({LIGHTS_URL:`http://${ip}:${s.remote}`,LIGHTS_CODE:'111222'});const ok=await mc.call('tools/call',{name:'lights_overview',arguments:{}});assert.equal(ok.result.isError,undefined,ok.result.content?.[0]?.text);mc.child.kill();
   const seen=(await s.command('remote.status')).body.clients.find(c=>c.ip===ip);assert.ok(seen.via.includes('osc')&&seen.via.includes('http'),JSON.stringify(seen));
  }
  await s.command('remote.configure',{enabled:false});assert.equal(await fetch(`http://127.0.0.1:${s.remote}/api/session`).then(()=>'open',()=>'closed'),'closed');
  await s.stop();
  const audit=fs.readFileSync(path.join(dir,'audit.jsonl'),'utf8');assert.match(audit,/Remote 127\.0\.0\.1 · cue\.play/);assert.match(audit,/Remote 127\.0\.0\.1 · output\.arm refused/);assert.match(audit,/Other computers · on/);
  assert.equal(audit.includes('345677'),false,'the code is never logged');
 }finally{m?.child.kill();await s.stop();fs.rmSync(dir,{recursive:true,force:true})}
});
