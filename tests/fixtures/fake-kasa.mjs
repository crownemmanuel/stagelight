// Stand-ins for Kasa hardware and the Kasa cloud (docs/PLUGINS.md), for tests only. Each fake device answers the real
// encrypted protocol on 127.0.0.1: UDP discovery and TCP commands on the same port (real devices use 9999 on their own IP;
// the plugin keeps the port a reply came from, so both work). The fake cloud speaks login / getDeviceList / passthrough
// and relays to the same device objects.
import dgram from 'node:dgram';
import net from 'node:net';
import http from 'node:http';
import {encrypt,decrypt,frame} from '../../engine/plugins/kasa/protocol.mjs';

export class FakeDevice{
 constructor({id,alias,model='HS103(US)',kind='plug',on=false,children=null}){Object.assign(this,{id,alias,model,kind,on,children});this.mute=false;this.stuck=false;this.cloudOnline=true;this.commands=[]}
 sysinfo(){
  const base={deviceId:this.id,alias:this.alias,model:this.model,mac:'50:C7:BF:00:00:01',sw_ver:'1.0.0'};
  if(this.kind==='bulb')return {...base,mic_type:'IOT.SMARTBULB',light_state:{on_off:this.on?1:0}};
  if(this.children)return {...base,type:'IOT.SMARTPLUGSWITCH',child_num:this.children.length,children:this.children.map(c=>({id:c.id,alias:c.alias,state:c.on?1:0}))};
  return {...base,type:'IOT.SMARTPLUGSWITCH',relay_state:this.on?1:0};
 }
 handle(cmd){
  this.commands.push(cmd);const out={};
  if(cmd.system?.set_relay_state){const v=cmd.system.set_relay_state.state===1;
   if(!this.stuck){if(cmd.context?.child_ids){for(const id of cmd.context.child_ids){const c=this.children?.find(x=>this.id+x.id===id||x.id===id);if(c)c.on=v}}else this.on=v}
   out.system={...out.system,set_relay_state:{err_code:0}}}
  const light=cmd['smartlife.iot.smartbulb.lightingservice']?.transition_light_state;
  if(light){if(!this.stuck)this.on=light.on_off===1;out['smartlife.iot.smartbulb.lightingservice']={transition_light_state:{on_off:this.on?1:0,err_code:0}}}
  if(cmd.system?.get_sysinfo)out.system={...out.system,get_sysinfo:this.sysinfo()};
  return out;
 }
 async listen(){
  for(let tries=0;tries<20;tries++){
   const udp=dgram.createSocket('udp4');await new Promise((r,j)=>{udp.once('error',j);udp.bind(0,'127.0.0.1',r)});const port=udp.address().port;
   const tcp=net.createServer(s=>{let buf=Buffer.alloc(0);s.on('data',d=>{buf=Buffer.concat([buf,d]);if(buf.length<4)return;const n=buf.readUInt32BE(0);if(buf.length<4+n)return;if(this.mute)return;const cmd=JSON.parse(decrypt(buf.subarray(4,4+n)));s.end(frame(JSON.stringify(this.handle(cmd))))});s.on('error',()=>{})});
   const ok=await new Promise(r=>{tcp.once('error',()=>r(false));tcp.listen(port,'127.0.0.1',()=>r(true))});
   if(!ok){udp.close();continue}
   udp.on('message',(msg,rinfo)=>{if(this.mute)return;let cmd;try{cmd=JSON.parse(decrypt(msg))}catch{return}udp.send(encrypt(JSON.stringify(this.handle(cmd))),rinfo.port,rinfo.address)});
   this.udp=udp;this.tcp=tcp;this.port=port;return this;
  }
  throw Error('no free port pair');
 }
 // Gone from the network: no UDP or TCP answers at all.
 async unplug(){this.udp?.close();await new Promise(r=>this.tcp?this.tcp.close(()=>r()):r());this.udp=this.tcp=null}
 get target(){return {host:'127.0.0.1',port:this.port}}
}

export class FakeCloud{
 constructor(devices,{email='op@example.com',password='secret'}={}){this.devices=devices;this.email=email;this.password=password;this.tokens=new Set();this.calls=[];this.down=false}
 async listen(){this.server=http.createServer((req,res)=>{let body='';req.on('data',d=>body+=d);req.on('end',()=>{const send=j=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(j))};if(this.down){res.destroy();return}
  const q=new URL(req.url,'http://x').searchParams,b=JSON.parse(body||'{}');this.calls.push(b.method);
  if(b.method==='login'){if(b.params.cloudUserName!==this.email||b.params.cloudPassword!==this.password)return send({error_code:-20601,msg:'Incorrect email or password'});const t='tok-'+Math.random().toString(36).slice(2);this.tokens.add(t);return send({error_code:0,result:{token:t,email:this.email}})}
  if(!this.tokens.has(q.get('token')))return send({error_code:-20651,msg:'Token expired'});
  if(b.method==='getDeviceList')return send({error_code:0,result:{deviceList:this.devices.map(d=>({deviceId:d.id,alias:d.alias,deviceModel:d.model,deviceType:d.kind==='bulb'?'IOT.SMARTBULB':'IOT.SMARTPLUGSWITCH',status:d.cloudOnline?1:0,appServerUrl:this.url}))}});
  if(b.method==='passthrough'){const d=this.devices.find(x=>x.id===b.params.deviceId);if(!d||!d.cloudOnline)return send({error_code:-20571,msg:'Device is offline'});return send({error_code:0,result:{responseData:JSON.stringify(d.handle(JSON.parse(b.params.requestData)))}})}
  send({error_code:-1,msg:'unknown method'})})});
  await new Promise(r=>this.server.listen(0,'127.0.0.1',r));this.url=`http://127.0.0.1:${this.server.address().port}`;return this}
 expireTokens(){this.tokens.clear()}
 close(){return new Promise(r=>{this.server.closeAllConnections?.();this.server.close(()=>r())})}
}
