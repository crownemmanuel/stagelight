import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';

// page.move reorders the page list only (operator request 2026-12-18: put the new Pre-show page above Prologue A).
const output=()=>({armed:false,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false}});
async function rig(){
 const e=new Engine({output:output(),clock:()=>0});e.show.pages=[];
 await e.command('cue.save',{cue:{id:'dim',name:'Dim',duration:30,loop:true,tracks:[],look:[{id:'401',values:{intensity:.2}}]}});
 for(const id of ['a','b','c','d'])await e.command('page.save',{page:{id,name:id.toUpperCase(),cues:[{id:id+'1',cue:'dim',fade:0,follow:'manual'}]}});
 return e;
}
const order=e=>e.show.pages.map(p=>p.id);

test('page.move puts a page at a position, before or after another, and returns the order',async()=>{
 const e=await rig();
 const r=await e.command('page.move',{id:'d',to:0});assert.deepEqual(r.created.order,['d','a','b','c']);assert.deepEqual(order(e),['d','a','b','c']);
 await e.command('page.move',{id:'d',to:99});assert.deepEqual(order(e),['a','b','c','d'],'past the end goes to the bottom');
 await e.command('page.move',{id:'a',before:'d'});assert.deepEqual(order(e),['b','c','a','d']);
 await e.command('page.move',{id:'b',after:'a'});assert.deepEqual(order(e),['c','a','b','d']);
 await e.command('page.move',{id:'c',after:'d'});assert.deepEqual(order(e),['a','b','d','c']);
 assert.deepEqual(e.show.pages.find(p=>p.id==='c').cues.map(x=>x.id),['c1'],'the cue list is untouched');
});

test('page.move refuses bad requests and keeps the running cue list',async()=>{
 const e=await rig();await e.command('page.go',{id:'b'});
 await assert.rejects(e.command('page.move',{id:'b'}),/exactly one/);
 await assert.rejects(e.command('page.move',{id:'b',to:0,before:'a'}),/exactly one/);
 await assert.rejects(e.command('page.move',{id:'zz',to:0}),/Unknown page/);
 await assert.rejects(e.command('page.move',{id:'b',before:'zz'}),/Unknown page zz/);
 await assert.rejects(e.command('page.move',{id:'b',after:'b'}),/itself/);
 await e.command('page.move',{id:'b',to:3});assert.equal(e.runtime().stack.page,'b');assert.equal(e.runtime().stack.entry,'b1');
 await e.command('performance.lock',{enabled:true});await assert.rejects(e.command('page.move',{id:'b',to:0}),/lock/i);
});

test('MCP offers page.move as lights_page_move',async()=>{
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{stdio:['pipe','pipe','inherit']});let out='';child.stdout.on('data',d=>out+=d);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');
 while(!out.includes('\n'))await new Promise(r=>setTimeout(r,20));child.kill();
 const tool=JSON.parse(out.split('\n')[0]).result.tools.find(t=>t.name==='lights_page_move');
 assert.ok(tool,'lights_page_move is listed');assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(),['after','before','id','to']);
});
