// Remote access (docs/REMOTE-ACCESS.md): an opt-in listener for MCP clients on other computers, gated by an IPv4 allowlist
// and a key that is shown once and stored only as a hash.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import net from 'node:net';import {spawn} from 'node:child_process';
import {RemoteAccess,parseAllow,allowed,remoteRefusal,REMOTE_REFUSED} from '../engine/remote.mjs';
import {Engine} from '../engine/engine.mjs';import {HUMAN_ONLY,assistantTools} from '../engine/assistant.mjs';import {COMMANDS} from '../engine/spec.mjs';
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'lights-remote-'));
const freePort=()=>new Promise(r=>{const s=net.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p))})});
const output=(armed=false)=>({armed,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false}});
const post=(port,body,headers={})=>fetch(`http://127.0.0.1:${port}/api/command`,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)}).then(async r=>({status:r.status,body:await r.json()}));
const bearer=k=>({authorization:'Bearer '+k});

test('allowlist entries: addresses, subnets and *; anything else is refused',()=>{
 assert.deepEqual(parseAllow('10.0.0.7'),{entry:'10.0.0.7',base:0x0a000007,mask:0xffffffff});
 assert.equal(parseAllow('10.0.0.99/24').entry,'10.0.0.99/24');
 for(const bad of ['','10.0.0','10.0.0.256','10.0.0.1/33','10.0.0.1/','host.local','fe80::1','10.0.0.1/24/1'])assert.throws(()=>parseAllow(bad),/not an IPv4/,bad);
 assert.equal(allowed(['10.0.0.0/24'],'10.0.0.200'),true);assert.equal(allowed(['10.0.0.0/24'],'10.0.1.1'),false);
 assert.equal(allowed(['100.64.0.0/10'],'100.101.2.3'),true,'Tailscale range');assert.equal(allowed(['192.168.1.20'],'::ffff:192.168.1.20'),true,'IPv4-mapped');
 assert.equal(allowed(['*'],'8.8.8.8'),true);assert.equal(allowed([],'127.0.0.1'),false,'loopback is not special');assert.equal(allowed(['0.0.0.0/0'],'not-an-ip'),false);
});

test('remote callers can never arm, unlock, import, open, or set up remote access; live commands need allowLive while armed',()=>{
 for(const k of ['output.arm','resume.apply','show.import','show.open','show.restore','performance.lock','output.configure','network.configure','remote.configure','assistant.configure'])assert.match(remoteRefusal(k),/only be done at the show computer/,k);
 for(const k of HUMAN_ONLY)if(k!=='schema'&&k!=='agent.hello')assert.ok(REMOTE_REFUSED.has(k),k);
 assert.equal(remoteRefusal('schema'),null);assert.equal(remoteRefusal('agent.hello'),null);assert.equal(remoteRefusal('remote.status'),null);assert.equal(remoteRefusal('status'),null);
 const live=Object.keys(COMMANDS).find(k=>COMMANDS[k].live&&!REMOTE_REFUSED.has(k));
 assert.equal(remoteRefusal(live,{armed:false}),null);assert.match(remoteRefusal(live,{armed:true}),/armed/);assert.equal(remoteRefusal(live,{armed:true,allowLive:true}),null);
 assert.ok(!assistantTools().some(t=>t.key==='remote.configure'),'the built-in assistant is never offered remote.configure');
 assert.ok(COMMANDS['remote.status']&&COMMANDS['remote.configure'].mutates);
});

test('the engine refuses and logs remote commands with their address',async()=>{
 const dir=tmp(),e=new Engine({output:output(),dataDir:dir});e.remote=new RemoteAccess({dataDir:dir,log:m=>e.log(m)});
 try{
  await assert.rejects(e.command('output.arm',{confirm:true},{remote:{ip:'10.0.0.5'}}),/show computer/);
  await e.command('cue.play',{id:'first-light'},{remote:{ip:'10.0.0.5'}});
  await e.command('agent.hello',{session:'mcp-abc',client:'Claude'},{remote:{ip:'10.0.0.5'}});
  assert.match(e.connectedAgents?.().map(a=>a.client).join()??'',/Claude · remote 10\.0\.0\.5/);
  assert.ok(e.logs.some(l=>l.message==='Remote 10.0.0.5 · output.arm refused'));assert.ok(e.logs.some(l=>l.message==='Remote 10.0.0.5 · cue.play'));
  const st=await e.command('remote.status');assert.equal(st.clients[0].ip,'10.0.0.5');assert.equal(st.clients[0].refused,1);assert.equal(st.clients[0].commands,2);assert.match(st.clients[0].client,/Claude/);assert.equal(st.lastAccess.command,'cue.play');
  e.output.armed=true;
  await assert.rejects(e.command('cue.stop',{},{remote:{ip:'10.0.0.5'}}),/armed/);
  await e.remote.configure({allowLive:true});await e.command('cue.stop',{},{remote:{ip:'10.0.0.5'}});
  e.output.armed=false;
 }finally{await e.remote.close();await e.close();fs.rmSync(dir,{recursive:true,force:true})}
});

