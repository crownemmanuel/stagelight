import test from 'node:test';import assert from 'node:assert/strict';
import {Engine} from '../engine/engine.mjs';import {COMMANDS} from '../engine/spec.mjs';
// Cue notes (docs/CUE-PLAYBACK.md): a short operator note on a page entry, shown beside it on the desk. Saved with page.save.
const output=()=>({armed:false,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false}});
const cue={id:'c1',name:'One',duration:10,loop:true,tracks:[],look:[{id:'301',values:{intensity:1}}]};
const page=note=>({id:'p1',name:'Page',cues:[{id:'e1',cue:'c1',fade:0,follow:'manual',...(note===undefined?{}:{note})}]});

test('a page entry carries a short note through page.save, and the schema says so',async()=>{
 const e=new Engine({output:output()});await e.command('cue.save',{cue});
 await e.command('page.save',{page:page('Wait for Joseph to sit')});assert.equal(e.show.pages.find(p=>p.id==='p1').cues[0].note,'Wait for Joseph to sit');
 await e.command('page.save',{page:page()});assert.equal(e.show.pages.find(p=>p.id==='p1').cues[0].note,undefined,'leaving it out removes it');
 await assert.rejects(e.command('page.save',{page:page('x'.repeat(121))}),/note/);
 await assert.rejects(e.command('page.save',{page:page('')}),/note/);
 assert.match(COMMANDS['page.save'].description,/note/);
});
