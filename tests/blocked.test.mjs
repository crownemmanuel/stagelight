// Refusals the operator can get past carry error.blocked {code, override?} (2026-11-29): the desk turns them into one
// pop-up with the ways out and retries; the server and MCP pass them on. docs/SHOW-SAFETY.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Engine} from '../engine/engine.mjs';

const out=()=>({armed:false,send(){},status(){return {armed:this.armed}},close(){this.armed=false}});
const refusal=async p=>{try{await p}catch(e){return e}assert.fail('expected a refusal')};

test('armed, locked and disarmed refusals carry a code, and output.configure an override', async()=>{
 const e=new Engine({output:out()});
 e.output.armed=true;
 let r=await refusal(e.command('show.import',{show:JSON.parse(JSON.stringify(e.show))}));
 assert.match(r.message,/Disarm/);assert.deepEqual(r.blocked,{code:'armed'});
 r=await refusal(e.command('output.configure',{source:'172.16.10.66',target:'172.16.10.203',mappings:e.show.settings.mappings}));
 assert.deepEqual(r.blocked,{code:'armed',override:{whileArmed:true}});
 r=await refusal(e.command('show.restore',{id:'nope'}));assert.equal(r.blocked.code,'armed');
 e.output.armed=false;
 await e.command('performance.lock',{enabled:true});
 r=await refusal(e.command('beam.delete',{id:'soft-5'}));assert.match(r.message,/performance lock/);assert.deepEqual(r.blocked,{code:'locked'});
 await e.command('performance.lock',{enabled:false});
 const head=e.show.fixtures.find(f=>f.profile==='mh7');
 if(head){r=await refusal(e.command('fixture.lamp',{ids:[head.id],action:'strike'}));assert.equal(r.blocked?.code,'disarmed')}
 // A refusal with no way out has no code.
 r=await refusal(e.command('show.import',{show:null}));assert.equal(r.blocked,undefined);
});

test('the server and the MCP server pass the code on; the desk has one pop-up for it', ()=>{
 assert.match(fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8'),/blocked:e\.blocked/);
 assert.match(fs.readFileSync(new URL('../mcp/server.mjs',import.meta.url),'utf8'),/\[blocked: \$\{b\.code\}/);
 const desk=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 assert.match(desk,/function wayOut\(/);
 for(const label of ['Turn output off and continue','Do it with output on','Unlock and continue','Save, then continue','Continue without saving'])assert.ok(desk.includes(label),label);
 assert.ok(!desk.includes("toast('Turn output off before opening another show.')"),'no one-off armed toast left');
});
