// Two StageLights on one console (engine/peers.mjs, docs/SHOW-SAFETY.md): arming is refused while another StageLight
// already sends the same universes to the same console; Take over stops it without a blackout and arms here.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';import {Peers,decodePeer,encodePeer,broadcastFor,clashes} from '../engine/peers.mjs';

// A stand-in lighting network: UDP sockets that deliver unicast to their address and broadcast (x.x.x.255) to everyone.
function lan(){const sockets=[];
 const deliver=(from,buf,port,host)=>{for(const s of sockets)if(!s.closed&&s.port===port&&(host===s.ip||host.endsWith('.255')))setImmediate(()=>s.h.message?.(buf,{address:from,port}))};
 const factory=ip=>()=>{const h={},s={ip,h,closed:false,port:null,on(ev,f){h[ev]=f},once(ev,f){h[ev]=f},removeListener(ev){delete h[ev]},bind(port,cb){s.port=port;setImmediate(cb)},setBroadcast(){},send(buf,port,host,cb){deliver(ip,buf,port,host);setImmediate(()=>cb?.(null))},close(){s.closed=true}};sockets.push(s);return s};
 return {factory}}
const fakeOutput=ip=>({armed:false,sends:0,send(){this.sends++},status(){return {armed:this.armed,packets:this.sends,interfaces:[{name:'en0',address:ip,netmask:'255.255.255.0',internal:false}]}},async arm(){this.armed=true},close(){this.armed=false}});
async function mac(net,ip,name,{yields=true,...opts}={}){const e=new Engine({output:fakeOutput(ip)});
 e.peers=new Peers({socketFactory:net.factory(ip),listInterfaces:()=>[{name:'en0',address:ip,netmask:'255.255.255.0',internal:false}],name,state:()=>e.peerState(),onYield:yields?by=>e.yieldOutput(by):null,beatMs:20,staleMs:300,discoverMs:60,takeOverMs:150,...opts});
 await e.peers.start();return e}
const ARM={confirmation:'ENABLE_PHYSICAL_OUTPUT',keepLook:true};
const refusal=async p=>{try{await p}catch(e){return e}assert.fail('expected a refusal')};
const settle=(ms=80)=>new Promise(r=>setTimeout(r,ms));

test('the second StageLight is refused while the first sends the same universes; Take over stops the first without a blackout',async()=>{
 const net=lan(),a=await mac(net,'10.0.0.50','Booth Mac'),b=await mac(net,'10.0.0.51','Stage Mac');
 try{
  assert.ok(a.artUniverses().length>0,'the show sends some universes');assert.equal(a.show.settings.target,b.show.settings.target);
  await a.command('cue.play',{id:a.show.cues[0].id});await a.command('output.arm',ARM);assert.equal(a.output.armed,true);await settle();
  const r=await refusal(b.command('output.arm',ARM));
  assert.deepEqual(r.blocked,{code:'conflict',override:{takeOver:true}});assert.match(r.message,/Booth Mac \(10\.0\.0\.50\)/);assert.match(r.message,/flicker/);assert.equal(b.output.armed,false,'nothing armed');
  const st=await b.command('output.status');assert.equal(st.conflict.length,1);assert.equal(st.conflict[0].name,'Booth Mac');assert.equal(st.peers.peers[0].armed,true);
  // Take over: the first Mac stops sending, keeps its cue on screen, says who took over; the second arms.
  const sends=a.output.sends;await b.command('output.arm',{...ARM,takeOver:true});
  assert.equal(b.output.armed,true);assert.equal(a.output.armed,false);assert.ok(a.playback,'the cue keeps running on the first Mac');
  assert.ok(a.output.sends-sends<2,'no blackout frames sent on the way out');
  assert.equal(a.takenOver.name,'Stage Mac');assert.equal(a.takenOver.ip,'10.0.0.51');assert.ok(a.logs.some(l=>/taken over by StageLight on Stage Mac/.test(l.message)));
  assert.ok(b.logs.some(l=>/Took over Art-Net output from StageLight on Booth Mac/.test(l.message)));
  assert.deepEqual(a.health().filter(h=>h.id==='peers').map(h=>h.level),['warn']);assert.deepEqual((await a.command('output.status')).takenOver,a.takenOver);
  // The first Mac can take it back the same way.
  await settle();const back=await refusal(a.command('output.arm',ARM));assert.equal(back.blocked.code,'conflict');assert.match(back.message,/Stage Mac/);
  await a.command('output.arm',{...ARM,takeOver:true});assert.equal(a.output.armed,true);assert.equal(b.output.armed,false);assert.equal(a.takenOver,null);
 }finally{a.peers.close();b.peers.close()}
});

