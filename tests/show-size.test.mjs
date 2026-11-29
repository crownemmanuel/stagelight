import test from 'node:test';
import assert from 'node:assert/strict';
import {Engine} from '../engine/engine.mjs';
import {SHOW_MAX_BYTES} from '../engine/show-files.mjs';
import {COMMANDS} from '../engine/spec.mjs';

const out=()=>({armed:false,send(){},status(){return {armed:false}}});

test('show.import takes shows over the old 300 KB desk limit and refuses ones over 30 MB', async()=>{
 assert.equal(SHOW_MAX_BYTES,30e6);
 const e=new Engine({output:out()});
 const big=JSON.parse(JSON.stringify(e.show));big.name='Big';big.notes='x'.repeat(1_300_000);
 await e.command('show.import',{show:big});assert.equal(e.show.name,'Big');
 const huge=JSON.parse(JSON.stringify(e.show));huge.notes='x'.repeat(SHOW_MAX_BYTES+1);
 await assert.rejects(e.command('show.import',{show:huge}),/limit is 30 MB/);
 assert.equal(e.show.name,'Big');
 assert.match(COMMANDS['show.import'].description,/30 MB/);
});
