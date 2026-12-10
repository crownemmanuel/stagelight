#!/usr/bin/env node
// Stand-in Kasa devices and Kasa cloud for trying the Kasa plugin without hardware (development only, docs/PLUGINS.md).
// Prints the environment to start the engine with; sign in on the Plugins page with op@example.com / secret.
//   node scripts/fake-kasa.mjs
//   LIGHTS_KASA_CLOUD=… LIGHTS_KASA_TARGETS=… LIGHTS_DATA_DIR=/tmp/sl node server.mjs
import {FakeDevice,FakeCloud} from '../tests/fixtures/fake-kasa.mjs';
const hex=c=>c.repeat(40);
const local=await Promise.all([
 new FakeDevice({id:hex('1'),alias:'Stage fan left'}).listen(),
 new FakeDevice({id:hex('2'),alias:'Stage fan right'}).listen(),
 new FakeDevice({id:hex('3'),alias:'Lobby lamp',kind:'bulb',model:'KL110(US)'}).listen(),
 new FakeDevice({id:hex('4'),alias:'FOH strip',model:'HS300(US)',children:[{id:'00',alias:'Hazer',on:false},{id:'01',alias:'Marquee',on:true}]}).listen(),
]);
const cloudOnly=new FakeDevice({id:hex('5'),alias:'Green room fan',model:'KP125M(US)'});
const cloud=await new FakeCloud([...local,cloudOnly]).listen();
console.log(`LIGHTS_KASA_CLOUD=${cloud.url} LIGHTS_KASA_TARGETS=${local.map(d=>'127.0.0.1:'+d.port).join(',')}`);
console.log('Kasa account: op@example.com / secret. Ctrl+C to stop.');
setInterval(()=>{},1<<30);