test('two StageLights armed at once (a race, or one armed before the check) both show an error naming the other',async()=>{
 const net=lan(),a=await mac(net,'10.0.0.50','Booth Mac'),b=await mac(net,'10.0.0.51','Stage Mac');
 try{await a.command('output.arm',ARM);b.output.armed=true;b.peers.sync();await settle(100);
  for(const [e,other] of [[a,'Stage Mac'],[b,'Booth Mac']]){const h=e.health().find(x=>x.id==='peers');assert.equal(h?.level,'error');assert.match(h.message,new RegExp(other));assert.match(h.message,/flickers/)}
  assert.equal(JSON.stringify(a.health()),JSON.stringify(a.health()),'steady message for the stream');
  // When one stops, the error clears on the other.
  await b.command('output.disarm');await settle(100);assert.equal(a.health().some(x=>x.id==='peers'),false);assert.equal(a.output.armed,true,'never disarmed automatically');
 }finally{a.peers.close();b.peers.close()}
});

test('a StageLight that does not confirm stopping is never taken over: nothing is armed',async()=>{
 const net=lan(),a=await mac(net,'10.0.0.50','Old Mac',{yields:false}),b=await mac(net,'10.0.0.51','Stage Mac');
 try{await a.command('output.arm',ARM);await settle();
  const r=await refusal(b.command('output.arm',{...ARM,takeOver:true}));assert.match(r.message,/did not confirm/);assert.equal(r.blocked,undefined);assert.equal(b.output.armed,false);assert.equal(a.output.armed,true);
 }finally{a.peers.close();b.peers.close()}
});

test('different consoles or universes are not a clash; a disarmed StageLight is seen but never blocks',async()=>{
 const mine={target:'10.0.0.1',universes:[0,1,2]};
 assert.equal(clashes(mine,[{armed:true,target:'10.0.0.2',universes:[0,1]}]).length,0,'another console');
 assert.equal(clashes(mine,[{armed:true,target:'10.0.0.1',universes:[5,6]}]).length,0,'other universes');
 assert.equal(clashes(mine,[{armed:false,target:'10.0.0.1',universes:[0]}]).length,0,'output off');
 assert.deepEqual(clashes(mine,[{armed:true,target:'10.0.0.1',universes:[2,3]}])[0].shared,[2]);
 const net=lan(),a=await mac(net,'10.0.0.50','Booth Mac'),b=await mac(net,'10.0.0.51','Stage Mac');
 try{await b.peers.discover();assert.deepEqual(b.peers.list().map(p=>[p.name,p.armed]),[['Booth Mac',false]]);await b.command('output.arm',ARM);assert.equal(b.output.armed,true)}
 finally{a.peers.close();b.peers.close()}
});

test('the connection check reports other StageLights as a fifth step',async()=>{
 const net=lan(),a=await mac(net,'10.0.0.50','Booth Mac'),b=await mac(net,'10.0.0.51','Stage Mac');
 b.output.check=async c=>({at:'',target:c.target,ok:true,steps:[{id:'source',ok:true,label:'ok'}]});
 try{let c=await b.command('output.check',{});assert.equal(c.steps.at(-1).id,'peers');assert.equal(c.ok,true);assert.match(c.steps.at(-1).label,/Booth Mac \(10\.0\.0\.50, output off\)/);
  await a.command('output.arm',ARM);await settle();c=await b.command('output.check',{});assert.equal(c.ok,false);assert.match(c.steps.at(-1).label,/Arming here is refused until it stops, or you choose Take over/);
 }finally{a.peers.close();b.peers.close()}
});

test('peer packets: only StageLight announcements are read, own ones ignored; without the finder arming works as before',async()=>{
 assert.equal(decodePeer(Buffer.from('Art-Net\0')),null);assert.equal(decodePeer(Buffer.from('StageLight-peer/1\n{bad')),null);assert.equal(decodePeer(encodePeer({type:'nope',id:'x'})),null);
 assert.equal(decodePeer(encodePeer({type:'here',id:'x'})).type,'here');assert.equal(broadcastFor('10.0.0.50','255.255.255.0'),'10.0.0.255');assert.equal(broadcastFor('172.16.20.7','255.255.0.0'),'172.16.255.255');
 const net=lan(),a=await mac(net,'10.0.0.50','Booth Mac');try{await a.command('output.arm',ARM);await settle();assert.equal(a.peers.list().length,0,'its own announcements are not a peer')}finally{a.peers.close()}
 const e=new Engine({output:fakeOutput('10.0.0.52')});await e.command('output.arm',ARM);assert.equal(e.output.armed,true);assert.equal((await e.command('output.status')).peers,null);
});

test('MCP, server and desk: takeOver on the arm tools, the finder wired in, a Take over button on the pop-up',async()=>{
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{stdio:['pipe','pipe','inherit']});let out='';child.stdout.on('data',d=>out+=d);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');while(!out.includes('\n'))await new Promise(r=>setTimeout(r,20));child.kill();
 const tools=JSON.parse(out.split('\n')[0]).result.tools,by=n=>tools.find(t=>t.name===n);
 assert.equal(by('lights_output_arm').inputSchema.properties.takeOver.type,'boolean');assert.equal(by('lights_resume_apply').inputSchema.properties.takeOver.type,'boolean');assert.match(by('lights_output_status').description,/peers/);
 assert.match(fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8'),/new Peers\(/);
 const desk=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');assert.ok(desk.includes("way.code==='conflict'")&&desk.includes("'Take over'"));
});