test('the listener: off by default; allowlist, key, wrong-key lockout, regenerate, and the key never on disk',async()=>{
 const dir=tmp(),port=await freePort(),logs=[],routed=[];
 const r=new RemoteAccess({dataDir:dir,portOverride:port,log:m=>logs.push(m),route:(req,res,ctx)=>{routed.push(ctx.ip);res.writeHead(200,{'content-type':'application/json'});res.end('{"ok":true}')}});
 try{
  await r.apply();assert.equal(r.listening,false,'off by default');assert.equal(r.status().enabled,false);
  await assert.rejects(r.configure({enabled:true}),/allow/,'turning on needs an allowlist');
  await assert.rejects(r.configure({enabled:true,allow:['127.0.0.1']},{locked:true}),/performance lock/);
  const {key}=await r.configure({enabled:true,allow:['10.9.9.9']});assert.match(key,/^slr_[A-Za-z0-9_-]{43}$/);assert.equal(r.listening,true);
  const st=r.status();assert.equal(st.keyHint,'…'+key.slice(-4));assert.equal(JSON.stringify(st).includes(key),false,'status never carries the key');
  const saved=fs.readFileSync(path.join(dir,'remote-access.json'),'utf8');assert.equal(saved.includes(key),false,'only a hash on disk');assert.equal(fs.statSync(path.join(dir,'remote-access.json')).mode&0o777,0o600);
  assert.equal(logs.some(l=>l.includes(key)),false,'the log never carries the key');
  assert.equal((await post(port,{command:'status'},bearer(key))).status,403,'loopback is not on the allowlist');
  await r.configure({allow:['127.0.0.0/8']});
  assert.equal((await post(port,{command:'status'})).status,401,'no key');
  assert.equal((await post(port,{command:'status'},{...bearer(key),origin:'http://evil.example'})).status,403,'browsers are refused');
  const ok=await post(port,{command:'status'},bearer(key));assert.equal(ok.status,200);assert.deepEqual(routed,['127.0.0.1']);
  for(let i=0;i<5;i++)assert.equal((await post(port,{},bearer('slr_wrong'))).status,401);
  assert.equal((await post(port,{},bearer(key))).status,429,'five wrong keys lock the address out for a minute');
  assert.ok(logs.some(l=>/5 wrong keys/.test(l)));r.failures.clear();
  const again=await r.configure({regenerate:true});assert.notEqual(again.key,key);
  assert.equal((await post(port,{},bearer(key))).status,401,'the old key stops at once');assert.equal((await post(port,{},bearer(again.key))).status,200);
  // A restart keeps the settings and the key's hash.
  await r.close();const r2=new RemoteAccess({dataDir:dir,portOverride:port,route:(req,res)=>{res.writeHead(200);res.end('{}')}});await r2.apply();
  try{assert.equal(r2.listening,true);assert.equal((await post(port,{},bearer(again.key))).status,200);const off=await r2.configure({enabled:false},{locked:true});assert.equal(off.key,undefined);assert.equal(r2.listening,false,'turning it off works even when locked')}finally{await r2.close()}
 }finally{await r.close();fs.rmSync(dir,{recursive:true,force:true})}
});

// The whole path: server.mjs, its remote listener, and mcp/server.mjs pointed at it with LIGHTS_KEY.
async function start(dir){
 const port=await freePort(),osc=await freePort(),remote=await freePort(),env={...process.env,LIGHTS_PORT:String(port),LIGHTS_OSC_PORT:String(osc),LIGHTS_REMOTE_PORT:String(remote),LIGHTS_WALL_PORT:'off',LIGHTS_DATA_DIR:dir,LIGHTS_SHOWS_DIR:path.join(dir,'shows')};
 const child=spawn(process.execPath,[path.resolve('server.mjs')],{env,stdio:['ignore','pipe','pipe']});const exit=new Promise(r=>child.once('exit',r));
 await new Promise((r,j)=>{child.stdout.on('data',d=>{if(String(d).includes('LIGHTS_READY'))r()});exit.then(()=>j(Error('server exited')))});
 const base=`http://127.0.0.1:${port}`;
 return {port,remote,base,async stop(){if(child.exitCode===null){child.kill();await exit}},async command(command,args={}){const {token}=await fetch(base+'/api/session').then(r=>r.json());return post(port,{command,args},{'x-lights-token':token})}};
}
function mcp(env){
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{env:{...process.env,...env},stdio:['pipe','pipe','pipe']});let out='',err='';child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);let id=0;
 return {child,err:()=>err,exit:new Promise(r=>child.once('exit',r)),async call(method,params){const n=++id;child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method,params})+'\n');
  for(let i=0;i<500;i++){const line=out.split('\n').find(l=>l&&JSON.parse(l).id===n);if(line)return JSON.parse(line);await new Promise(r=>setTimeout(r,20))}throw Error('no MCP reply')}};
}

