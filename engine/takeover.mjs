// Manual takeover (docs/MANUAL-TAKEOVER.md): the operator's SOS for when the show goes out of sync. While it is on,
// every command from outside StageLight that would change the show (OSC from LiveStage or anything else, other
// computers over HTTP, MCP agents, the built-in assistant, another StageLight's Take over) is logged and ignored.
// Reads, hello, ping and catalog still answer. The operator's own controls (desk, APC40, joystick, sound triggers)
// never pass the gate. Only the desk can turn it off. The switch is kept per computer in <data>/manual-takeover.json
// (never in the show), so it stays on across a restart; the ignored count starts again from zero.
import fs from 'node:fs';
import path from 'node:path';
import {writeAtomic} from './safety.mjs';

export const TAKEOVER_FILE='manual-takeover.json';

export class ManualTakeover{
 constructor({dir=null,log=()=>{},now=()=>Date.now()}={}){
  Object.assign(this,{dir,log,now});this.on=false;this.since=null;this.ignored=0;this.last=null;this.logged=new Map();
  if(dir)try{const s=JSON.parse(fs.readFileSync(path.join(dir,TAKEOVER_FILE),'utf8'));if(s?.on===true){this.on=true;this.since=typeof s.since==='string'?s.since:null}}catch{}
 }
 set(on,by='the desk'){
  if(on===this.on)return false;this.on=on;this.since=on?new Date(this.now()).toISOString():null;this.ignored=0;this.last=null;this.logged.clear();
  if(this.dir)writeAtomic(path.join(this.dir,TAKEOVER_FILE),JSON.stringify({version:1,on,since:this.since}));
  this.log(on?`Manual takeover on (${by}): commands from LiveStage and other apps are ignored`:'Manual takeover off: commands from other apps are taken again (nothing ignored is replayed)');return true;
 }
 // One ignored command. Logged at most once a second per command and sender, so a stream of faders cannot flood the log.
 ignore(what,from){this.ignored++;const t=this.now();this.last={what,from,at:new Date(t).toISOString()};
  const key=what+'|'+from;if(t-(this.logged.get(key)??-Infinity)>=1000){this.logged.set(key,t);if(this.logged.size>200)this.logged.delete(this.logged.keys().next().value);this.log(`Ignored (manual takeover): ${what} from ${from}`)}}
 live(){return this.on?{on:true,since:this.since,ignored:this.ignored,last:this.last}:{on:false}}
}

// A command in words, for the banner and the log ("GO Act 1 · cue 4 Sunrise").
export function describeCommand(name,args={},show={}){
 const page=id=>show.pages?.find(p=>p.id===id),cueName=id=>show.cues?.find(c=>c.id===id)?.name??id;
 switch(name){
  case 'page.go':{const p=page(args.id),i=args.entry&&p?p.cues.findIndex(e=>e.id===args.entry):-1;return `GO ${p?.name??args.id??'next cue'}${i>=0?` · cue ${i+1} ${p.cues[i].label??cueName(p.cues[i].cue)}`:''}`}
  case 'page.back':return 'Back';case 'cue.stop':return 'Stop';case 'override.release':return 'Clear';
  case 'cue.play':return 'Play '+cueName(args.id);case 'cue.release':return 'Release '+(args.id?cueName(args.id):'cue');
  case 'trigger.fire':return 'trigger '+(show.triggers?.find(t=>t.id===args.id)?.name??args.id);
  case 'blackout.set':return args.enabled?'Blackout on':'Blackout off';
  case 'master.set':return `Master ${Math.round((args.value??0)*100)}%`;
  case 'quick.trigger':return `quick cue ${args.id}${args.down===false?' release':''}`;
  case 'masters.trigger':return `master ${args.slot}${args.down===false?' release':''}`;
  case 'scene.go':return 'Scene '+args.id;
  default:return name;
 }
}
