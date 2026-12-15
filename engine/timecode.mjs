// A sender clocks one page anchor at a time. Only run objects we started are ours to release.
export function locate(show,page,anchor,seconds){
 let index=page.cues.findIndex(e=>e.id===anchor);
 if(index<0)throw Error('Unknown timecode entry');
 for(;;index++){
  const entry=page.cues[index],cue=show.cues.find(c=>c.id===entry.cue);
  if(!cue)throw Error('Unknown timecode cue '+entry.cue);
  const wait=entry.wait??cue.duration;
  if(entry.follow!=='auto'||index+1===page.cues.length||seconds+1e-6<wait)
   return {index,entry,at:seconds};
  seconds=Math.max(0,seconds-wait);
 }
}
export function syncStatus(e){
 const s=e.mediaSync;if(!s)return null;
 const {id,entry,seq,session,seconds,state,blocked}=s;
 return {id,entry,seq,session,seconds,state,blocked,active:!blocked&&state>=0&&e.running().includes(s.run)};
}
export function trackRun(e,s){
 s.run=e.playback;s.run.rate=1;
 s.runs=new Set(e.running().filter(r=>r===s.run||s.runs.has(r)));
 s.fade=e.transition;
}
export function mediaClock(e,a){
 const {session,seq,id,entry,seconds,state}=a;
 const seen=e.mediaSeq??=new Map();
 if(seq<=(seen.get(session)??-1))return 'stale';
 const page=e.show.pages.find(p=>p.id===id);
 if(!page)throw Error('Unknown timecode page');
 const target=locate(e.show,page,entry,seconds);
 seen.delete(session);seen.set(session,seq);
 if(seen.size>128)seen.delete(seen.keys().next().value);
 let s=e.mediaSync;
 const same=s&&s.session===session&&s.id===id&&s.entry===entry;
 if(state<0){
  if(same&&s.blocked){s.state=state;return 'inactive'}
  if(!same||s.state<0)return 'inactive';
  for(const r of e.running().reverse())if(s.runs.has(r)){
   if(state===-2){
    if(e.playback===r)e.transition=null;
    e.releaseCue(r,0);
   }else{e.rebase(r);r.paused=false;r.rate=e.rateFor(r.cue)}
  }
  if(state===-2&&e.stack?.page===id&&e.stack.entry===s.run.entry)e.stack=null;
  if(e.transition&&e.transition===s.fade&&s.fade.frozen!=null){
   s.fade.start=e.clock()-s.fade.frozen;delete s.fade.frozen;
  }
  Object.assign(s,a);return state===-2?'released':'detached';
 }
 if(s&&s.session!==session&&s.state>=0&&!s.blocked&&seconds>0)return 'other sender';
 if(same&&s.state>=0&&!e.running().includes(s.run))s.blocked=true;
 if(same&&s.blocked&&s.state>=0&&(seconds>0||state===0||s.seconds===0))return 'manual';
 const fresh=!same||s.state<0||s.blocked;
 const start=fresh&&state===1&&seconds===0&&!a.seek;
 // A paused anchor cannot remain as an unclocked layer under the next look.
 // Retire only runs from this clock, never independent masters or manual cues.
 const previous=s&&!s.blocked&&s.state>=0?s.runs:null;
 if(fresh){
  s={...a,blocked:false,sent:new Set(),runs:new Set(s?.session===session&&s.id===id?previous:null)};
  e.mediaSync=s;
 }
 const change=fresh||s.run.entry!==target.entry.id;
 if(change){
  // A scrub must not replay intermediate actions, release other pages or repeat entry sends.
  const fade=target.entry.fade??0;
  const crossing=!a.seek&&!fresh&&s.state===1&&state===1&&seconds>=s.seconds&&seconds-s.seconds<.6&&target.index===e.stack?.index+1;
  const mode=start?'start':crossing?'clock':'seek';
  e.goEntry(page,target.index,mode!=='seek'&&target.at<fade?fade:0,mode);
  if(previous)for(const r of [...e.layers]){
   if(previous.has(r)&&(r.paused||(mode==='seek'&&r.page===id)))e.releaseCue(r,0,true);
  }
  s.sent.add(target.entry.id);
  trackRun(e,s);
 }
 const r=s.run;
 e.rebase(r);r.offset=target.at;r.rate=1;r.paused=state===0;
 if(s.fade&&e.transition===s.fade){
  s.fade.start=e.clock()-target.at;
  s.fade.frozen=r.paused?target.at:undefined;
 }
 Object.assign(s,a);
 return start?'start':change||a.seek?'seek':'sync';
}
