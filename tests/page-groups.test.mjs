import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';
import {validateShow} from '../engine/spec.mjs';
import {migrate} from '../engine/model.mjs';

// Page groups (docs/PAGE-GROUPS.md), like LiveStage's scene groups (operator request 2026-12-19).
const output=()=>({armed:false,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false}});
async function rig(){
 const e=new Engine({output:output(),clock:()=>0});e.show.pages=[];
 await e.command('cue.save',{cue:{id:'dim',name:'Dim',duration:30,loop:true,tracks:[],look:[{id:'401',values:{intensity:.2}}]}});
 for(const id of ['a','b','c','d','e'])await e.command('page.save',{page:{id,name:id.toUpperCase(),color:'#ff0000',cues:[{id:id+'1',cue:'dim',fade:0,follow:'manual'},{id:id+'2',cue:'dim',fade:0,follow:'manual'}]}});
 return e;
}
const order=e=>e.show.pages.map(p=>p.id),groupOf=(e,id)=>e.show.pages.find(p=>p.id===id).group;

test('page.group makes a group, gathers its pages together and adds or removes pages',async()=>{
 const e=await rig();
 const r=await e.command('page.group',{pages:['b','d'],group:'new',name:'Scene 10'});const g=r.created.group;
 assert.deepEqual(order(e),['a','b','d','c','e'],'the group starts where its first page was and its pages sit together');
 assert.deepEqual(e.show.pageGroups,[{id:g,name:'Scene 10',color:'#ff0000'}]);assert.equal(groupOf(e,'d'),g);
 await e.command('page.group',{pages:['e'],group:g});assert.deepEqual(order(e),['a','b','d','e','c'],'added pages go to the end of the group');
 await e.command('page.group',{pages:['b'],group:null});assert.deepEqual(order(e),['a','d','e','b','c'],'a page taken out sits just after its group');
 assert.equal(groupOf(e,'b'),undefined);
 await e.command('page.group',{pages:['d','e'],group:null});assert.equal(e.show.pageGroups,undefined,'an empty group is removed');
 await assert.rejects(e.command('page.group',{pages:['zz'],group:'new'}),/Unknown page zz/);
 await assert.rejects(e.command('page.group',{pages:['a'],group:'nope'}),/Unknown page group/);
});

test('page.save keeps a page in its group; page.move joins or leaves groups by where it lands',async()=>{
 const e=await rig();const g=(await e.command('page.group',{pages:['b','c'],group:'new'})).created.group;
 const b=structuredClone(e.show.pages.find(p=>p.id==='b'));delete b.group;b.name='B renamed';await e.command('page.save',{page:b});
 assert.equal(groupOf(e,'b'),g,'saving without group keeps it');
 await e.command('page.move',{id:'e',after:'b'});assert.deepEqual(order(e),['a','b','e','c','d']);assert.equal(groupOf(e,'e'),g,'dropped between two pages of the group it joins');
 await e.command('page.move',{id:'b',to:0});assert.deepEqual(order(e),['b','a','e','c','d']);assert.equal(groupOf(e,'b'),undefined,'moved away from its group it leaves it');
 await e.command('page.move',{id:'c',before:'e'});assert.deepEqual(order(e),['b','a','c','e','d']);assert.equal(groupOf(e,'c'),g,'moving inside the group keeps it');
});

test('page.group.edit renames, recolours, folds, moves and dissolves a group',async()=>{
 const e=await rig();const g=(await e.command('page.group',{pages:['c','d'],group:'new'})).created.group;
 await e.command('page.group.edit',{id:g,name:'Act 2',color:'#00ff00',collapsed:true,flow:true});
 assert.deepEqual(e.show.pageGroups[0],{id:g,name:'Act 2',color:'#00ff00',collapsed:true,flow:true});
 await e.command('page.group.edit',{id:g,by:-1});assert.deepEqual(order(e),['a','c','d','b','e'],'moves a whole row at a time');
 await e.command('page.group.edit',{id:g,by:9});assert.deepEqual(order(e),['a','b','e','c','d']);
 await e.command('page.group.edit',{id:g,collapsed:false});assert.equal(e.show.pageGroups[0].collapsed,undefined);
 await e.command('page.group.edit',{id:g,ungroup:true});assert.equal(e.show.pageGroups,undefined);assert.deepEqual(order(e),['a','b','e','c','d'],'ungrouped pages stay put');
 assert.ok(e.show.pages.every(p=>p.group===undefined));
 await assert.rejects(e.command('page.group.edit',{id:g,name:'x'}),/Unknown page group/);
});

test('a flowing group plays as one cue list: GO past a page takes the next page of the group',async()=>{
 const e=await rig();const g=(await e.command('page.group',{pages:['b','c'],group:'new'})).created.group;
 await e.command('page.go',{id:'b'});await e.command('page.go',{id:'b'});
 await assert.rejects(e.command('page.go',{id:'b'}),/End of cue list/,'no flow by default');
 await e.command('page.group.edit',{id:g,flow:true});
 assert.deepEqual(e.runtime().stack.next,{entry:'c1',cue:'dim',page:'c',pageName:'C'},'readback names the next page');
 const r=await e.command('page.go',{id:'b'});assert.equal(r.created.flowed,'c');assert.equal(e.runtime().stack.page,'c');assert.equal(e.runtime().stack.entry,'c1');
 await e.command('page.go',{id:'c'});assert.equal(e.runtime().stack.next,null,'the last page of the group does not flow out of it');
});

test('validation, migration, lock and summaries',async()=>{
 const e=await rig();const g=(await e.command('page.group',{pages:['a','c'],group:'new'})).created.group;
 const bad=structuredClone(e.show);bad.pages=[bad.pages[0],bad.pages[2],bad.pages[1]];assert.throws(()=>validateShow(bad),/sit together/);
 const stray=structuredClone(e.show);stray.pages[0].group='ghost';assert.throws(()=>validateShow(stray),/unknown page group/);
 const old=structuredClone(e.show);old.pages[0].group='ghost';old.pages=[old.pages[0],old.pages[2],old.pages[1],...old.pages.slice(3)];migrate(old);validateShow(old);
 assert.equal(old.pages[0].group,undefined,'migration drops links to missing groups');
 assert.deepEqual(e.overview().pageGroups,[{id:g,name:'A',pages:['a','c']}]);
 assert.deepEqual(e.status({only:['pageGroups']}).show.pageGroups.map(x=>x.id),[g]);
 await e.command('performance.lock',{enabled:true});
 await assert.rejects(e.command('page.group.edit',{id:g,name:'x'}),/lock/i);await assert.rejects(e.command('page.group',{pages:['b'],group:g}),/lock/i);
});

test('MCP offers lights_page_group and lights_page_group_edit',async()=>{
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{stdio:['pipe','pipe','inherit']});let out='';child.stdout.on('data',d=>out+=d);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');
 while(!out.includes('\n'))await new Promise(r=>setTimeout(r,20));child.kill();
 const tools=JSON.parse(out.split('\n')[0]).result.tools,find=n=>tools.find(t=>t.name===n);
 assert.deepEqual(Object.keys(find('lights_page_group').inputSchema.properties).sort(),['color','group','name','pages']);
 assert.deepEqual(Object.keys(find('lights_page_group_edit').inputSchema.properties).sort(),['by','collapsed','color','flow','id','name','ungroup']);
});