test('server + MCP: a remote MCP client drives the engine with LIGHTS_KEY; the key never leaks; HUMAN_ONLY stays local',async()=>{
 const dir=tmp(),s=await start(dir);let m;
 try{
  const st=(await s.command('remote.status')).body;assert.equal(st.enabled,false);assert.equal(st.listening,false);
  assert.equal(await fetch(`http://127.0.0.1:${s.remote}/api/session`).then(()=>'open',()=>'closed'),'closed','nothing listens while off');
  const on=(await s.command('remote.configure',{enabled:true,allow:['127.0.0.1']})).body;assert.equal(on.ok,true,JSON.stringify(on));assert.equal(on.listening,true);const key=on.key;assert.ok(key);assert.match(on.keyNote,/only once/);
  assert.equal(JSON.stringify((await s.command('remote.status')).body).includes(key),false);
  const ses=await fetch(`http://127.0.0.1:${s.remote}/api/session`,{headers:bearer(key)}).then(r=>r.json());assert.equal(ses.remote,true);assert.equal(ses.token,undefined,'no desk token over the network');
  assert.equal((await fetch(`http://127.0.0.1:${s.remote}/api/session`)).status,401);
  assert.equal((await fetch(`http://127.0.0.1:${s.remote}/index.html`,{headers:bearer(key)})).status,404,'no desk on the remote port');
  const r=await post(s.remote,{command:'cue.play',args:{id:'first-light'}},bearer(key));assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.runtime.brief,true,'brief runtime over the network');assert.equal(r.body.runtime.frames,undefined);
  const arm=await post(s.remote,{command:'output.arm',args:{confirm:true}},bearer(key));assert.equal(arm.status,400);assert.match(arm.body.error,/show computer/);
  assert.match((await post(s.remote,{command:'remote.configure',args:{enabled:false}},bearer(key))).body.error,/show computer/);
  // MCP: a non-local URL without a key is refused at start; with the key, the tools work over the remote port.
  const nokey=mcp({LIGHTS_URL:'http://10.255.255.1:1462',LIGHTS_KEY:''});assert.notEqual(await nokey.exit,0);assert.match(nokey.err(),/LIGHTS_KEY/);
  m=mcp({LIGHTS_URL:`http://127.0.0.1:${s.remote}`,LIGHTS_KEY:key});
  await m.call('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'Remote test',version:'1'}});
  const tools=(await m.call('tools/list')).result.tools.map(t=>t.name);for(const t of ['lights_remote_status','lights_remote_configure','lights_overview'])assert.ok(tools.includes(t),t);
  const ov=await m.call('tools/call',{name:'lights_overview',arguments:{}});assert.equal(ov.result.isError,undefined,ov.result.content?.[0]?.text);
  const stopped=await m.call('tools/call',{name:'lights_cue_stop',arguments:{}});assert.equal(stopped.result.isError,undefined,stopped.result.content?.[0]?.text);assert.equal(JSON.parse(stopped.result.content[0].text).runtime.brief,true);
  const refused=await m.call('tools/call',{name:'lights_output_arm',arguments:{confirm:true}});assert.equal(refused.result.isError,true);assert.match(refused.result.content[0].text,/show computer/);
  const rs=JSON.parse((await m.call('tools/call',{name:'lights_remote_status',arguments:{}})).result.content[0].text);assert.equal(rs.clients[0].ip,'127.0.0.1');assert.equal(rs.clients[0].connected,true);assert.match(rs.clients[0].client,/Remote test · remote 127\.0\.0\.1/);
  m.child.kill();
  const wrong=mcp({LIGHTS_URL:`http://127.0.0.1:${s.remote}`,LIGHTS_KEY:'slr_wrong'});const w=await wrong.call('tools/call',{name:'lights_overview',arguments:{}});assert.equal(w.result.isError,true);assert.match(w.result.content[0].text,/wrong remote access key/);wrong.child.kill();
  // Regenerate from the desk: the old key stops.
  const fresh=(await s.command('remote.configure',{regenerate:true})).body.key;assert.notEqual(fresh,key);assert.equal((await post(s.remote,{command:'status'},bearer(key))).status,401);
  // The key is nowhere: not in the show, the export, versions, the audit log or the remote settings file.
  await s.command('show.save',{name:'Remote test'}).catch(()=>{});
  const show=await fetch(s.base+'/api/show').then(r=>r.text());await s.stop();
  const files=[];const walk=d=>{for(const f of fs.readdirSync(d,{withFileTypes:true}))f.isDirectory()?walk(path.join(d,f.name)):files.push(path.join(d,f.name))};walk(dir);
  for(const k of [key,fresh]){assert.equal(show.includes(k),false);for(const f of files)assert.equal(fs.readFileSync(f,'latin1').includes(k),false,path.relative(dir,f))}
  const audit=fs.readFileSync(path.join(dir,'audit.jsonl'),'utf8');assert.match(audit,/Remote 127\.0\.0\.1 · cue\.play/);assert.match(audit,/Remote 127\.0\.0\.1 · output\.arm refused/);assert.match(audit,/Remote access · remote access on · allowlist 127\.0\.0\.1/);
 }finally{m?.child.kill();await s.stop();fs.rmSync(dir,{recursive:true,force:true})}
});
