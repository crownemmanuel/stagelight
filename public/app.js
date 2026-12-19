import {createControllerViewer} from './controller-viewer.js';
import {outputRGB,COLOR_WHEELS,fixtureWheel,bandSwatch} from './fixture-colors.js';
import {wheelEntries,sharedWheelColors} from './wheel-selection.js';
import {aimAngles} from './aim.js?v=ui-2';
import {Stage} from './stage.js?v=ui-2';
import {mountJoystick} from './joystick.js';
import {createLiveControl} from './live-controls.js';
import {masterColor,padColor} from './pad-colors.js';
import {uid} from './ids.js';
import {mergeRuntime} from './stream.js';
import {syncWall} from './wall-video.js';
import {visibleFixtures,hiddenFixtureIds} from './visibility.js';
import {icon,ICONS} from './icons.js?v=ui-2';
import {goboIcon,goboName,GOBOS} from './gobos.js?v=ui-2';
import {keyOf,keyLabel,reservedReason} from './keys.js';
import {fmtSeconds,cueTime,isTyping,createMessageLog,entryByNumber,shortcutRows,presetLayer,argControls,argLabel,outputBar,undoText} from './desk-ux.js';
import {mountAssistant} from './assistant.js?v=ui-2';
import {createQuickCues} from './quick-cues.js';
let assistant=null;
const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store={get(k,d){try{return localStorage.getItem('lights.'+k)??d}catch{return d}},set(k,v){try{localStorage.setItem('lights.'+k,v)}catch{}}};
const MOVERS=['rogue','mh7','beam200','beam7r','jcyw11'],WHEEL=['beam200','beam7r'];
const PAGE_COLORS=['#8bc9d0','#eac28a','#c99ae8','#7fc79a','#ee8f8f','#7da6f0','#f0b46b','#d8d8d8'];
// UI state. Engine state (show, runtime) is read back; nothing here is authoritative.
// build: the engine's code fingerprint from /api/session; reconnecting to a different one reloads the desk.
let show,runtime,schema,token,build,deskBuild,stage,toastTimer,rev=0;
let mode=store.get('mode','show'),pageId=store.get('page',null),standby=null,selected=[],group=null;
// The masters are the default pane under the stage (operator request 2026-11-28). A viewer from before then is moved to them once; after that their own choice is kept.
if(store.get('paneDefault','')!=='masters'){store.set('paneDefault','masters');store.set('bottomPane','masters')}
// Simple view (docs/QUICK-CUES.md): a per-viewer choice in the Show tab for pre-programmed shows: cue list first, quick cues
// in the middle, masters folded away, nothing for programming. Kept in browser storage, never in the show.
let simple=store.get('simple','0')==='1',mastersOpen=store.get('simpleMasters','0')==='1';const simpleOn=()=>simple&&mode==='show';
let railTab=store.get('railTab','pages'),pane=store.get('bottomPane','masters'),sceneKey='';
let fxMode=store.get('fxMode','preview'),ovTab='props',stageView=store.get('stageView','stage'),viewSource='live',selectionRevision=0,side='cues',progTab='look',editingEntry=null,ledOpen=false,positionMode='joystick',presetPool=store.get('presetPool','position'),joystickSpeed=.1,destroyJoystick=null,aligning=null,liveKey='';
const format=t=>`${Math.floor(t/60)}:${String(Math.floor(t%60)).padStart(2,'0')}`;
const hexOf=c=>'#'+c.map(x=>Math.round(x*255).toString(16).padStart(2,'0')).join('');
function fillIcons(root=document){for(const el of root.querySelectorAll('[data-icon]'))if(!el.firstElementChild||el.firstElementChild.tagName!=='svg')el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon))}
// Every toast also goes into the message log (☰ → Messages), so a failure that flashed by can still be read. Errors stay
// up longer and are red.
const messages=createMessageLog();
function toast(text,kind='info',action=null){if(!text)return;messages.push(text,kind);const t=$('#toast');t.textContent=text;if(action){const b=document.createElement('button');b.className='toast-action';b.textContent=action.label;b.onclick=()=>{t.hidden=true;action.run()};t.append(b)}t.classList.toggle('error',kind==='error');t.classList.toggle('has-action',!!action);t.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.hidden=true,action?8000:kind==='error'?8000:5000);paintMessages()}
// Show undo (show.undo / runtime.showUndo): one step back to before the last show edit; pressing it again redoes.
function showUndo(){const u=undoText(runtime?.showUndo?.label);if(!u)return toast('No show edit to undo.');quiet(command('show.undo',{}).then(()=>toast(u.redo?`Redone: ${u.words}.`:`Undone: ${u.words}.`,'info',{label:u.redo?'Undo':'Redo',run:showUndo})))}
const undoToast=text=>toast(text,'info',{label:'Undo',run:showUndo});
// Programmer undo (override.undo / runtime.programmerUndo): the last manual change, a whole slider drag or a Clear.
function programmerUndo(){if(!runtime?.programmerUndo?.available)return toast('Nothing to undo in the programmer.');quiet(command('override.undo',{}).then(()=>{toast(runtime?.blind?.enabled?'Undid the last blind change.':'Undid the last manual change.');drawSide()}))}
// A red dot on ☰ means an error arrived since the log was last opened.
let seenErrors=0;
function paintMessages(){const n=messages.errors(),b=$('[data-menu=messages] small');if(b)setText(b,n?`${n} error${n===1?'':'s'}`:'');$('#menuButton')?.classList.toggle('alert',n>seenErrors)}
function setText(el,value){if(el&&el.textContent!==value)el.textContent=value}
// timeout (ms) is for presses that must never hang: a master let-go waiting behind a stuck request would leave a flash on.
async function command(name,args={},{timeout,unblocked=false}={}){const ctl=timeout?new AbortController():null,timer=ctl&&setTimeout(()=>ctl.abort(),timeout);let way=null;try{const r=await fetch('/api/command',{method:'POST',headers:{'content-type':'application/json','x-lights-token':token},body:JSON.stringify({command:name,args}),...(ctl?{signal:ctl.signal}:{})});const v=await r.json();if(!r.ok){if(v.blocked&&!unblocked)way={...v.blocked,error:v.error};throw Error(v.error)}if(v.runtime){if(v.runtime.revision!==rev)await refresh().catch(()=>{});else paint(v.runtime)}return v}catch(e){if(way)return wayOut(name,args,way);const msg=e.name==='AbortError'?`The engine did not answer ${name} in time.`:e.message;toast(msg,'error');throw Error(msg)}finally{clearTimeout(timer)}}
// One pop-up for every refusal the operator can get past (error.blocked from the engine, 2026-11-29): it says why and offers
// the ways out (turn output off, do it with output on, unlock, save first, continue without saving, arm), then runs the
// command again, so the caller carries on as if it had worked. Cancel rejects quietly (an empty message, which toast ignores).
const WAY_TITLE={armed:'Output is on',locked:'The show is locked',unsaved:'Unsaved changes',disarmed:'Output is off',conflict:'Another StageLight is sending','cloud-ahead':'Newer version in the cloud'};
function wayOut(name,args,way){return new Promise((resolve,reject)=>{
 const again=(extra={})=>command(name,{...args,...extra}).then(resolve,reject),file=runtime?.showFile?.name,b=[];
 if(way.code==='armed'){if(way.override)b.push(['wayOverride','primary danger','Do it with output on',()=>again(way.override)]);b.push(['wayDisarm',way.override?'ghost-button danger':'primary danger','Turn output off and continue',()=>command('output.disarm',{},{unblocked:true}).then(()=>{toast('Output off. Arm again when you are ready.');return again()})])}
 if(way.code==='locked')b.push(['wayUnlock','primary danger','Unlock and continue',()=>command('performance.lock',{enabled:false},{unblocked:true}).then(()=>{toast('Performance lock off. Lock it again for the show.');return again()})]);
 if(way.code==='unsaved'){if(file)b.push(['waySave','primary','Save, then continue',()=>command('show.save',{},{unblocked:true}).then(()=>again())]);b.push(['wayDiscard',file?'ghost-button danger':'primary danger','Continue without saving',()=>again(way.override)])}
 if(way.code==='conflict')b.push(['wayTakeOver','primary danger','Take over',()=>again(way.override)]);
 if(way.code==='cloud-ahead')b.push(['wayPull','primary','Pull it first',()=>{reject(Error(''));return fbPull()}],['wayForce','ghost-button danger','Push anyway',()=>again(way.override)]);
 if(way.code==='disarmed')b.push(['wayArm','primary danger','Arm output…',()=>{reject(Error(''));armDialog()}]);
 const hint=way.code==='armed'?`Turning output off blacks out the rig.${way.override?' Doing it with output on changes what the rig receives right away.':''}`:way.code==='unsaved'?'A copy of the current show is kept in Settings → Show versions.':way.code==='cloud-ahead'?'Pull brings the other computer\'s version in (merging with your changes). Push anyway sends yours as the next version; theirs stays in the version list.':way.code==='locked'?'Playback, masters and output keep working while locked.':way.code==='conflict'?'Take over stops output on the other Mac without a blackout and arms this one straight away. Cancel leaves the other Mac sending and this one off.':'';
 dialog(WAY_TITLE[way.code]??'Not done',`<p>${esc(way.error)}</p>${hint?`<p class="hint">${esc(hint)}</p>`:''}<div class="dialog-actions"><button class="ghost-button" id="wayCancel">Cancel</button>${b.map(([id,cls,label])=>`<button id="${id}" class="${cls}">${esc(label)}</button>`).join('')}</div>`);
 let done=false;const quit=()=>{if(!done){done=true;reject(Error(''))}};
 $('#wayCancel').onclick=()=>{quit();$('#dialog').close()};$('#dialog').addEventListener('close',quit,{once:true});
 // The dialog closes after the way out unless what follows (armDialog, or the caller) has already put up another one.
 for(const [id,,,run] of b)$('#'+id).onclick=async()=>{done=true;$$('#dialogBody button').forEach(x=>x.disabled=true);try{await run()}catch{}if($('#'+id))$('#dialog').close()};
})}
const quiet=p=>p.catch(()=>{});
// One refresh at a time: frames that arrive while it loads do not start more (each would redraw the whole desk).
// A standby or open entry that is no longer on the page is dropped, so GO is never left disabled by a deleted cue.
let refreshing=null;
function refresh(){return refreshing??=(async()=>{try{const v=await fetch('/api/state').then(r=>r.json());show=v.show;runtime=v.runtime;rev=runtime.revision;if(!show.pages.some(p=>p.id===pageId))pageId=runtime.stack?.page??show.pages[0]?.id??null;const pg=page();if(standby&&!pg?.cues.some(e=>e.id===standby))standby=null;if(editingEntry&&!pg?.cues.some(e=>e.id===editingEntry))editingEntry=null;if(group&&group!=='all'&&!show.groups.some(g=>g.id===group))group=null;selected=selected.filter(id=>show.fixtures.some(f=>f.id===id));if(stage){stage.setFixtures(visibleFixtures(show));syncLedWall()}drawAll();paint(runtime)}finally{refreshing=null}})()}
function drawAll(){applySimple();drawPages();drawGroups();drawChips();drawMasters();applyPane();paintShortcutTitles();if(mode==='library'){if(libCue&&!show.cues.some(c=>c.id===libCue))libCue=null;$('#libraryView').innerHTML='';applyStageView()}drawSide();drawSelectionBar();drawLedTray();paintShowFile(runtime)}
// Fixture lookup indexed per show object: paint() asks for hundreds of fixtures ten times a second.
let fixtureIndex=null,fixtureIndexFor=null;const fixture=id=>{if(fixtureIndexFor!==show?.fixtures){fixtureIndexFor=show?.fixtures;fixtureIndex=new Map((show?.fixtures??[]).map(f=>[f.id,f]))}return fixtureIndex.get(id)};
// Styles cost layout and paint even when unchanged, so each live dot remembers what it last showed.
const paintDot=(el,dot,shown,intensity,glow,overridden)=>{const sig=shown+'|'+intensity.toFixed(3)+'|'+(overridden?1:0);if(el.dataset.sig===sig)return;el.dataset.sig=sig;dot.style.background=shown;dot.style.opacity=.25+.75*intensity;dot.style.boxShadow=intensity>.1?`0 0 ${glow}px ${shown}80`:'none';if(overridden!==undefined)el.classList.toggle('overridden',overridden)};
const page=()=>show.pages.find(p=>p.id===pageId);
const cueOf=entry=>show.cues.find(c=>c.id===entry?.cue);
const entryName=e=>e?.label??cueOf(e)?.name??e?.cue??'—';
const mediaList=()=>[...(schema?.media??[]),...(show?.media??[])];
const progFrames=r=>r.blind?.enabled&&r.previewFrames?r.previewFrames:r.frames,progOverrides=r=>r.blind?.enabled?r.blind.overrides:r.overrides;
function current(){return progFrames(runtime).find(f=>f.id===selected[0])??{color:[1,1,1],intensity:0,pan:.5,tilt:.5,zoom:.5,focus:.5,frost:0,gobo:0,prism:0}}
function ensureStageView(){if(stage?.mode==='reference'){stage.setView('front');$$('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view==='front'))}}

// ── Mode ──
function setMode(m){if(m==='library'&&mode!=='library')libPeek=false;mode=m;store.set('mode',m);document.body.dataset.mode=m;applySimple();$$('.mode-switch [data-mode]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.mode===m)));if(m==='show'&&side==='program')side=selected.length?'override':'cues';if(m==='build'&&side==='override')side='program';cancelAlignment();drawAll();applyStageView();paint(runtime)}

// ── Simple view (docs/QUICK-CUES.md) ──
const controllerViewer=createControllerViewer({command,esc,getShow:()=>show});
const quick=createQuickCues({$,$$,esc,command,quiet,toast,dialog,confirmDialog,getShow:()=>show,getRuntime:()=>runtime,fillIcons});
function applySimple(){const on=simpleOn();document.body.classList.toggle('simple',on);$$('#viewSwitch [data-simple]').forEach(b=>b.setAttribute('aria-selected',String((b.dataset.simple==='1')===simple)));const qp=$('#quickPanel');if(qp){qp.hidden=!on;if(on&&show)quick.draw()}}
function setSimple(v){simple=v;store.set('simple',v?'1':'0');if(v&&side==='override')side='cues';drawAll();applyStageView();paint(runtime)}
// LIVE and NEXT, large, over the cue list. NEXT says whether it fires by itself (the live entry auto-follows) or waits for GO.
function simpleHero(){return `<div class="sv-hero"><div class="sv-slot live" id="svLive"><label>● LIVE</label><strong id="svLiveName">—</strong><div class="sv-bar"><i id="svLiveBar"></i></div><small id="svLiveTime"></small></div><div class="sv-slot next"><label>NEXT</label><strong id="svNextName">—</strong><span id="svNextFollow" class="sv-follow" hidden><i class="sv-ring"></i><span></span></span><small id="svNextMeta"></small></div></div>`}
function paintSimpleHero(r,p,stack,onPage,next,autoNext){
 if(!$('#svLive'))return;const pb=r.playback;
 setText($('#svLiveName'),$('#nowName').textContent);$('#svLiveBar').style.width=pb?Math.min(100,pb.elapsed/pb.duration*100)+'%':'0';
 setText($('#svLiveTime'),pb?(r.transition?`Fading in · ${(r.transition.duration*(1-r.transition.progress)).toFixed(1)} s`:cueTime(pb)+(pb.paused?' · paused':'')):'Nothing running');
 setText($('#svNextName'),next?entryName(next):onPage?'End of list':'—');
 const f=$('#svNextFollow'),state=!next?'':autoNext?'auto':'manual';f.hidden=!next;if(f.dataset.state!==state){f.dataset.state=state;f.className='sv-follow '+state}
 if(autoNext){const w=stack.follow.wait;f.style.setProperty('--k',String(w>0?Math.min(1,1-stack.follow.remaining/w):1));setText(f.lastChild,`AUTO · fires in ${format(Math.ceil(stack.follow.remaining))}`)}
 else if(next)setText(f.lastChild,'MANUAL · waits for GO');
 setText($('#svNextMeta'),next?(next.note?`Note: ${next.note} · `:'')+(next.fade>0?`Fade ${fmtSeconds(next.fade)}`:'Cut')+(next.follow==='auto'?' · then the cue after it follows automatically':''):'');
}
// In Simple view the masters fold into one bar under the quick cues; open it for a house-light fader.
function paintMastersFold(){const b=$('#mastersFold');if(!b)return;const on=simpleOn();b.hidden=!on;if(!on||!show)return;const used=slots().filter(m=>m.cue);b.setAttribute('aria-expanded',String(mastersOpen));b.classList.toggle('open',mastersOpen);
 b.innerHTML=`${icon('right')}<strong>Masters</strong><small>${used.length} in use</small><span class="peek">${mastersOpen?'Click to fold them away':used.slice(0,6).map(m=>esc(slotName(m))).join(' · ')}</span>`}

// ── Pages rail ──
function drawPages(){
 pagesRunKey=null;drawRailTabs();if(railTab==='scenes')return drawScenes();
 // Page groups (docs/PAGE-GROUPS.md), like LiveStage's scene groups: a group header, then its pages unless it is folded.
 const tile=p=>`<button class="page-tile ${p.id===pageId?'selected':''}" data-page="${esc(p.id)}" style="--page:${esc(p.color??'#8bc9d0')}"><i></i><span><strong>${esc(p.name)}</strong><small>${p.cues.length} cue${p.cues.length===1?'':'s'}</small></span><b class="live-dot" title="Running"></b></button>`;
 const rows=[];for(const p of show.pages){const last=rows.at(-1);if(p.group&&last?.group===p.group)last.pages.push(p);else rows.push(p.group?{group:p.group,pages:[p]}:{page:p})}
 $('#pageList').innerHTML=rows.map(r=>{if(r.page)return tile(r.page);const g=pageGroup(r.group);if(!g)return r.pages.map(tile).join('');const folded=groupFolded(g),sel=r.pages.some(p=>p.id===pageId);
  return `<div class="page-group ${folded?'folded':''} ${sel?'has-selected':''}" data-pgroup="${esc(g.id)}" style="--page:${esc(g.color??'#8bc9d0')}"><button class="page-group-head" data-pgroup-head="${esc(g.id)}" aria-expanded="${!folded}" title="Click to ${folded?'unfold':'fold'} · right-click for the group"><span class="caret" data-icon="chevron"></span><span><strong>${esc(g.name)}</strong><small>${r.pages.length} page${r.pages.length===1?'':'s'}${g.flow?' · GO flows on':''}</small></span><b class="live-dot" title="Running"></b></button><div class="page-group-body">${folded?'':r.pages.map(tile).join('')}</div></div>`}).join('')||`<p class="empty">No pages yet.${mode==='build'?'':' Switch to Build to create one.'}</p>`;
 fillIcons($('#pageList'));
 $$('[data-pgroup-head]').forEach(b=>{const id=b.dataset.pgroupHead;b.onclick=()=>{foldGroup(id,!groupFolded(pageGroup(id)));drawPages();paint(runtime)};onMenu(b,(x,y)=>openPageGroupMenu(id,x,y));
  if(mode==='build'){b.ondragover=e=>{if(!e.dataTransfer.types.includes('text/x-stagelight-page'))return;e.preventDefault();b.classList.add('drop-into')};b.ondragleave=()=>b.classList.remove('drop-into');
   b.ondrop=e=>{b.classList.remove('drop-into');const pid=e.dataTransfer.getData('text/x-stagelight-page');if(!pid)return;e.preventDefault();quiet(command('page.group',{pages:[pid],group:id}))}}});
 $$('[data-page]').forEach(b=>b.onclick=()=>{pageId=b.dataset.page;store.set('page',pageId);standby=null;editingEntry=null;if(mode==='build')side='cues';else if(side!=='override')side='cues';drawPages();drawSide();paint(runtime)});
 $$('[data-page]').forEach(b=>{onMenu(b,(x,y)=>openPageMenu(b.dataset.page,x,y));b.ondblclick=()=>{const p=show.pages.find(p=>p.id===b.dataset.page);if(p)renamePage(p)}});
 if(mode==='build')$$('[data-page]').forEach(b=>{b.draggable=true;b.ondragstart=e=>{e.dataTransfer.setData('text/x-stagelight-page',b.dataset.page);e.dataTransfer.effectAllowed='move';b.classList.add('dragging')};b.ondragend=()=>{b.classList.remove('dragging');$$('.page-tile.drop-before,.page-tile.drop-after').forEach(t=>t.classList.remove('drop-before','drop-after'))};
  b.ondragover=e=>{if(!e.dataTransfer.types.includes('text/x-stagelight-page'))return;e.preventDefault();const r=b.getBoundingClientRect(),after=e.clientY>r.top+r.height/2;b.classList.toggle('drop-after',after);b.classList.toggle('drop-before',!after)};
  b.ondragleave=()=>b.classList.remove('drop-before','drop-after');
  b.ondrop=e=>{const id=e.dataTransfer.getData('text/x-stagelight-page'),after=b.classList.contains('drop-after');b.classList.remove('drop-before','drop-after');if(!id||id===b.dataset.page)return;e.preventDefault();movePage(id,after?{after:b.dataset.page}:{before:b.dataset.page})}});
 if(mode==='build'){$('#pageList').insertAdjacentHTML('beforeend',`<button class="page-tile new-page-tile" id="newPageTile"><span data-icon="plus"></span><span>New page</span></button>`);fillIcons($('#pageList'));$('#newPageTile').onclick=newPage}
 $('#pageList').oncontextmenu=e=>{if(e.target.closest('[data-page],[data-scene]'))return;e.preventDefault();$('#ctxMenu').innerHTML=ctxItem('new','plus','New page');showCtxMenu(e.clientX,e.clientY);runCtx({new:newPage})};
}

function drawRailTabs(){$$('[data-rail]').forEach(b=>{const on=b.dataset.rail===railTab;b.classList.toggle('active',on);b.setAttribute('aria-selected',String(on))});$('#newPage').style.display=railTab==='pages'?'':'none'}
// Scenes (docs/MASTERS-AND-SCENES.md): a saved look that stays on underneath every cue (scene.go / scene.release, the
// same commands agents use). Stopping or releasing the last cue fades back to it. Right-click a scene to edit it.
function drawScenes(){
 const active=runtime?.scene?.id??'';sceneKey=active;
 $('#pageList').innerHTML=show.scenes.map(sc=>`<div class="page-tile scene-tile ${sc.id===active?'selected running':''}" role="button" tabindex="0" data-scene="${esc(sc.id)}" style="--page:${esc(sc.color??'#eac28a')}" title="${sc.id===active?'Active: on underneath every cue · right-click to edit':'Click to make this the scene underneath every cue · right-click to edit'}"><i></i><span><strong>${esc(sc.name)}</strong><small>${sc.id===active?'Active scene':sc.look.length+' fixtures'}</small></span>${sc.id===active?`<button class="round-button small" data-scene-release title="Release the scene" aria-label="Release ${esc(sc.name)}" data-icon="close"></button>`:''}</div>`).join('')
  +`<button class="add-button scene-add" id="sceneCapture"><span data-icon="record"></span>Save look as scene</button>`+(show.scenes.length?'':'<p class="empty">A scene is a look that stays on underneath every cue. Stop the cues and the rig fades back to it instead of going dark.</p>');
 fillIcons($('#pageList'));
 $$('[data-scene]').forEach(t=>{const id=t.dataset.scene;t.onclick=e=>{if(!e.target.closest('[data-scene-release]')&&runtime.scene?.id!==id)quiet(command('scene.go',{id}))};t.onkeydown=e=>{if(e.key==='Enter')t.click()};t.oncontextmenu=e=>{e.preventDefault();openSceneMenu(id,e.clientX,e.clientY)}});
 $$('[data-scene-release]').forEach(b=>b.onclick=()=>quiet(command('scene.release',{})));
 $('#sceneCapture').onclick=()=>sceneDialog(null);
}
function sceneDialog(sc){
 let color=sc?.color??PAGE_COLORS[(show.scenes.length+1)%PAGE_COLORS.length];
 dialog(sc?'Edit scene':'Save look as scene',`${sc?'':`<p class="hint">${runtime.blind?.enabled?'Saves the <strong>blind</strong> look (not what is live)':'Saves every patched fixture as it looks right now'}: colours, beams and positions. Click it in Scenes to make it active; it then stays on underneath every cue.</p>`}<label class="mini"><span>Name</span><input id="sceneName" type="text" maxlength="100" value="${esc(sc?.name??'')}" placeholder="e.g. Warm base"></label><div class="page-colors">${PAGE_COLORS.map(c=>`<button class="dot ${c===color?'active':''}" data-scene-color="${c}" style="background:${c}" aria-label="Scene colour"></button>`).join('')}</div><div class="dialog-actions"><button id="sceneSave" class="primary"><span data-icon="${sc?'save':'record'}"></span>${sc?'Save':'Save scene'}</button></div>`);
 $('#sceneName').focus();$$('[data-scene-color]').forEach(b=>b.onclick=()=>{color=b.dataset.sceneColor;$$('[data-scene-color]').forEach(x=>x.classList.toggle('active',x===b))});
 $('#sceneSave').onclick=async()=>{const name=$('#sceneName').value.trim();if(!name)return toast('Name the scene first.');try{if(sc)await command('scene.save',{scene:{...structuredClone(sc),name,color}});else{await command('scene.capture',{id:uid('scene'),name,color});railTab='scenes';store.set('railTab',railTab);drawPages()}$('#dialog').close();toast(sc?'Scene saved.':`Scene “${name}” saved. Click it to put it underneath every cue.`)}catch{}};
}
function openSceneMenu(id,x,y){
 const sc=show.scenes.find(s=>s.id===id),active=runtime.scene?.id===id,item=(act,ic,label,danger=false)=>`<button role="menuitem" data-ctx="${act}" class="${danger?'danger':''}"><span data-icon="${ic}"></span>${label}</button>`;
 $('#ctxMenu').innerHTML=`<div class="ctx-title">${esc(sc.name)}</div>`+(active?item('release','close','Release scene'):item('go','scene','Make it the active scene'))+item('update','record','Update from the current look')+item('edit','edit','Rename or recolour…')+'<hr>'+item('delete','trash','Delete scene',true);
 showCtxMenu(x,y);
 const run={go:()=>quiet(command('scene.go',{id})),release:()=>quiet(command('scene.release',{})),update:()=>quiet(command('scene.capture',{id,name:sc.name}).then(()=>toast(`“${sc.name}” updated from the current look.`))),edit:()=>sceneDialog(sc),
  delete:()=>confirmDialog(`Delete “${sc.name}”?`,active?'It is the active scene, so the rig fades out of it first. Cues are unchanged.':'The scene is removed. Cues are unchanged.','Delete scene',()=>command('scene.delete',{id}).then(()=>undoToast(`Deleted scene “${sc.name}”.`)))};
 $$('[data-ctx]').forEach(b=>b.onclick=()=>{closeMenu();run[b.dataset.ctx]()});
}

// ── Groups & selection ──
const GROUP_ORDER=['movers','backlights','rogues','mh7s','audience','grid','rear-heads'];
function sortedGroups(){return [...show.groups].sort((a,b)=>{const ia=GROUP_ORDER.indexOf(a.id),ib=GROUP_ORDER.indexOf(b.id);return (ia<0?99:ia)-(ib<0?99:ib)})}
// Parent groups (docs/GROUPS.md): pills and cards show top-level groups; a parent opens to show its child groups.
// Which parents are open is a per-viewer convenience in browser storage.
const parentOf=id=>show.groups.find(g=>g.children?.includes(id)),childGroups=g=>(g.children??[]).map(c=>show.groups.find(x=>x.id===c)).filter(Boolean);
let openGroups=new Set((store.get('openGroups','')||'').split(',').filter(Boolean)),gridParent=store.get('gridParent','')||null;
const toggleOpen=id=>{openGroups.has(id)?openGroups.delete(id):openGroups.add(id);store.set('openGroups',[...openGroups].join(','));drawGroups()};
function idsForGroup(id=group){return id?.startsWith?.('fx:')?[id.slice(3)]:id==='all'?show.fixtures.filter(f=>f.enabled).map(f=>f.id):show.groups.find(g=>g.id===id)?.fixtures??[]}
// Show mode can swap the 3D stage for big group tiles; the visualizer is fully paused while hidden. Library mode puts
// the cue library in the stage's place until a cue is previewed (libPeek), which shows the stage again.
function applyStageView(){
 const lib=mode==='library'&&!libPeek;document.body.classList.toggle('lib-view',lib);$('#libraryView').hidden=!lib;$('#libBack').hidden=!(mode==='library'&&libPeek);if(lib)drawLibraryView();
 const grid=!lib&&(stageView==='groups'||visOut());document.body.classList.toggle('vis-out',visOut());
 const pop=$('#popoutButton');if(pop){pop.classList.toggle('active',visOut());pop.title=visOut()?'Bring the visualizer back into this window':'Pop out the visualizer into its own window (drag it to another screen)';pop.innerHTML=icon(visOut()?'dock':'popout')}document.body.classList.toggle('grid-view',grid);$('#groupGrid').hidden=!grid;
 $$('[data-stage-view]').forEach(b=>b.classList.toggle('active',b.dataset.stageView===(grid?'groups':'stage')));stage?.setPaused(grid||lib||simpleOn());if(grid)drawGroupGrid();
}
// ── Visualizer pop-out: a second window (another screen) runs its own 3D stage from the same engine stream ──
let visWin=null,visSource='';
function visOut(){try{return !!visWin&&!visWin.closed}catch{return false}}
function popOutVisualizer(){
 if(visOut()){try{visWin.close()}catch{}return dockVisualizer()}
 visWin=window.open('/visualizer.html','stagelight-visualizer','popup,width=1280,height=760');
 if(!visWin)return toast('The visualizer window was blocked. Allow pop-ups for this page.');
 visSource='';applyStageView();toast('Visualizer popped out. Drag its window to the other screen.');
}
function dockVisualizer(){visWin=null;visSource='';applyStageView()}
// Tell the pop-out which frames this window is looking at (live, or preview/blind) whenever that changes.
function syncPopout(){if(!visOut()||visSource===viewSource)return;visSource=viewSource;try{visWin.postMessage({type:'view-source',source:viewSource},location.origin)}catch{}}
window.addEventListener('message',e=>{
 if(e.origin!==location.origin)return;const type=e.data?.type;
 if(type==='visualizer-hello'){if(e.source!==visWin){visWin=e.source;applyStageView()}visSource=''}
 else if(type==='visualizer-closed'&&e.source===visWin)dockVisualizer();
});
setInterval(()=>{if(visWin&&!visOut())dockVisualizer()},1000);
// Park (docs/PARK.md): which of a group's fixtures are held.
const parkedSet=()=>new Set((show?.parked??[]).map(p=>p.id)),parkedAll=g=>{const p=parkedSet();return g.fixtures.length>0&&g.fixtures.every(id=>p.has(id))},parkedSome=g=>{const p=parkedSet();return g.fixtures.some(id=>p.has(id))};
function drawGroupGrid(){
 if(!show||$('#groupGrid').hidden)return;const parked=parkedSet();if(gridParent&&!show.groups.some(g=>g.id===gridParent))gridParent=null;const inside=gridParent&&show.groups.find(g=>g.id===gridParent);
 // An opened plain group shows one tile per fixture (operator 2026-12-14: select one fixture inside a group).
 const tiles=inside?[inside,...(inside.children?childGroups(inside):inside.fixtures.filter(id=>fixture(id)).map(id=>({id:'fx:'+id,fx:id,name:fixture(id).name,fixtures:[id]})))]:[{id:'all',name:'Every patched fixture',fixtures:show.fixtures.filter(f=>f.enabled).map(f=>f.id)},...sortedGroups().filter(g=>!parentOf(g.id))];
 const crumbs=[];for(let p=inside;p;p=parentOf(p.id))crumbs.unshift(p);
 $('#groupGrid').innerHTML=`${inside?`<nav class="grid-crumbs"><button data-grid-up="">${icon('chevron-left')}All groups</button>${crumbs.map(p=>`<span>›</span><button data-grid-up="${esc(p.id)}" ${p===inside?'class="here"':''}>${esc(p.name)}</button>`).join('')}</nav>`:''}<div class="tile-grid">${tiles.map(g=>`<button class="group-tile ${g.fx?(selected.length===1&&selected[0]===g.fx?'active':selected.includes(g.fx)?'picked':''):g.id===group?'active':g.id!=='all'&&!group&&g.fixtures.length&&g.fixtures.every(x=>selected.includes(x))?'picked':''} ${g.color?'tinted':''}" data-tile="${esc(g.id)}" ${g.color?`style="--g:${esc(g.color)}"`:''} title="Click to select · Shift-click to add or take out"><div class="tile-head"><strong>${esc(g.fx?g.fx:g.id==='all'?'All':g===inside?'All '+shortGroup(g).toLowerCase():inside?childLabel(g,inside):shortGroup(g))}</strong><span>${g.fixtures.length}</span></div>${g.children&&g!==inside?`<span role="button" tabindex="0" class="tile-open" data-tile-open="${esc(g.id)}" title="Open: its ${g.children.length} groups">${icon('group')}${g.children.length} groups ${icon('chevron-right')}</span>`:!g.fx&&g.id!=='all'&&g!==inside&&g.fixtures.length>1?`<span role="button" tabindex="0" class="tile-open" data-tile-open="${esc(g.id)}" title="Open: pick its fixtures one by one">${icon('list')}${g.fixtures.length} fixtures ${icon('chevron-right')}</span>`:''}<small>${esc(g.name)}</small><div class="tile-dots">${g.fixtures.slice(0,32).map(id=>`<i data-tile-dot="${esc(id)}" ${parked.has(id)?'class="parked"':''}></i>`).join('')}${g.fixtures.length>32?`<em>+${g.fixtures.length-32}</em>`:''}</div><div class="tile-foot"><div class="tile-level"><i data-tile-level="${esc(g.id)}"></i></div><b data-tile-pct="${esc(g.id)}">0%</b>${g.id==='all'||g.fx?'':`<span role="button" tabindex="0" class="tile-kill" data-tile-kill="${esc(g.id)}" title="Kill: turns this group off over every cue, scene and master until you press it again">Kill</span>`}</div></button>`).join('')}<button class="group-tile new-tile" id="newGroupTile"><span>${icon('plus')}</span><strong>New group</strong><small>${selected.length?`From the ${selected.length} selected, or pick fixtures`:'Pick fixtures'}</small></button></div>`;
 $$('[data-tile-open]').forEach(b=>b.onclick=e=>{e.stopPropagation();gridParent=b.dataset.tileOpen;store.set('gridParent',gridParent);drawGroupGrid()});
 $$('[data-grid-up]').forEach(b=>b.onclick=e=>{e.stopPropagation();gridParent=b.dataset.gridUp||null;store.set('gridParent',gridParent??'');drawGroupGrid()});
 $('#newGroupTile').onclick=()=>groupEditor(null);$$('[data-tile]').forEach(b=>{if(!b.dataset.tile.startsWith('fx:'))bindGroupMenu(b,b.dataset.tile)});
 $$('[data-tile-kill]').forEach(b=>b.onclick=e=>{e.stopPropagation();const g=show.groups.find(x=>x.id===b.dataset.tileKill);quiet(command('kill.set',{group:g.id}).then(r=>{paintKills();toast(r.created.killed?`${shortGroup(g)} killed: off over everything until you press Kill again.`:`${shortGroup(g)} is back.`)}))});
 paintKills();
 $$('[data-tile]').forEach(b=>b.onclick=e=>{if(b.dataset.longPress){delete b.dataset.longPress;return}const id=b.dataset.tile;if(id.startsWith('fx:')){const f=id.slice(3),ids=e.shiftKey?(selected.includes(f)?selected.filter(x=>x!==f):[...selected,f]):[f];applySelection(ids,group);quiet(command('selection.set',{ids}));return drawGroupGrid()}if(!e.shiftKey)return selectGroup(id);
  // Shift-click adds a group's fixtures to the selection, or takes them out when they are all in already (operator 2026-12-14).
  const add=idsForGroup(id),all=add.length&&add.every(x=>selected.includes(x)),ids=all?selected.filter(x=>!add.includes(x)):[...new Set([...selected,...add])];applySelection(ids);quiet(command('selection.set',{ids}));drawGroupGrid()});
 liveKey='';paint(runtime);
}
// Killed groups: their tile turns red and its Kill button reads Killed (runtime.kills, from the desk, APC40 or MCP).
function paintKills(){const on=new Set((runtime?.kills??[]).filter(k=>k.group).map(k=>k.group));for(const el of $$('[data-group]'))if(el.classList.contains('killed')!==on.has(el.dataset.group))el.classList.toggle('killed',on.has(el.dataset.group));for(const el of $$('[data-tile-kill]')){const k=on.has(el.dataset.tileKill);if(el.classList.contains('on')===k)continue;el.classList.toggle('on',k);el.closest('.group-tile')?.classList.toggle('killed',k);setText(el,k?'Killed':'Kill')}}
function paintGroupGrid(frames){
 paintKills();
 const byId=new Map(frames.map(f=>[f.id,f]));
 for(const el of $$('[data-tile-dot]')){const f=byId.get(el.dataset.tileDot);if(!f)continue;const fx=fixture(f.id),shown=hexOf(outputRGB(fx?.profile,f.color,f.white,fx,f)),sig=shown+'|'+f.intensity.toFixed(3);if(el.dataset.sig===sig)continue;el.dataset.sig=sig;el.style.background=f.intensity>.01?shown:'';el.style.opacity=.35+.65*f.intensity;el.style.boxShadow=f.intensity>.1?`0 0 8px ${shown}90`:'none'}
 for(const el of $$('[data-tile-level]')){const id=el.dataset.tileLevel,ids=idsForGroup(id).filter(x=>fixture(x)?.enabled),avg=ids.length?ids.reduce((n,x)=>n+(byId.get(x)?.intensity??0),0)/ids.length:0,pct=Math.round(avg*100)+'%';if(el.dataset.pct===pct)continue;el.dataset.pct=pct;el.style.width=pct;setText($(`[data-tile-pct="${CSS.escape(id)}"]`),pct)}
}
function drawGroups(){
 // A selected child keeps its parents open, so the active pill is always visible.
 for(let p=group&&parentOf(group);p;p=parentOf(p.id))openGroups.add(p.id);
 const pill=(g,depth,up)=>{const kids=childGroups(g),open=kids.length&&openGroups.has(g.id);return `<button class="pill ${g.id===group?'active':''} ${g.color?'tinted':''} ${depth?'child':''} ${kids.length?'parent':''}" data-group="${esc(g.id)}" title="${esc(g.name)}${kids.length?` · ${kids.length} groups inside`:''}" ${g.color?`style="--g:${esc(g.color)}"`:''}>${esc(up?childLabel(g,up):shortGroup(g))}<span>${g.fixtures.length}</span>${kids.length?`<i class="pill-open ${open?'open':''}" data-open-group="${esc(g.id)}" role="button" aria-label="${open?'Close':'Open'} ${esc(g.name)}" title="${open?'Close':'Open'}: its groups">${icon('chevron-right')}</i>`:''}</button>${open?`<span class="pill-children">${kids.map(k=>pill(k,depth+1,g)).join('')}</span>`:''}`};
 const pills=sortedGroups().filter(g=>!parentOf(g.id)).map(g=>pill(g,0)).join('');
 $('#groupPills').innerHTML=`<button class="pill ${group==='all'?'active':''}" data-group="all"><span class="pill-icon" data-icon="group"></span>All</button>${pills}<button class="pill ghost build-only" id="groupsManage" title="New group" data-icon="plus"></button>`;
 fillIcons($('#groupPills'));paintKills();applyDrawer();drawGroupGrid();$$('[data-open-group]').forEach(i=>i.onclick=e=>{e.stopPropagation();toggleOpen(i.dataset.openGroup)});$$('[data-group]').forEach(b=>{b.onclick=()=>{if(b.dataset.longPress){delete b.dataset.longPress;return}selectGroup(b.dataset.group)};bindGroupMenu(b,b.dataset.group)});$('#groupsManage').onclick=()=>groupEditor(null);
}
// The group pills and the LED wall sit in a drawer over the stage, closed by default to keep the view clean. Closed, its
// button names the selected group. Open or closed is a per-viewer convenience in browser storage.
let drawerOpen=store.get('pillDrawer','closed')==='open';
function applyDrawer(){
 const g=group&&(group==='all'?{name:'All'}:show.groups.find(x=>x.id===group)),b=$('#pillToggle');$('#pillDrawer').classList.toggle('open',drawerOpen);
 b.setAttribute('aria-expanded',String(drawerOpen));b.title=drawerOpen?'Hide the groups and LED wall':'Show the groups and LED wall';
 b.classList.toggle('active',!drawerOpen&&!!g);setText(b.querySelector('.drawer-label'),drawerOpen?'Groups':g?(g.id?shortGroup(g):g.name):'Groups');
}
// Inside an open parent, a child is named by what tells it apart: "House lights · row 2 (provisional)" under
// House lights reads "Row 2".
const childLabel=(g,p)=>{const parts=g.name.split('·').map(x=>x.trim()).filter(Boolean),rest=parts.length>1&&parts[0].toLowerCase()===shortGroup(p).toLowerCase()?parts.slice(1).join(' · '):g.name;const t=rest.replace(/\s*\((provisional|location unknown)\)/i,'');return t.charAt(0).toUpperCase()+t.slice(1)};
const shortGroup=g=>({movers:'Movers',rogues:'Beams',mh7s:'MH7s',backlights:'Backlights',audience:'Audience',grid:'Grid','rear-heads':'Rear heads'}[g.id]??g.name.split('·')[0].trim());
// Selection lives in the engine so agents (selection.set/group) and the UI stay in step.
function applySelection(ids,context){cancelAlignment();group=context??null;const next=ids.filter(id=>fixture(id)),changed=next.length!==selected.length||next.some(id=>!selected.includes(id));selected=next;afterSelection(changed)}
// A click on a group always opens its properties (operator request 2026-12-17): before, clicking the group already selected
// counted as no change, so only the small Override button showed, and Show mode reopened whichever tab was used last.
function selectGroup(id){applySelection(idsForGroup(id),id);quiet(command('selection.group',{group:id}));if(!selected.length||mode==='library')return;if(mode==='show'){side='override';ovTab='props'}else{if(side!=='program')progTab='look';side='program'}drawSelectionBar();drawSide()}
function selectFixture(id,event={}){
 cancelAlignment();if(!fixture(id)){if(id==null&&!event.shiftKey&&(selected.length||group)){applySelection([]);quiet(command('selection.set',{ids:[]}))}return}
 const ids=event.shiftKey?(selected.includes(id)?selected.filter(x=>x!==id):[...selected,id]):[id],context=group&&idsForGroup().includes(id)?group:undefined;
 applySelection(ids,context);quiet(command('selection.set',{ids,...(context?{group:context}:{})}));
}
// A new selection opens its settings in the right panel (Show and Build); clearing it returns to the cue list.
// Engine echoes of an unchanged selection leave the panel alone, so “back to cues” sticks.
function afterSelection(changed=true){
 if(selected.length){if(changed)side=mode==='show'?'override':'program'}else if(side!=='cues')side='cues';
 stage?.select(selected);drawGroups();drawChips();drawSelectionBar();drawSide();
}
// The fixture buttons under the stage list the chosen group (plus any extra picks); with no group they list only what
// is selected, and with nothing selected the strip closes.
function drawChips(){
 const ids=group?[...new Set([...idsForGroup(),...selected])]:selected;$('.fixture-strip').classList.toggle('empty',!ids.length);
 $('#fixtureChips').innerHTML=ids.map(id=>`<button class="fixture-chip ${selected.includes(id)?'active':''}" data-fixture="${esc(id)}" aria-pressed="${selected.includes(id)}" title="${esc(fixture(id)?.name)}"><i></i>${esc(id)}</button>`).join('');
 $$('[data-fixture]').forEach(b=>b.onclick=e=>selectFixture(b.dataset.fixture,e));
}
function selectionTitle(){if(!selected.length)return 'Nothing selected';if(selected.length===1){const f=fixture(selected[0]);return f?(f.colorSlots?.length?f.name.replace(' · color slots pending',''):f.name):selected[0]}const g=show.groups.find(g=>g.id===group);return g&&g.fixtures.length===selected.length?g.name:`${selected.length} fixtures`}
function drawSelectionBar(){
 const bar=$('#selectionBar');bar.hidden=!selected.length;if(!selected.length)return;
 const action=mode==='show'&&side!=='override'?`<button id="selOverride" class="chip-button accent"><span data-icon="sliders"></span>Override</button>`:'';
 bar.innerHTML=`<span class="sel-count">${selected.length}</span><span class="sel-name">${esc(selectionTitle())}</span>${action}<button id="selClear" class="round-button small" aria-label="Clear selection" data-icon="close"></button>`;fillIcons(bar);
 if($('#selOverride'))$('#selOverride').onclick=()=>{side='override';drawSide()};
 $('#selClear').onclick=()=>{applySelection([]);quiet(command('selection.set',{ids:[]}))};
}
// Groups: right-click (or long-press) any group tile or pill for edits; the editor creates and edits members.
// Everything goes through group.save / group.edit / group.delete, the same commands agents use.
function openGroupMenu(id,x,y){
 const g=show.groups.find(g=>g.id===id),sel=selected.length,item=(act,ic,label,dis=false,danger=false)=>`<button role="menuitem" data-ctx="${act}" ${dis?'disabled':''} class="${danger?'danger':''}"><span data-icon="${ic}"></span>${label}</button>`;
 const inGroup=g?selected.filter(x=>g.fixtures.includes(x)).length:0,finding=!!runtime?.find?.active&&selected.length>0,members={fixtures:finding?selected:idsForGroup(id)},pAll=parkedAll(members),pSome=parkedSome(members),findOn=runtime?.find?.active&&(runtime.find.group??'all')===id;
 $('#ctxMenu').innerHTML=`<div class="ctx-title">${esc(g?g.name:'All fixtures')}</div>`+(g?item('kill','close',runtime?.kills?.some(k=>k.group===id)?'Bring back (unkill)':'Kill · off over everything',false,!runtime?.kills?.some(k=>k.group===id))+'<hr>':'')+item('select','target','Select')+item('add-select','plus','Add to selection')+'<hr>'+item('find','search',findOn?'Stop finding':'Find · one at a time (← →)')+(finding?item('park','lock',`${pAll?'Unpark':'Park'} selected · ${selected.length===1?esc(selected[0]):selected.length+' fixtures'}`):item('park','lock',pAll?'Unpark':pSome?'Park all (some parked)':'Park · hold this look'))+(g?item('color','palette','Change color…')+item('limit','sliders',limitOf(id)?`Intensity limit · ${Math.round(limitOf(id)*100)}%…`:'Limit intensity…'):'')+(g?item('copylook','copy',sel?`Copy look from selection · ${sel} → ${esc(g.name)}`:'Copy look from selection (select fixtures first)',!sel):'')+'<hr>'+
  (g?(g.children?item('open','chevron-right',openGroups.has(id)?'Close · hide its groups':`Open · its ${g.children.length} groups`):'')+item('nest','group',parentOf(id)?`Move to another group… (in ${esc(parentOf(id).name)})`:'Move into a group…')+(parentOf(id)?item('unnest','close',`Take out of ${esc(parentOf(id).name)}`):'')+item('parent','plus','New parent group with this…')+'<hr>'+
   (g.children?'':item('add','plus',`Add ${sel} selected to group`,!sel||inGroup===sel)+item('remove','close',`Remove ${inGroup} selected from group`,!inGroup||inGroup===g.fixtures.length))+item('replace','group',`Set group to the ${sel} selected`,!sel)+'<hr>'+item('rename','edit','Rename…')+item('edit','sliders','Edit fixtures…')+'<hr>'+item('delete','trash','Delete group',false,true)+item('purge','trash',`Remove its ${g.fixtures.length} fixtures from the show…`,false,true)
   :item('new','plus',`New group from ${sel} selected`,!sel));
 showCtxMenu(x,y);
 const run={open:()=>toggleOpen(id),nest:()=>nestDialog(g),unnest:()=>quiet(command('group.nest',{id})),parent:()=>newParentDialog(g),
  find:()=>quiet(command(findOn?'find.stop':'find.start',findOn?{}:{group:id})),park:()=>{const who=finding?(selected.length===1?'fixture '+selected[0]:selected.length+' fixtures'):g?g.name:'all fixtures';quiet(command('park.set',finding?{ids:selected,parked:!pAll}:{group:id,parked:!pAll}).then(()=>toast(pAll?`Unparked ${who}.`:`Parked ${who}: it holds this look over every cue.`)))},color:()=>groupColor(g),limit:()=>groupLimit(g),copylook:()=>quiet(command('look.copy',{from:{ids:selected},to:{group:id}}).then(r=>{const n=x=>Array.isArray(x)?x.length:x??0,c=n(r.created?.copied),k=n(r.created?.skipped);toast(`Copied the look onto ${c} fixture${c===1?'':'s'} of ${g.name}${k?` · ${k} skipped (no matching parts)`:''}. It is in the programmer: Save or Clear.`)})),kill:()=>quiet(command('kill.set',{group:id}).then(r=>toast(r.created.killed?`${g.name} killed: off over every cue until you bring it back.`:`${g.name} is back.`))),
  select:()=>selectGroup(id),'add-select':()=>{const ids=[...new Set([...selected,...idsForGroup(id)])];applySelection(ids);quiet(command('selection.set',{ids}))},
  add:()=>quiet(command('group.edit',{id,add:selected}).then(()=>toast(`Added to ${g.name}.`))),remove:()=>quiet(command('group.edit',{id,remove:selected.filter(x=>g.fixtures.includes(x))})),
  replace:()=>quiet(command('group.save',{id,name:g.name,fixtures:selected})),rename:()=>renameGroup(g),edit:()=>groupEditor(id),new:()=>groupEditor(null),
  purge:()=>confirmDialog(`Remove ${g.fixtures.length} fixtures from the show?`,`${g.name}: fixtures ${g.fixtures[0]}–${g.fixtures.at(-1)} are deleted from the patch, every group, cue, scene, position and park. Use this for lights that do not exist. Output must be off. The show is saved as a version first (Settings → Show versions), so it can be undone.`,'Remove fixtures',async()=>{await command('fixture.delete',{ids:g.fixtures});undoToast(`Removed ${g.fixtures.length} fixtures.`);if(group===id)group=null;drawGroups();toast(`Removed ${g.fixtures.length} fixtures.`)}),
  delete:()=>confirmDialog(`Delete “${g.name}”?`,'The group is removed. Fixtures, cues and positions are unchanged. A group used by a cue or saved effect cannot be deleted.','Delete group',async()=>{await command('group.delete',{id});undoToast(`Deleted group “${g.name}”.`);if(group===id)group=null;drawGroups()})};
 $$('[data-ctx]').forEach(b=>b.onclick=()=>{closeMenu();run[b.dataset.ctx]()});
}
function showCtxMenu(x,y){const m=$('#ctxMenu');m.hidden=false;fillIcons(m);const r=m.getBoundingClientRect();m.style.left=Math.min(x,innerWidth-r.width-8)+'px';m.style.top=Math.min(y,innerHeight-r.height-8)+'px'}
function closeMenu(){$('#ctxMenu').hidden=true}
// Cue row right-click: follow the live BPM (cue.bpm, so tap tempo scales its effects and movement) or keep its own
// speed, and remove it from this page (the cue stays in the Library).
function openCueMenu(entryId,x,y){
 const p=page(),e=p?.cues.find(c=>c.id===entryId),cue=e&&show.cues.find(c=>c.id===e.cue);if(!cue)return;const idx=p.cues.indexOf(e);const live=runtime?.tempo?.bpm,item=(act,ic,label,danger=false)=>`<button role="menuitem" data-ctx="${act}" class="${danger?'danger':''}"><span data-icon="${ic}"></span>${label}</button>`;
 $('#ctxMenu').innerHTML=`<div class="ctx-title">${esc(e.label??cue.name)}</div>`+(cue.bpm?item('nobpm','close',`Stop following BPM (written at ${Math.round(cue.bpm)})`):item('bpm','wave',`Follow BPM${live?` · now ${Math.round(live)}`:' (tap tempo)'}`))+item('speed','speed',`Set speed… (now ×${cue.speed??1}${cue.bpm?', follows tempo':', own speed'})`)+'<hr>'+item('timing','fade',`Fade & follow… (${e.fade>0?fmtSeconds(e.fade):'cut'}${e.follow==='auto'?' · auto':''})`)+item(e.mark?'unmark':'mark','moon',e.mark?'Stop marking (no move in dark)':'Mark: move in dark before this cue')+item('rename','edit','Rename on this page…')+item('duplicate','copy','Duplicate cue')+(idx>0?item('up','up','Move up'):'')+(idx<p.cues.length-1?item('down','down','Move down'):'')+item('content','sliders','Edit cue content…')+'<hr>'+item('remove','trash',`Remove from ${esc(p.name)}`,true);
 showCtxMenu(x,y);
 const save=next=>quiet(command('cue.save',{cue:next}));
 const run={bpm:()=>save({...structuredClone(cue),bpm:Math.round(live??120)}).then(()=>toast(`${cue.name} follows the BPM: tap tempo speeds it up or slows it down.`)),
  nobpm:()=>{const n=structuredClone(cue);delete n.bpm;save(n).then(()=>toast(`${cue.name} keeps its own speed.`))},
  // Its own speed (cue.speed), and whether it follows the show tempo (cue.bpm); a running cue changes at once.
  speed:()=>{dialog(`Speed · ${esc(cue.name)}`,`<label class="check-row"><input type="checkbox" id="spFollow" ${cue.bpm?'checked':''}><span><strong>Follow the show tempo</strong><small>Off: it ignores tap tempo and keeps its own speed.</small></span></label><div class="segmented" id="spPresets">${[.5,1,1.5,2,3].map(v=>`<button data-sp="${v}" class="${(cue.speed??1)===v?'active':''}">×${v}</button>`).join('')}</div><label class="mini"><span>Speed × (0.25–4)</span><input id="spValue" type="number" min="0.25" max="4" step="0.25" value="${cue.speed??1}"></label><div class="dialog-actions"><button id="spSave" class="primary">Set speed</button></div>`);
   $$('[data-sp]').forEach(b=>b.onclick=()=>{$('#spValue').value=b.dataset.sp;$$('[data-sp]').forEach(x=>x.classList.toggle('active',x===b))});
   $('#spSave').onclick=()=>{const n=structuredClone(cue),sp=Math.max(.25,Math.min(4,+$('#spValue').value||1)),on=$('#spFollow').checked;if(on)n.bpm=cue.bpm??Math.round(live??120);else delete n.bpm;if(sp===1)delete n.speed;else n.speed=sp;$('#dialog').close();save(n).then(()=>toast(`${cue.name}: ×${sp}, ${on?'follows the show tempo':'own speed'}.`))}},
  remove:()=>quiet(command('page.save',{page:{...p,cues:p.cues.filter(c=>c.id!==entryId)}}).then(()=>toast(`Removed ${cue.name} from ${p.name}. It is still in the Library.`))),
  // Mark (Hog move in dark, page.mark): its fixtures preset colour, position and beam while dark in the cue before.
  mark:()=>quiet(command('page.mark',{id:p.id,entries:[e.id],mark:true}).then(()=>toast(`${entryName(e)} is marked: its lights get ready in the dark during the cue before.`))),
  unmark:()=>quiet(command('page.mark',{id:p.id,entries:[e.id],mark:false}).then(()=>toast(`${entryName(e)} no longer moves in dark.`))),
  timing:()=>entryTiming(p,e),rename:()=>entryRename(p,e),content:()=>editCue(cue.id),
  up:()=>moveEntry(p,e,-1),down:()=>moveEntry(p,e,1),
  duplicate:async()=>{const id=uid('cue'),copy={...structuredClone(cue),id,name:`${cue.name} copy`},next=structuredClone(p),entry={...structuredClone(e),id:uid('entry'),cue:id};if(e.label)entry.label=`${e.label} copy`;delete entry.send;next.cues.splice(idx+1,0,entry);try{await command('cue.save',{cue:copy});await command('page.save',{page:next});toast(`“${copy.name}” added after cue ${idx+1}. Edit it freely: the original is unchanged.`)}catch{}}};
 $$('[data-ctx]').forEach(b=>b.onclick=()=>{closeMenu();run[b.dataset.ctx]()});
}
// A cue-list entry's fade and follow, edited in place (page.save, like the Build editor) from the row's right-click menu.
function entryTiming(p,e){
 const cue=cueOf(e);dialog(`Fade & follow · ${esc(entryName(e))}`,`<div class="form-grid"><label class="mini"><span>Fade in · seconds (0 = cut)</span><input id="etFade" type="number" min="0" max="60" step="0.5" value="${e.fade??0}"></label><label class="mini"><span>Then</span><select id="etFollow"><option value="manual" ${e.follow==='auto'?'':'selected'}>Wait for GO</option><option value="auto" ${e.follow==='auto'?'selected':''}>Auto-follow</option></select></label><label class="mini" id="etWaitRow" ${e.follow==='auto'?'':'hidden'}><span>Next cue after · seconds</span><input id="etWait" type="number" min="0" max="3600" step="0.5" value="${e.wait??cue?.duration??10}"></label></div><div class="dialog-actions"><button class="primary" id="etSave"><span data-icon="save"></span>Save</button></div>`);
 $('#etFollow').onchange=()=>{$('#etWaitRow').hidden=$('#etFollow').value!=='auto'};
 $('#etSave').onclick=async()=>{const next=structuredClone(p),x=next.cues.find(y=>y.id===e.id);if(!x)return $('#dialog').close();x.fade=Math.max(0,Math.min(60,+$('#etFade').value||0));x.follow=$('#etFollow').value;if(x.follow==='auto')x.wait=Math.max(0,Math.min(3600,+$('#etWait').value||0));else delete x.wait;try{await command('page.save',{page:next});$('#dialog').close()}catch{}};
}
function entryRename(p,e){
 dialog('Name on this page',`<p class="hint">Only this page shows the new name; the cue keeps its library name “${esc(cueOf(e)?.name??'')}”. Leave it empty to use that again.</p><div class="inline-form"><input id="erName" type="text" maxlength="100" value="${esc(e.label??'')}" placeholder="${esc(cueOf(e)?.name??'')}" aria-label="Name on this page"><button class="primary" id="erSave">Save</button></div>`);
 $('#erName').select();$('#erSave').onclick=async()=>{const next=structuredClone(p),x=next.cues.find(y=>y.id===e.id);if(!x)return $('#dialog').close();const v=$('#erName').value.trim();if(v)x.label=v;else delete x.label;try{await command('page.save',{page:next});$('#dialog').close()}catch{}};
}
function moveEntry(p,e,dir){const next=structuredClone(p),i=next.cues.findIndex(y=>y.id===e.id),j=i+dir;if(i<0||j<0||j>=next.cues.length)return;[next.cues[i],next.cues[j]]=[next.cues[j],next.cues[i]];quiet(command('page.save',{page:next}))}
function bindGroupMenu(el,id){
 el.oncontextmenu=e=>{e.preventDefault();openGroupMenu(id,e.clientX,e.clientY)};
 let timer;el.onpointerdown=e=>{if(e.pointerType!=='touch')return;timer=setTimeout(()=>{el.dataset.longPress='1';openGroupMenu(id,e.clientX,e.clientY)},550)};el.onpointerup=el.onpointerleave=el.onpointercancel=()=>clearTimeout(timer);
}
// Group colour (group.edit color): tints the group's pill and card so it is easy to spot.
const GROUP_COLORS=['#ff5d5d','#ff9f43','#ffd166','#7bd88f','#2ec4b6','#4cc9f0','#4361ee','#9b5de5','#f15bb5','#e9ecef'];
// Intensity limit (limit.set): the most any fixture of the group may output, after the grand master, over everything.
const limitOf=id=>(show.limits??[]).find(l=>l.group===id)?.max;
function groupLimit(g){
 const cur=limitOf(g.id);dialog(`Intensity limit · ${esc(g.name)}`,`<p class="hint">Its fixtures never go above this, whatever a cue, scene, master, Highlight or manual change asks for. Blackout and kills still go to zero. Saved in the show.</p><label class="mini"><span>At most · %</span><input id="limitPct" type="number" min="0" max="100" step="1" value="${cur===undefined?100:Math.round(cur*100)}"></label><div class="dialog-actions">${cur!==undefined?'<button class="ghost-button" id="limitOff">Remove the limit</button>':''}<button class="primary" id="limitSave">Save limit</button></div>`);
 const set=async max=>{await command('limit.set',max>=1?{group:g.id}:{group:g.id,max});$('#dialog').close();toast(max>=1?`${g.name}: no limit.`:`${g.name}: at most ${Math.round(max*100)}%.`)};
 $('#limitSave').onclick=()=>{const v=+$('#limitPct').value;if(!Number.isFinite(v)||v<0||v>100)return toast('Use 0 to 100%.');set(Math.round(v)/100)};if($('#limitOff'))$('#limitOff').onclick=()=>set(1);
}
function groupColor(g){
 dialog(`Color · ${esc(g.name)}`,`<div class="group-swatches">${GROUP_COLORS.map(c=>`<button class="group-swatch ${g.color===c?'active':''}" data-gcolor="${c}" style="--g:${c}" title="${c}" aria-label="${c}"></button>`).join('')}<label class="group-swatch custom" title="Any colour"><input type="color" id="gcolorPick" value="${esc(g.color??'#4cc9f0')}"></label></div><button class="ghost-button small" data-gcolor="">No color</button>`);
 const set=async c=>{await command('group.edit',{id:g.id,color:c});$('#dialog').close()};
 $$('[data-gcolor]').forEach(b=>b.onclick=()=>set(b.dataset.gcolor));$('#gcolorPick').onchange=e=>set(e.target.value);
}
// Parent groups: move a group into a parent, or wrap it in a new one (group.nest, group.save children).
function nestDialog(g){
 const below=new Set([g.id]);const walk=id=>{for(const c of show.groups.find(x=>x.id===id)?.children??[])if(!below.has(c)){below.add(c);walk(c)}};walk(g.id);
 const parents=sortedGroups().filter(p=>p.children&&!below.has(p.id)),cur=parentOf(g.id)?.id;
 dialog(`Move · ${esc(g.name)}`,`<p class="hint">Put it inside a parent group. Selecting the parent selects everything in it; open the parent to pick this group on its own.</p><div class="pool-list">${parents.map(p=>`<button class="pool-row ${p.id===cur?'active':''}" data-nest="${esc(p.id)}"><span class="pill-icon" data-icon="group"></span><strong>${esc(p.name)}</strong><small>${p.children.length} groups · ${p.fixtures.length} fixtures</small></button>`).join('')||'<p class="hint">No parent groups yet: right-click a group → New parent group with this…</p>'}<button class="pool-row" data-nest=""><span class="pill-icon" data-icon="close"></span><strong>Top level</strong><small>Not inside any group</small></button></div>`);
 $$('[data-nest]').forEach(b=>b.onclick=async()=>{await command('group.nest',b.dataset.nest?{id:g.id,parent:b.dataset.nest}:{id:g.id});$('#dialog').close()});
}
function newParentDialog(g){
 dialog('New parent group',`<p class="hint">A parent group holds groups. It starts with “${esc(g.name)}”; move more groups into it from their right-click menu.</p><div class="inline-form"><input id="parentName" type="text" maxlength="100" placeholder="e.g. All house lights" aria-label="Parent group name"><button id="parentSave" class="primary">Create</button></div>`);
 $('#parentName').focus();
 const save=async()=>{const name=$('#parentName').value.trim();if(!name)return toast('Name the group first.');let id=name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'group';while(show.groups.some(x=>x.id===id))id+='-2';
  const up=parentOf(g.id)?.id;await command('group.save',{id,name,children:[g.id]});await command('group.nest',{id:g.id,parent:id});if(up)await command('group.nest',{id,parent:up});$('#dialog').close();toast(`${name} holds ${g.name}.`)};
 $('#parentSave').onclick=save;$('#parentName').onkeydown=e=>{if(e.key==='Enter')save()};
}
function renameGroup(g){
 dialog('Rename group',`<div class="inline-form"><input id="groupRename" type="text" maxlength="100" value="${esc(g.name)}" aria-label="Group name"><button id="groupRenameSave" class="primary">Save</button></div>`);
 $('#groupRename').select();const save=async()=>{const name=$('#groupRename').value.trim();if(!name)return toast('Name the group first.');await command('group.edit',{id:g.id,name});$('#dialog').close()};$('#groupRenameSave').onclick=save;$('#groupRename').onkeydown=e=>{if(e.key==='Enter')save()};
}
const FAMILY={colorado:'Backlights · COLORado',pendant4:'House lights · RGBW pendant',fogjett:'Vertical fog · Fog Fury Jett',cloud9:'Low fog · Cloud 9',reveE3:'Face lights · Rêve E-3',tetra3:'Venue Tetra 3ch',tetra12:'Venue Tetra 12',tetraBar:'Venue Tetra Bar',tetraBarZone:'Venue Tetra Bar zones',megahex6:'Mega HEX Par · 6ch',megahex11:'Mega HEX Par · 11ch',tetrabar12:'Tetra bars (myDMX)',alsbar9:'ALS LED bar',megapar3:'Mega pars',jcyw11:'JCYW 90W heads',q120:'Ceiling grid · Q120',rogue:'Rogue R3 beams',mh7:'MH7 Hybrid',beam7r:'7R Beam',beam200:'200W Beam',unknown:'Unverified'};
function groupEditor(id){
 const g=id?show.groups.find(g=>g.id===id):null;let members=g?[...g.fixtures]:[...selected];
 const fams=Object.entries(FAMILY).map(([p,label])=>[label,show.fixtures.filter(f=>f.profile===p)]).filter(([,list])=>list.length);
 dialog(g?'Edit group':'New group',`<label class="mini"><span>Name</span><input id="groupEditName" type="text" maxlength="100" value="${esc(g?.name??'')}" placeholder="e.g. Downstage movers"></label><div class="editor-tools"><span id="groupEditCount" class="hint"></span><button class="ghost-button small" id="groupUseSel" ${selected.length?'':'disabled'}>${icon('target')}Use selection (${selected.length})</button><button class="ghost-button small" id="groupNone">${icon('close')}None</button></div><div class="family-list">${fams.map(([label,list])=>`<div class="family"><div class="family-head"><strong>${esc(label)}</strong><button class="text-button" data-family-all="${esc(label)}">All</button></div><div class="family-chips">${list.map(f=>`<button class="fixture-chip" data-member="${esc(f.id)}" title="${esc(f.name)}"><i></i>${esc(f.id)}</button>`).join('')}</div></div>`).join('')}</div><p class="hint">Order matters for chases and waves: fixtures play in the order you add them.</p><div class="dialog-actions">${g?`<button class="ghost-button danger-text" id="groupEditDelete">${icon('trash')}Delete</button>`:''}<button class="primary" id="groupEditSave">${icon('save')}${g?'Save group':'Create group'}</button></div>`);
 const sync=()=>{$$('[data-member]').forEach(b=>{const on=members.includes(b.dataset.member);b.classList.toggle('active',on);b.setAttribute('aria-pressed',String(on))});setText($('#groupEditCount'),`${members.length} fixture${members.length===1?'':'s'} in group`)};sync();
 $$('[data-member]').forEach(b=>b.onclick=()=>{const m=b.dataset.member;members=members.includes(m)?members.filter(x=>x!==m):[...members,m];sync()});
 $$('[data-family-all]').forEach(b=>b.onclick=()=>{const ids=fams.find(([l])=>l===b.dataset.familyAll)[1].map(f=>f.id),all=ids.every(x=>members.includes(x));members=all?members.filter(x=>!ids.includes(x)):[...members,...ids.filter(x=>!members.includes(x))];sync()});
 $('#groupUseSel').onclick=()=>{members=[...selected];sync()};$('#groupNone').onclick=()=>{members=[];sync()};
 if($('#groupEditDelete'))$('#groupEditDelete').onclick=()=>{$('#dialog').close();openGroupMenu(id,innerWidth/2,innerHeight/2);$('[data-ctx="delete"]').click()};
 $('#groupEditSave').onclick=async()=>{const name=$('#groupEditName').value.trim();if(!name)return toast('Name the group first.');if(!members.length)return toast('Add at least one fixture.');const gid=g?.id??uid('group');await command('group.save',{id:gid,name,fixtures:members});$('#dialog').close();toast(g?'Group saved.':'Group created — it’s in the pills and Groups view.');if(!g)selectGroup(gid)};
 if(!g)$('#groupEditName').focus();
}

// ── Side panel ──
// Redrawing the side panel (Joystick/Fine, gobo, prism, a preset…) keeps each scroll area where it was while the same
// panel and tab are showing; switching panel or tab starts at the top.
let sideScroll={key:'',tops:[]};
function drawSide(){
 destroyJoystick?.();destroyJoystick=null;const el=$('#sidePanel'),scrollKey=[mode,side,progTab,ovTab].join('|');
 if(sideScroll.key===scrollKey)sideScroll.tops=[...el.querySelectorAll('.prog-body,.cue-list')].map(n=>n.scrollTop);
 if(mode==='show'&&side==='override'&&selected.length&&!simpleOn())el.innerHTML=overridePanel();
 else if(mode==='build'){if(side==='override')side='program';el.innerHTML=`<div class="side-tabs"><button data-side="cues" class="${side!=='program'?'active':''}"><span data-icon="list"></span>Cue list</button><button data-side="program" class="${side==='program'?'active':''}"><span data-icon="sliders"></span>Programmer${selected.length?`<b>${selected.length}</b>`:''}</button></div>`+(side==='program'?programmerPanel():cueListPanel(true))}
 else if(mode==='library')el.innerHTML=cueSheet();
 else el.innerHTML=cueListPanel(false);
 fillIcons(el);bindSide();drawSelectionBar();liveKey='';paint(runtime);
 if(sideScroll.key===scrollKey)[...el.querySelectorAll('.prog-body,.cue-list')].forEach((n,i)=>n.scrollTop=sideScroll.tops[i]??0);
 sideScroll={key:scrollKey,tops:[]};
}
function bindSide(){
 $$('[data-side]').forEach(b=>b.onclick=()=>{side=b.dataset.side;drawSide()});
 bindCueList();bindProgrammer();bindLibrary();
}

// ── Cue list ──
function badges(e,cue){
 const fade=e.fade>0?`<span class="badge" title="Crossfade ${e.fade} s"><span data-icon="fade"></span>${fmtSeconds(e.fade)}</span>`:`<span class="badge" title="Hard cut"><span data-icon="cut"></span>Cut</span>`;
 const follow=e.follow==='auto'?`<span class="badge auto" title="Auto: the next cue fires by itself ${fmtSeconds(e.wait!==undefined?e.wait:cue?.duration??0)} after this one starts"><span data-icon="auto"></span>Auto ${fmtSeconds(e.wait!==undefined?e.wait:cue?.duration??0)}</span>`:simpleOn()?`<span class="badge manual" title="Manual: the next cue waits for GO"><span data-icon="hand"></span>Manual</span>`:'';
 const kind=cue?.tracks?.length?`<span class="badge muted" title="Contains effects"><span data-icon="spark"></span></span>`:'';
 const mark=e.mark?`<span class="badge mark" title="Mark: fixtures this cue uses move to its colour, position and beam while dark during the cue before, so they come up ready"><span data-icon="moon"></span>Mark</span>`:'';
 return fade+follow+mark+kind;
}
function cueListPanel(build){
 const p=page();if(!p)return `<div class="panel-empty">${icon('pages')}<p>Create a page to start a cue list.</p>${build?'<button class="primary" id="emptyNewPage">New page</button>':''}</div>`;
 const head=build?`<div class="page-head"><input id="pageName" value="${esc(p.name)}" aria-label="Page name"><div class="page-colors">${PAGE_COLORS.map(c=>`<button class="dot ${c===p.color?'active':''}" data-page-color="${c}" style="background:${c}" aria-label="Page color"></button>`).join('')}</div><button id="deletePage" class="round-button small danger" aria-label="Delete page" data-icon="trash"></button></div>`
  :(simpleOn()?simpleHero():'')+`<div class="page-head show"><i style="background:${esc(p.color??'#8bc9d0')}"></i><h2>${esc(p.name)}</h2><span class="count">${p.cues.length}</span><button class="round-button small page-release" id="pageRelease" data-icon="stop" title="Release this page: every running cue on ${esc(p.name)} fades out (1.5 s). Masters and other pages keep running." aria-label="Release all cues on ${esc(p.name)}"></button></div>`;
 const rows=p.cues.map((e,i)=>{const cue=cueOf(e),open=build&&editingEntry===e.id;return `<div class="cue-item ${open?'open':''}" data-entry-row="${esc(e.id)}"><button class="cue-row" data-entry="${esc(e.id)}" ${build?'':'title="Click to stand by · ▶ or double-click to GO now"'}><span class="cue-num">${i+1}</span><span class="cue-main"><strong>${esc(entryName(e))}</strong><span class="badges">${badges(e,cue)}${e.note?`<span class="cue-note" title="Note: ${esc(e.note)}"><span data-icon="edit"></span>${esc(e.note)}</span>`:''}</span></span><span class="cue-state"></span><span class="cue-progress"><i></i></span></button>${build?`<div class="row-actions"><button class="round-button small eye" data-preview-entry="${esc(e.id)}" title="Preview in the visualizer only" aria-label="Preview ${esc(entryName(e))}" data-icon="eye"></button><button class="round-button small danger stop-entry" data-stop-entry="${esc(e.cue)}" title="Release this cue: it fades out, others keep running" aria-label="Release ${esc(entryName(e))}" data-icon="stop" hidden></button><button class="round-button small" data-go-entry="${esc(e.id)}" title="Run this cue" data-icon="play"></button><button class="round-button small" data-edit-entry="${esc(e.id)}" title="Edit" data-icon="edit"></button></div>`:`<div class="row-actions"><button class="round-button eye" data-preview-entry="${esc(e.id)}" title="Preview in the visualizer only — not live" aria-label="Preview ${esc(entryName(e))}" data-icon="eye"></button><button class="round-button danger stop-entry" data-stop-entry="${esc(e.cue)}" title="Release this cue: it fades out, others keep running" aria-label="Release ${esc(entryName(e))}" data-icon="stop" hidden></button><button class="round-button go-now" data-go-entry="${esc(e.id)}" title="GO this cue now" aria-label="GO ${esc(entryName(e))} now" data-icon="go"></button></div>`}${open?entryEditor(p,e,i):''}</div>`}).join('');
 const add=build?`<div class="add-bar"><button id="addRecord" class="add-button"><span data-icon="record"></span>Record look</button><button id="addLibrary" class="add-button"><span data-icon="library"></span>Library</button></div>`:'';
 return `<div class="cue-panel">${head}<div class="cue-list">${rows||`<div class="panel-empty small"><p>${build?'Add cues with Record look, Effect or Library.':'This page has no cues yet. Build them in Build mode.'}</p></div>`}</div>${add}</div>`;
}
function entryEditor(p,e,i){
 return `<div class="entry-editor"><label class="field-label">Name on this page</label><input id="entryLabel" value="${esc(e.label??'')}" placeholder="${esc(cueOf(e)?.name??'')}">
 <label class="field-label">Cue</label><select id="entryCue">${show.cues.map(c=>`<option value="${esc(c.id)}" ${c.id===e.cue?'selected':''}>${esc(c.name)}</option>`).join('')}</select>
 <label class="field-label">Into this cue</label><div class="seg-row"><div class="segmented"><button data-transition="cut" class="${e.fade>0?'':'active'}"><span data-icon="cut"></span>Cut</button><button data-transition="fade" class="${e.fade>0?'active':''}"><span data-icon="fade"></span>Fade</button></div><label class="num ${e.fade>0?'':'hidden'}"><input id="entryFade" type="number" min="0.1" max="60" step="0.5" value="${e.fade||2}">s</label></div>
 <label class="field-label">Then</label><div class="seg-row"><div class="segmented"><button data-follow="manual" class="${e.follow==='auto'?'':'active'}"><span data-icon="hand"></span>Wait for GO</button><button data-follow="auto" class="${e.follow==='auto'?'active':''}"><span data-icon="auto"></span>Auto-follow</button></div><label class="num ${e.follow==='auto'?'':'hidden'}" title="Seconds after this cue starts"><input id="entryWait" type="number" min="0" max="3600" step="0.5" value="${e.wait??cueOf(e)?.duration??10}">s</label></div>
 ${entrySendsHTML(e)}<div class="editor-actions"><button class="round-button small" data-move="-1" ${i===0?'disabled':''} aria-label="Move up" data-icon="up"></button><button class="round-button small" data-move="1" ${i===p.cues.length-1?'disabled':''} aria-label="Move down" data-icon="down"></button><button class="text-button" id="editCueContent"><span data-icon="edit"></span>Edit cue content</button><button class="round-button small danger" id="removeEntry" aria-label="Remove from page" data-icon="trash"></button></div></div>`;
}
const savePage=p=>command('page.save',{page:p});
// ── Right-click menus for pages, cue rows and library cues (long-press on touch) ──
// Every action is an existing engine command (page.save, page.delete, cue.save, cue.delete, page.go, preview.cue…),
// so agents can do the same through MCP.
function onMenu(el,open){
 el.oncontextmenu=e=>{e.preventDefault();e.stopPropagation();open(e.clientX,e.clientY)};
 let timer;el.addEventListener('pointerdown',e=>{if(e.pointerType!=='touch')return;timer=setTimeout(()=>{el.dataset.longPress='1';open(e.clientX,e.clientY)},550)});
 const cancel=()=>clearTimeout(timer);el.addEventListener('pointerup',cancel);el.addEventListener('pointerleave',cancel);el.addEventListener('pointermove',e=>{if(Math.abs(e.movementX)+Math.abs(e.movementY)>4)cancel()});
}
const ctxItem=(act,ic,label,{disabled=false,danger=false,hint=''}={})=>`<button role="menuitem" data-ctx="${act}" ${disabled?'disabled':''} class="${danger?'danger':''}"><span data-icon="${ic}"></span>${label}${hint?`<small>${esc(hint)}</small>`:''}</button>`;
function runCtx(run){$$('#ctxMenu [data-ctx]').forEach(b=>b.onclick=()=>{closeMenu();run[b.dataset.ctx]?.()})}
// One small dialog for every rename: Enter saves, Escape closes.
function renameDialog(title,value,save,placeholder=''){
 dialog(title,`<div class="inline-form"><input id="renameInput" type="text" maxlength="100" value="${esc(value)}" placeholder="${esc(placeholder)}" aria-label="Name"><button id="renameSave" class="primary">Save</button></div>`);
 const input=$('#renameInput');input.focus();input.select();
 const go=async()=>{const name=input.value.trim();if(!name&&!placeholder)return toast('Type a name first.');try{await save(name);$('#dialog').close()}catch{}};
 $('#renameSave').onclick=go;input.onkeydown=e=>{if(e.key==='Enter')go()};
}
const renamePage=p=>renameDialog('Rename page',p.name,name=>savePage({...structuredClone(p),name}));
async function duplicatePage(p){
 const id=uid('page'),copy={...structuredClone(p),id,name:(p.name+' copy').slice(0,100),cues:p.cues.map(e=>({...structuredClone(e),id:uid('entry')}))};
 await quiet(savePage(copy));pageId=id;store.set('page',id);drawAll();toast(`“${copy.name}” made. Its entries use the same library cues.`);
}
function deletePage(p){confirmDialog(`Delete “${p.name}”?`,'The page and its cue list are removed. Cues stay in the library.','Delete page',async()=>{await command('page.delete',{id:p.id});if(pageId===p.id)pageId=show.pages.find(x=>x.id!==p.id)?.id??null;drawAll()})}
function openPageMenu(id,x,y){
 const p=show.pages.find(p=>p.id===id);if(!p)return;const at=show.pages.indexOf(p),last=show.pages.length-1;
 $('#ctxMenu').innerHTML=`<div class="ctx-title">${esc(p.name)}</div>`+ctxItem('open','pages','Open')+ctxItem('go','go','GO first cue',{disabled:!p.cues.length})+'<hr>'+ctxItem('rename','edit','Rename…',{hint:'double-click'})+
  `<div class="ctx-colors" role="group" aria-label="Page colour">${PAGE_COLORS.map(c=>`<button class="dot ${c===p.color?'active':''}" data-ctx-color="${c}" style="background:${c}" aria-label="Colour ${c}"></button>`).join('')}</div>`+
  (p.cues.length&&p.cues.every(e=>e.mark)?ctxItem('unmark','moon','Stop marking every cue'):ctxItem('mark','moon','Mark every cue (move in dark)',{disabled:!p.cues.length}))+ctxItem('duplicate','copy','Duplicate page')+ctxItem('new','plus','New page')+'<hr>'+
  (p.group?ctxItem('ungroup','close',`Take out of “${esc(pageGroup(p.group)?.name??'group')}”`):'')+(show.pageGroups??[]).filter(g=>g.id!==p.group).map(g=>`<button role="menuitem" data-ctx-group="${esc(g.id)}"><span data-icon="folder"></span>Move to “${esc(g.name)}”</button>`).join('')+ctxItem('newgroup','plus','New group with this page')+'<hr>'+ctxItem('top','up','Move to top',{disabled:at===0})+ctxItem('up','up','Move up',{disabled:at===0})+ctxItem('down','down','Move down',{disabled:at===last})+ctxItem('bottom','down','Move to bottom',{disabled:at===last})+'<hr>'+ctxItem('delete','trash','Delete page',{danger:true});
 showCtxMenu(x,y);
 $$('#ctxMenu [data-ctx-color]').forEach(b=>b.onclick=()=>{closeMenu();quiet(savePage({...structuredClone(p),color:b.dataset.ctxColor}))});
 $$('#ctxMenu [data-ctx-group]').forEach(b=>b.onclick=()=>{closeMenu();quiet(command('page.group',{pages:[id],group:b.dataset.ctxGroup}))});
 runCtx({ungroup:()=>quiet(command('page.group',{pages:[id],group:null})),newgroup:()=>renameDialog('New page group',p.name,name=>command('page.group',{pages:[id],group:'new',name}).then(()=>drawAll()),'Scene 10 · The Law Stands'),open:()=>{pageId=id;store.set('page',id);standby=null;editingEntry=null;side='cues';drawPages();drawSide();paint(runtime)},
  go:()=>{pageId=id;store.set('page',id);drawPages();drawSide();quiet(command('page.go',{id,requestId:uid('ui')}))},
  mark:()=>quiet(command('page.mark',{id,mark:true}).then(()=>toast(`Every cue on ${p.name} is marked: lights get ready in the dark before each cue.`))),
  unmark:()=>quiet(command('page.mark',{id,mark:false}).then(()=>toast(`Cues on ${p.name} no longer move in dark.`))),
  rename:()=>renamePage(p),duplicate:()=>duplicatePage(p),new:newPage,delete:()=>deletePage(p),
  top:()=>movePage(id,{to:0}),up:()=>movePage(id,{to:at-1}),down:()=>movePage(id,{to:at+1}),bottom:()=>movePage(id,{to:last})});
}
// Page groups (page.group / page.group.edit, lights_page_group*). Folding is per viewer (browser storage), starting from the
// group's saved collapsed, so it works under the performance lock and never edits the show.
const pageGroup=id=>(show.pageGroups??[]).find(g=>g.id===id);
let foldedGroups=(()=>{try{return JSON.parse(store.get('pageGroupsFolded','{}'))}catch{return {}}})();
const groupFolded=g=>!!g&&(foldedGroups[g.id]??!!g.collapsed);
function foldGroup(id,on){foldedGroups[id]=on;store.set('pageGroupsFolded',JSON.stringify(foldedGroups))}
function openPageGroupMenu(id,x,y){
 const g=pageGroup(id);if(!g)return;const rows=[];for(const p of show.pages){const last=rows.at(-1);if(!(p.group&&last===p.group))rows.push(p.group??p.id)}const at=rows.indexOf(id),last=rows.length-1;
 $('#ctxMenu').innerHTML=`<div class="ctx-title">${esc(g.name)}</div>`+ctxItem('fold','chevron',groupFolded(g)?'Unfold':'Fold')+ctxItem('rename','edit','Rename…')+
  `<div class="ctx-colors" role="group" aria-label="Group colour">${PAGE_COLORS.map(c=>`<button class="dot ${c===g.color?'active':''}" data-ctx-color="${c}" style="background:${c}" aria-label="Colour ${c}"></button>`).join('')}</div>`+
  ctxItem('flow','go',g.flow?'Stop GO flowing through the group':'GO flows through the group',{hint:g.flow?'on':'off'})+'<hr>'+ctxItem('up','up','Move group up',{disabled:at<=0})+ctxItem('down','down','Move group down',{disabled:at>=last})+'<hr>'+ctxItem('ungroup','close','Ungroup (keep the pages)');
 showCtxMenu(x,y);
 const edit=a=>quiet(command('page.group.edit',{id,...a}));
 $$('#ctxMenu [data-ctx-color]').forEach(b=>b.onclick=()=>{closeMenu();edit({color:b.dataset.ctxColor})});
 runCtx({fold:()=>{foldGroup(id,!groupFolded(g));drawPages();paint(runtime)},rename:()=>renameDialog('Rename page group',g.name,name=>command('page.group.edit',{id,name})),flow:()=>edit({flow:!g.flow}),up:()=>edit({by:-1}),down:()=>edit({by:1}),ungroup:()=>edit({ungroup:true})});
}
// Page order is the list order (page.move, also lights_page_move). In Build the tiles can be dragged: drop on a tile to put the page there.
function movePage(id,where){quiet(command('page.move',{id,...where}))}
function openEntryMenu(entryId,x,y){
 const p=page(),i=p?.cues.findIndex(e=>e.id===entryId)??-1;if(i<0)return;const e=p.cues[i],cue=cueOf(e),name=entryName(e);
 const running=(runtime?.running??[]).some(r=>r.id===e.cue),previewing=runtime?.preview?.page===p.id&&runtime?.preview?.entry===e.id;
 $('#ctxMenu').innerHTML=`<div class="ctx-title">${esc(name)}</div>`+ctxItem('go','go','GO now')+(running?ctxItem('stop','stop','Stop this cue'):'')+ctxItem('preview','eye',previewing?'Stop preview':'Preview (not live)')+'<hr>'+
  ctxItem(e.mark?'unmark':'mark','moon',e.mark?'Stop marking (no move in dark)':'Mark: move in dark before this cue')+ctxItem('note','edit',e.note?'Edit note…':'Add note…')+ctxItem('rename','edit','Rename on this page…')+ctxItem('edit','sliders','Edit cue content…',{disabled:!cue})+ctxItem('duplicate','copy','Duplicate cue',{disabled:!cue})+
  ctxItem('up','up','Move up',{disabled:i===0})+ctxItem('down','down','Move down',{disabled:i===p.cues.length-1})+'<hr>'+ctxItem('remove','trash','Remove from page',{danger:true});
 showCtxMenu(x,y);
 const update=fn=>{const next=structuredClone(p);fn(next,next.cues.findIndex(x=>x.id===e.id));return quiet(savePage(next))};
 runCtx({go:()=>go(e.id),stop:()=>quiet(command('cue.release',{id:e.cue})),preview:()=>previewing?stopPreview():previewCue({page:p.id,entry:e.id}),
  note:()=>renameDialog(e.note?'Note on this cue':'Add a note to this cue',e.note??'',note=>update((n,k)=>{if(note)n.cues[k].note=note.slice(0,120);else delete n.cues[k].note}),'A short note, e.g. wait for Joseph to sit (empty removes it)'),
  rename:()=>renameDialog('Rename on this page',e.label??'',label=>update((n,k)=>{if(label)n.cues[k].label=label;else delete n.cues[k].label}),cue?.name??''),
  edit:()=>editCue(e.cue),
  mark:()=>quiet(command('page.mark',{id:p.id,entries:[e.id],mark:true}).then(()=>toast(`${name} is marked: its lights get ready in the dark during the cue before.`))),
  unmark:()=>quiet(command('page.mark',{id:p.id,entries:[e.id],mark:false}).then(()=>toast(`${name} no longer moves in dark.`))),
  duplicate:async()=>{const id=uid('cue');await command('cue.save',{cue:{...structuredClone(cue),id,name:(cue.name+' copy').slice(0,100)}});await update((n,k)=>n.cues.splice(k+1,0,{...structuredClone(e),id:uid('entry'),cue:id,...(e.label?{label:(e.label+' copy').slice(0,100)}:{})}));toast(`“${cue.name} copy” added below.`)},
  up:()=>update((n,k)=>{[n.cues[k-1],n.cues[k]]=[n.cues[k],n.cues[k-1]]}),down:()=>update((n,k)=>{[n.cues[k+1],n.cues[k]]=[n.cues[k],n.cues[k+1]]}),
  remove:()=>update((n,k)=>{n.cues.splice(k,1);if(editingEntry===e.id)editingEntry=null})});
}
function openLibraryMenu(id,x,y){
 const c=show.cues.find(c=>c.id===id);if(!c)return;const pg=page(),pages=show.pages.filter(p=>p.cues.some(e=>e.cue===id));
 $('#ctxMenu').innerHTML=`<div class="ctx-title">${esc(c.name)}</div>`+ctxItem('preview','eye','Preview (not live)')+ctxItem('play','play','Run now')+'<hr>'+ctxItem('rename','edit','Rename…')+ctxItem('edit','sliders','Edit cue content…')+ctxItem('duplicate','copy','Duplicate')+
  ctxItem('add','plus',pg?`Add to “${pg.name}”`:'Add to a page',{disabled:!pg})+ctxItem('master','masters','Put on a master…')+'<hr>'+ctxItem('delete','trash','Delete cue',{danger:true,hint:pages.length?`on ${pages.length} page${pages.length===1?'':'s'}`:''});
 showCtxMenu(x,y);
 runCtx({preview:()=>peekCue(id),play:()=>quiet(command('cue.play',{id,requestId:uid('ui')})),rename:()=>renameDialog('Rename cue',c.name,name=>command('cue.save',{cue:{...structuredClone(c),name}})),edit:()=>editCue(id),
  duplicate:async()=>{const nid=uid('cue');await quiet(command('cue.save',{cue:{...structuredClone(c),id:nid,name:(c.name+' copy').slice(0,100)}}));libCue=nid;drawAll();toast(`“${c.name} copy” made.`)},
  add:async()=>{const next=structuredClone(pg);next.cues.push({id:uid('entry'),cue:id,fade:2,follow:'manual'});await quiet(savePage(next));toast(`Added to “${pg.name}”.`)},
  master:()=>masterPicker(id),
  delete:()=>confirmDialog(`Delete “${c.name}”?`,pages.length?`It is removed from the library and from ${pages.map(p=>'“'+p.name+'”').join(', ')}. Masters that hold it are cleared.`:'It is removed from the library. Masters that hold it are cleared.','Delete cue',async()=>{await command('cue.delete',{id});if(libCue===id)libCue=null;drawAll()})});
}

function bindCueList(){
 if($('#emptyNewPage'))$('#emptyNewPage').onclick=newPage;
 if($('#pageRelease'))$('#pageRelease').onclick=()=>{const p=page();quiet(command('page.release',{id:p.id}).then(r=>toast(r.created.released.length?`Released ${r.created.released.length} cue${r.created.released.length===1?'':'s'} on ${p.name}.`:`Nothing on ${p.name} is running.`)))};
 const p=page();if(!p)return;
 $$('[data-entry]').forEach(b=>{b.onclick=()=>{if(mode==='build'){editingEntry=editingEntry===b.dataset.entry?null:b.dataset.entry;drawSide()}else{standby=b.dataset.entry;paint(runtime)}};b.ondblclick=()=>{if(mode==='show')go(b.dataset.entry)}});
 $$('[data-entry-row]').forEach(el=>el.oncontextmenu=e=>{e.preventDefault();openCueMenu(el.dataset.entryRow,e.clientX,e.clientY)});
 $$('[data-go-entry]').forEach(b=>b.onclick=()=>{const st=b.dataset.run,id=b.dataset.cue;if(st==='playing'||st==='paused')quiet(command('cue.pause',{id,paused:st==='playing'}));else go(b.dataset.goEntry)});
 $$('[data-stop-entry]').forEach(b=>b.onclick=()=>quiet(command('cue.release',{id:b.dataset.stopEntry})));
 entryControlsKey=null;
 $$('[data-preview-entry]').forEach(b=>b.onclick=()=>{const r=runtime.preview;if(r&&r.page===p.id&&r.entry===b.dataset.previewEntry)stopPreview();else previewCue({page:p.id,entry:b.dataset.previewEntry})});
 $$('[data-edit-entry]').forEach(b=>b.onclick=()=>{editingEntry=editingEntry===b.dataset.editEntry?null:b.dataset.editEntry;drawSide()});
 $$('[data-entry]').forEach(b=>onMenu(b,(x,y)=>openEntryMenu(b.dataset.entry,x,y)));
 const title=$('.page-head.show h2');if(title){title.title='Double-click to rename · right-click a page for more';title.ondblclick=()=>renamePage(p);onMenu(title,(x,y)=>openPageMenu(p.id,x,y))}
 if($('#pageName'))$('#pageName').onchange=e=>{const name=e.target.value.trim();if(name)quiet(savePage({...structuredClone(p),name}))};
 $$('[data-page-color]').forEach(b=>b.onclick=()=>quiet(savePage({...structuredClone(p),color:b.dataset.pageColor})));
 if($('#deletePage'))$('#deletePage').onclick=()=>confirmDialog(`Delete “${p.name}”?`,'The page and its cue list are removed. Cues stay in the library.','Delete page',async()=>{await command('page.delete',{id:p.id});undoToast(`Deleted page “${p.name}”. Its cues are still in the Library.`);pageId=show.pages[0]?.id??null;drawAll()});
 if($('#addRecord'))$('#addRecord').onclick=recordDialog;if($('#addLibrary'))$('#addLibrary').onclick=()=>setMode('library');
 const e=p.cues.find(x=>x.id===editingEntry);if(!e||!$('#entryLabel'))return;
 const update=fn=>{const next=structuredClone(p),entry=next.cues.find(x=>x.id===e.id);fn(entry,next);quiet(savePage(next))};
 $('#entryLabel').onchange=ev=>update(x=>{const v=ev.target.value.trim();if(v)x.label=v;else delete x.label});
 $('#entryCue').onchange=ev=>update(x=>{x.cue=ev.target.value});
 $$('[data-transition]').forEach(b=>b.onclick=()=>update(x=>{x.fade=b.dataset.transition==='cut'?0:(+$('#entryFade').value||2)}));
 $('#entryFade').onchange=ev=>update(x=>{x.fade=Math.max(.1,Math.min(60,+ev.target.value||2))});
 $$('[data-follow]').forEach(b=>b.onclick=()=>update(x=>{x.follow=b.dataset.follow;if(x.follow==='manual')delete x.wait}));
 $('#entryWait').onchange=ev=>update(x=>{x.wait=Math.max(0,Math.min(3600,+ev.target.value||0))});
 $$('[data-move]').forEach(b=>b.onclick=()=>update((x,next)=>{const i=next.cues.findIndex(y=>y.id===x.id),j=i+ +b.dataset.move;[next.cues[i],next.cues[j]]=[next.cues[j],next.cues[i]]}));
 $('#removeEntry').onclick=()=>update((x,next)=>{next.cues=next.cues.filter(y=>y.id!==x.id);editingEntry=null});
 $('#editCueContent').onclick=()=>editCue(e.cue);
 $$('[data-del-send]').forEach(b=>b.onclick=()=>update(x=>{x.send.splice(+b.dataset.delSend,1);if(!x.send.length)delete x.send}));
 if($('#addSend'))$('#addSend').onclick=()=>{const target=$('#sendTarget').value,message=$('#sendMessage').value;if(!target)return toast('Add a target in ☰ → Network & triggers first.');
  const item={target,message};if(message==='preset'){const preset=$('#sendPresetId').value.trim();if(!preset)return toast('Pick or type the preset id in that app.');item.preset=preset;const fade=$('#sendPresetFade').value.trim();if(fade!=='')item.fade=Math.max(0,Math.min(600,+fade||0))}
  if(message==='osc'){const address=$('#sendAddress').value.trim();if(!address.startsWith('/'))return toast('An OSC address starts with /');item.address=address;const args=$('#sendArgs').value.trim();if(args)item.args=args.split(',').map(a=>a.trim()).filter(Boolean).map(a=>/^-?\d+(\.\d+)?$/.test(a)?+a:a)}
  update(x=>{x.send=[...(x.send??[]),item]})};
 // Preset picker: the list the target app published (target.presets); opening it or Refresh asks the app again.
 const fillPresets=async(refresh=false)=>{const id=$('#sendTarget')?.value;if(!id)return;try{const r=await command('target.presets',{id,refresh});if(!$('#sendPresetList'))return;$('#sendPresetList').innerHTML=r.presets.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}${p.description?' — '+esc(p.description):''}</option>`).join('');$('#sendPresetId').placeholder=r.presets.length?`${r.presets.length} published presets — pick or type an id`:'Preset id in that app'}catch{}};
 const askPresets=()=>{fillPresets(true);setTimeout(()=>{if($('#sendPresetList'))fillPresets()},1200)};
 if($('#sendMessage'))$('#sendMessage').onchange=e=>{$('#sendCustom').hidden=e.target.value!=='osc';$('#sendPreset').hidden=e.target.value!=='preset';if(e.target.value==='preset')askPresets()};
 if($('#sendTarget'))$('#sendTarget').onchange=()=>{if($('#sendMessage').value==='preset')askPresets()};
 if($('#sendPresetRefresh'))$('#sendPresetRefresh').onclick=askPresets;
}
// Blind means nothing reaches the stage: GO (and Space) previews the next entry (preview.cue) instead of playing it, and
// the GO button says PREVIEW. Send to live in the banner, or Shift+Space, plays it (operator report 2026-11-01: GO in
// Blind went live). Masters, sound triggers and OSC/MCP page.go stay live.
async function go(entry,live=false){
 const p=page();if(!p)return toast('Choose a page first.');
 if(runtime?.blind?.enabled&&!live){const pv=runtime.preview,from=pv?.page===p.id?p.cues.findIndex(e=>e.id===pv.entry):-1,at=runtime.stack?.page===p.id?runtime.stack.index:-1,id=entry??p.cues[Math.max(from,at)+1]?.id;
  if(!id)return toast('End of the cue list.');await previewCue({page:p.id,entry:id});standby=p.cues[p.cues.findIndex(e=>e.id===id)+1]?.id??null;paint(runtime);return}
 try{cancelAlignment();ensureStageView();const v=await command('page.go',{id:p.id,...(entry?{entry}:{}),requestId:uid('ui')});standby=null;
  // A flowing page group took GO on to its next page: follow it.
  if(v?.created?.flowed){pageId=v.created.flowed;store.set('page',pageId);editingEntry=null;drawPages();drawSide()}paint(runtime)}catch{}
}
// Preview playback lives in the engine (preview.cue); the stage just chooses which frames to draw.
async function previewCue(args){try{ensureStageView();await command('preview.cue',args);viewSource='preview';paint(runtime)}catch{}}
async function stopPreview(){viewSource='live';try{await command('preview.stop')}catch{}paint(runtime)}
async function sendPreviewLive(){try{await command('preview.go_live',{requestId:uid('ui')});viewSource='live';standby=null;paint(runtime)}catch{}}
// Shift+Space in Blind: what is previewed goes live, else the next entry plays live.
function goLive(){if(runtime?.preview?.saved)sendPreviewLive();else go(standby,true)}
// One banner for both: Preview (amber) shows a cue that is not live; Blind (violet) shows edits that are not live.
function drawPreviewBanner(r){
 const banner=$('#previewBanner'),p=r.preview,b=r.blind?.enabled,changed=r.blind?.fixtures.length??0,fxp=r.fxPreview;
 if(fxp){document.body.classList.toggle('viewing-preview',viewSource==='preview');document.body.classList.toggle('blind',!!b);document.body.classList.add('fx-preview');banner.hidden=false;
  const key=['fx',fxp.preset,fxp.fixtures.length,viewSource].join('|');if(banner.dataset.key!==key){banner.dataset.key=key;
   banner.innerHTML=`<span class="pv-tag fx">${icon('spark')}Effect</span><span class="pv-name"><strong>${esc(fxp.name)}</strong><small>${fxp.fixtures.length} fixture${fxp.fixtures.length===1?'':'s'} · not live</small></span><div class="segmented small"><button data-source="live" class="${viewSource==='live'?'active':''}">Live</button><button data-source="preview" class="${viewSource==='preview'?'active':''}">Preview</button></div><button class="chip-button go" id="fxBannerApply">${icon('go')}Apply live</button><button class="round-button small" id="fxBannerCancel" aria-label="Discard effect preview" title="Discard">${icon('close')}</button>`;
   $$('[data-source]').forEach(x=>x.onclick=()=>{viewSource=x.dataset.source;paint(runtime)});$('#fxBannerApply').onclick=applyFxPreview;$('#fxBannerCancel').onclick=cancelFx}
  return}
 document.body.classList.remove('fx-preview');
 if(!p&&!b&&viewSource==='preview')viewSource='live';
 document.body.classList.toggle('viewing-preview',!!(p||b)&&viewSource==='preview');document.body.classList.toggle('blind',!!b);banner.hidden=!(p||b);if(!(p||b))return;
 const name=p?(p.page?entryName(show.pages.find(x=>x.id===p.page)?.cues.find(e=>e.id===p.entry))??p.name:p.name):'Over the live look';
 const key=[p?.id,p?.entry,p?.saved,b,changed>0,viewSource].join('|');if(banner.dataset.key!==key){banner.dataset.key=key;
  banner.innerHTML=`<span class="pv-tag ${b?'blind':''}">${icon(b?'blind':'eye')}${b?'Blind':'Preview'}</span><span class="pv-name"><strong>${esc(name)}</strong><small id="pvMeta"></small></span><div class="segmented small"><button data-source="live" class="${viewSource==='live'?'active':''}">Live</button><button data-source="preview" class="${viewSource==='preview'?'active':''}">${b?'Blind':'Preview'}</button></div>${b&&page()?`<button class="chip-button" id="pvRecord" title="Record the blind look into ${esc(page().name)}">${icon('record')}Record</button>`:''}${b&&p?.saved?`<button class="chip-button go" id="pvLive" title="Play the previewed cue live (Shift+Space)">${icon('go')}Send to live</button>`:''}${b?`<button class="chip-button go" id="pvApply" ${changed?'':'disabled'} title="Fade the blind changes onto the live lights">${icon('go')}Apply live</button>`:p?.saved?`<button class="chip-button go" id="pvLive">${icon('go')}Send to live</button>`:''}<button class="round-button small" id="pvClose" aria-label="${b?'Leave blind':'Stop preview'}" title="${b?'Leave blind (changes are kept)':'Stop preview'}">${icon('close')}</button>`;
  $$('[data-source]').forEach(x=>x.onclick=()=>{viewSource=x.dataset.source;paint(runtime)});
  if($('#pvLive'))$('#pvLive').onclick=sendPreviewLive;if($('#pvRecord'))$('#pvRecord').onclick=recordDialog;
  if($('#pvApply'))$('#pvApply').onclick=()=>quiet(command('blind.apply',{}).then(()=>toast(show.playback.blindFade?`Blind changes fading onto the live lights over ${show.playback.blindFade} s.`:'Blind changes are live.')));
  $('#pvClose').onclick=b?()=>setBlind(false):stopPreview}
 setText($('#pvMeta'),b?`${changed} fixture${changed===1?'':'s'} changed${p?' · over '+p.name:''} · not live`:`${p.fading?'Fading in · ':''}${format(p.elapsed)} / ${format(p.duration)} · not live`);
}
async function setBlind(on){try{await command('blind.set',{enabled:on});viewSource=on?'preview':(runtime.preview?'preview':'live');if(!on&&runtime.blind.fixtures.length)toast('Blind changes are kept. Turn Blind on again to continue, or Clear them.');drawSide();paint(runtime)}catch{}}
async function newPage(){const id=uid('page');await command('page.save',{page:{id,name:`Page ${show.pages.length+1}`,color:PAGE_COLORS[show.pages.length%PAGE_COLORS.length],cues:[]}});pageId=id;store.set('page',id);if(mode!=='build')setMode('build');side='cues';drawAll();setTimeout(()=>$('#pageName')?.select(),50)}

// ── Programmer (build) and override (show) ──
function selectionInfo(){
 const fixtures=show.fixtures.filter(f=>selected.includes(f.id)),movers=fixtures.filter(f=>MOVERS.includes(f.profile)),profiles=[...new Set(movers.map(f=>f.profile))];
 return {fixtures,one:fixtures.length===1?fixtures[0]:null,movers,hasMover:movers.length>0,hasMH7:profiles.includes('mh7'),has200:profiles.includes('beam200'),has7R:profiles.includes('beam7r'),wheelFixtures:fixtures.filter(f=>WHEEL.includes(f.profile)),lampFixtures:fixtures.filter(f=>schema.profiles[f.profile]?.lampControl),switches:fixtures.filter(f=>f.profile==='switch'),allSwitches:fixtures.length>0&&fixtures.every(f=>f.profile==='switch'),moverProfile:profiles.length===1?profiles[0]:null,washes:fixtures.filter(f=>!MOVERS.includes(f.profile)),st:current()};
}
function programmerPanel(){
 if(!selected.length)return `<div class="panel-empty">${icon('target')}<p>Click fixtures on the stage, or pick a group above it.</p></div>`;
 const info=selectionInfo();
 if(info.fixtures.every(f=>f.profile==='unknown')&&progTab!=='patch'&&progTab!=='stage')return headerHTML(info)+`<div class="prog-tabs"><button data-prog="look" class="active"><span data-icon="info"></span><span>Status</span></button><button data-prog="stage"><span data-icon="stage"></span><span>Stage</span></button><button data-prog="patch"><span data-icon="patch"></span><span>Patch</span></button></div><div class="prog-body"><div class="panel-empty">${icon('warning')}<p>Patch recorded. The channel personality is unverified, so physical output is disabled. Use the working Hog DMX values or an exact profile to identify dimmer, shutter, color, movement and control channels.</p></div></div>`;
 if(aligning&&info.one?.id===aligning.id)return headerHTML(info)+alignmentHTML(info.one);
 if(aligning)cancelAlignment();
 const tabs=[['look','palette','Look'],...(info.hasMover?[['beam','beam','Beam'],['position','position','Position']]:[]),['effects','spark','Effects'],['stage','stage','Stage'],['patch','patch','Patch']];
 if(!tabs.some(t=>t[0]===progTab))progTab='look';
 const body={look:()=>secSwitch(info)+(info.allSwitches?'':secIntensity(info)+secColor(info)),beam:()=>secBeam(info)+secLamp(info),position:()=>secPosition(info,true),effects:()=>secEffects(info),stage:()=>secStage(info),patch:()=>secPatch(info)}[progTab]();
 return headerHTML(info)+`<div class="prog-tabs">${tabs.map(([id,ic,label])=>`<button data-prog="${id}" class="${progTab===id?'active':''}" title="${label}"><span data-icon="${ic}"></span><span>${label}</span></button>`).join('')}</div><div class="prog-body">${body}</div>`;
}
function overridePanel(){
 const info=selectionInfo(),tabs=`<div class="prog-tabs two">${[['props','sliders','Properties'],['effects','spark','Effects']].map(([id,ic,l])=>`<button data-ovtab="${id}" class="${ovTab===id?'active':''}"><span data-icon="${ic}"></span><span>${l}</span></button>`).join('')}</div>`;
 return headerHTML(info,true)+tabs+`<div class="prog-body override">${ovTab==='effects'?secEffects(info):secSwitch(info)+(info.allSwitches?'':secIntensity(info)+secColor(info,true))+(info.hasMover?secPosition(info,false)+secBeam(info,true):'')}</div>`;
}
// ── Effects: layered on the current look; preview first (visualizer only) or straight to live ──
// Built-ins from the schema plus the show's custom presets (custom:true), same shape as the engine's allPresets().
function allPresets(){const cat={intensity:'intensity',color:'color',position:'movement'},out={};for(const [k,v] of Object.entries(schema.presets))if(!v.custom)out[k]=v;for(const p of show.presets??[]){const layer=presetLayer(p,schema.effects);out[p.id]={duration:20,loop:true,...p,category:cat[layer],movers:layer==='position',custom:true}}return out}
const fxPresetsFor=info=>Object.entries(allPresets()).filter(([,p])=>{const layer=presetLayer(p,schema.effects);return layer&&(layer!=='position'||info.hasMover)});
const fxSlider=(key,label,ic,value,[min,max])=>`<div class="slider"><span class="slider-icon" data-icon="${ic}"></span><div class="slider-body"><div class="slider-head"><label>${label}</label></div><input type="range" data-fxparam="${key}" min="${min}" max="${max}" step="${(max-min)/200}" value="${value}"></div></div>`;
function secEffects(info){
 const presets=fxPresetsFor(info),pv=runtime.fxPreview,running=runtime.fx.filter(x=>x.fixtures.some(id=>selected.includes(id)));
 const active=new Set(running.map(x=>x.preset));
 let html=`<div class="seg-row"><div class="segmented wide"><button data-fxmode="preview" class="${fxMode==='preview'?'active':''}">${icon('eye')}Preview first</button><button data-fxmode="live" class="${fxMode==='live'?'active':''}">${icon('go')}Straight to live</button></div></div>`;
 html+=[['intensity','Intensity'],['color','Color'],['movement','Movement']].map(([c,label])=>{const list=presets.filter(([,p])=>p.category===c);return list.length?`<h4 class="fx-cat">${label}</h4><div class="fx-grid">${list.map(([id,p])=>`<button class="fx-tile ${active.has(id)?'active':''} ${pv?.preset===id?'previewing':''} ${p.custom?'custom':''}" data-fx="${esc(id)}" title="${esc((p.custom?'Custom · ':'')+(p.description??(p.effect==='code'?'Code effect written by the assistant':schema.effects[p.effect]?.description??'')))}${p.custom?' · right-click to delete':''}">${icon(p.icon)}<span>${esc(p.name)}</span>${p.effect==='code'?'<b class="code-badge">code</b>':p.custom?'<b class="custom-dot" aria-label="custom"></b>':''}</button>`).join('')}</div>`:''}).join('');
 if(!info.hasMover)html+=`<p class="hint">Movement effects appear when moving heads are selected.</p>`;
 const cur=pv??running.at(-1);
 if(cur){const params=cur.params,strobe=cur.effect==='strobe';
  html+=`<div class="fx-controls"><div class="fx-now"><strong>${esc(cur.name)}</strong><small class="${pv?'pv':'live'}">${pv?'Previewing · not live':'Live'} · ${cur.fixtures.length} fixtures</small></div>`
   +fxSlider('speed','Speed','speed',strobe?params.frequency??3:params.speed??1,strobe?[.25,6]:[.05,4])
   +(cur.layer==='position'?fxSlider('size','Size','zoom',params.panAmplitude??.04,[.005,.2]):fxSlider('brightness','Level','sun',params.brightness??.8,[0,1]))
   +(cur.layer==='color'&&cur.effect!=='rainbow'?`<div class="fx-colors"><label>${icon('palette')}A<input type="color" data-fxcolor="color" value="${esc(params.color??'#ffffff')}"></label><label>B<input type="color" data-fxcolor="secondary" value="${esc(params.secondary??'#9955ee')}"></label></div>`:'')
   +(cur.effect==='code'&&Object.keys(params.args??{}).length?`<div class="fx-args"><h5>Settings</h5><div class="form-grid">${argInputs(params.args,'data-fxarg')}</div>${show.presets?.some(x=>x.id===cur.preset)?`<button class="text-button" id="fxSaveArgs">${icon('save')}Keep these settings in “${esc(cur.name)}”</button>`:''}</div>`:'')
   +`<div class="editor-actions">${pv?`<button class="primary go-fill" id="fxApplyBtn">${icon('go')}Apply live</button><button class="ghost-button" id="fxDiscard">Discard</button>`:''}<button class="text-button" id="fxSaveCustom">${icon('save')}Save as custom effect</button></div></div>`}
 if(running.length)html+=`<h4 class="fx-cat">Running live</h4><div class="pool-list fx-running">${running.map(x=>`<div class="pool-row"><span class="pill-icon">${icon(allPresets()[x.preset]?.icon??'spark')}</span><strong>${esc(x.name)}</strong><small>${x.fixtures.length} fixtures</small><button class="round-button small danger" data-fx-stop="${esc(x.id)}" title="Stop this effect" aria-label="Stop ${esc(x.name)}">${icon('stop')}</button></div>`).join('')}</div>`;
 return section('Effects','spark',html+`<p class="hint">Effects layer on the current look: movement circles where heads already point, intensity pulses the current level, color recolors. Save (GO bar) adds them to the cue.</p>`);
}
// A code effect's params.args as controls: sliders for 0–1, number fields, colour wells, checkboxes (desk-ux.js argControls).
const argInputs=(args,attr)=>argControls(args).map(c=>{const lab=esc(argLabel(c.key)),k=esc(c.key);return c.kind==='slider'?`<label class="mini arg"><span>${lab}<output data-arg-read="${k}">${+c.value.toFixed(2)}</output></span><input type="range" min="0" max="1" step="0.01" ${attr}="${k}" value="${c.value}"></label>`:c.kind==='number'?`<label class="mini arg"><span>${lab}</span><input type="number" step="any" ${attr}="${k}" value="${c.value}"></label>`:c.kind==='color'?`<label class="mini arg color"><span>${lab}</span><input type="color" ${attr}="${k}" value="${esc(c.value)}"></label>`:c.kind==='check'?`<label class="check arg"><input type="checkbox" ${attr}="${k}" ${c.value?'checked':''}>${lab}</label>`:`<label class="mini arg"><span>${lab}</span><input type="text" value="${esc(JSON.stringify(c.value))}" readonly></label>`}).join('');
const argValue=el=>el.type==='checkbox'?el.checked:el.type==='color'?el.value:+el.value;
// Wire arg controls: each change calls onArg(key, value); range readouts follow the slider.
function bindArgInputs(attr,onArg){for(const el of $$(`[${attr}]`)){const k=el.getAttribute(attr),fire=()=>{const v=argValue(el);if(el.type==='range')setText(el.closest('label')?.querySelector('output'),String(+v.toFixed(2)));onArg(k,v)};if(el.type==='number')el.onchange=fire;else el.oninput=el.onchange=fire}}
// Save the effect being previewed (or the newest running one) as a custom preset in the show library.
function customEffectDialog(){
 const cur=runtime.fxPreview??runtime.fx.filter(x=>x.fixtures.some(id=>selected.includes(id))).at(-1);if(!cur)return toast('Preview or run an effect first.');
 const base=allPresets()[cur.preset];let chosen=base?.icon??'spark';
 dialog('Save custom effect',`<p class="hint">Saves ${esc(schema.effects[cur.effect]?.name??cur.effect)} with its current settings to this show's effects library. It shows up in the Effects tab for any matching selection, and agents can use it too.</p><label class="mini"><span>Name</span><input id="customName" type="text" maxlength="100" value="${esc(base&&!base.custom?base.name+' · mine':cur.name)}"></label><label class="mini"><span>Description</span><input id="customDesc" type="text" maxlength="300" placeholder="Optional"></label><h3>Icon</h3><div class="icon-picker">${ICONS.map(n=>`<button class="icon-pick ${n===chosen?'active':''}" data-icon-pick="${n}" title="${n}">${icon(n)}</button>`).join('')}</div><div class="dialog-actions"><button class="primary" id="customSave">${icon('save')}Save effect</button></div>`);
 $$('[data-icon-pick]').forEach(b=>b.onclick=()=>{chosen=b.dataset.iconPick;$$('[data-icon-pick]').forEach(x=>x.classList.toggle('active',x===b))});
 $('#customSave').onclick=async()=>{const name=$('#customName').value.trim();if(!name)return toast('Name the effect first.');const desc=$('#customDesc').value.trim();
  const code=cur.effect==='code'?show.presets?.find(x=>x.id===cur.preset)?.params.code:null;if(cur.effect==='code'&&!code)return toast('This code effect was started without a saved preset, so the desk cannot see its code. Ask the assistant to save it as a preset.','error');
  try{const id=uid('fx');await command('preset.save',{preset:{id,name,icon:chosen,effect:cur.effect,params:{...cur.params,...(code?{code}:{})},...(cur.effect==='code'&&cur.layer?{layer:cur.layer}:{}),...(desc?{description:desc}:{})}});$('#dialog').close();toast(`“${name}” saved to the effects library.`);drawSide()}catch{}};
}
async function runFx(preset){
 // Going straight to live drops any open preview so the controls follow the effect just touched.
 try{if(fxMode==='preview'){await command('fx.preview',{fixtures:selected,preset});viewSource='preview';ensureStageView()}else{if(runtime.fxPreview){await command('fx.cancel');viewSource=runtime.preview||runtime.blind?.enabled?'preview':'live'}await command('fx.apply',{fixtures:selected,preset})}drawSide()}catch{}
}
// Slider edits re-send the same effect: the engine keeps its phase, so it changes smoothly.
const liveFx=createLiveControl((_k,values)=>{const pv=runtime.fxPreview,cur=pv??runtime.fx.filter(x=>x.fixtures.some(id=>selected.includes(id))).at(-1);if(!cur)return Promise.resolve();
 const params={...cur.params};for(const [k,v] of Object.entries(values)){if(k==='speed'&&cur.effect==='strobe')params.frequency=v;else if(k.startsWith('arg:'))params.args={...(params.args??{}),[k.slice(4)]:v};else if(k==='size'){const ratio=(cur.params.tiltAmplitude??v*.6)/Math.max(.001,cur.params.panAmplitude??v);params.panAmplitude=v;params.tiltAmplitude=Math.min(.2,v*ratio)}else params[k]=v}
 return pv?command('fx.preview',{fixtures:cur.fixtures,...(cur.preset?{preset:cur.preset}:{effect:cur.effect}),params}):command('fx.apply',{fixtures:cur.fixtures,...(cur.preset?{preset:cur.preset}:{effect:cur.effect}),params,fade:0})});
async function applyFxPreview(){try{await command('fx.apply',{});viewSource=runtime.preview||runtime.blind?.enabled?'preview':'live';toast(show.playback.blindFade?`Effect fading in live over ${show.playback.blindFade} s.`:'Effect is live.');drawSide()}catch{}}
async function cancelFx(){try{await command('fx.cancel');viewSource=runtime.preview||runtime.blind?.enabled?'preview':'live';drawSide()}catch{}}
function headerHTML(info,override=false){
 const overridden=selected.filter(id=>progOverrides(runtime)[id]).length;
 return `<div class="prog-head">${override?`<button class="round-button small" id="backToCues" aria-label="Back to cue list" data-icon="left"></button>`:''}<div><h2>${esc(selectionTitle())}</h2><small>${overridden?`<span class="dot-live"></span>${overridden} ${runtime.blind?.enabled?'changed in blind':'overridden'}`:runtime.blind?.enabled?'Blind · edits are not live':mode==='show'?'Following the cue':'Following the cue'}</small></div><button class="chip-button" id="releaseSelected" ${overridden?'':'disabled'} title="Fade these fixtures back to the cue"><span data-icon="release"></span>Clear</button></div>`;
}
const attrRead=(key,value)=>key==='prismRotation'?(Math.abs(value)<.005?'Stopped':`${value>0?'CW':'CCW'} ${Math.round(Math.abs(value)*100)}%`):key.startsWith('colorWheel')?`${Math.round(value)} DMX`:key==='pan'||key==='tilt'?String(Math.round(value*255)):Math.round(value*100)+'%';
const slider=(key,label,ic,value,{min=0,max=1,step=.01,big=false}={})=>{const pos=key==='pan'||key==='tilt',scale=pos?255:1;return `<div class="slider ${big?'big':''}"><span class="slider-icon" data-icon="${ic}" title="${label}"></span><div class="slider-body"><div class="slider-head"><label for="attr-${key}">${label}</label><output data-read="${key}">${attrRead(key,value)}</output></div><input id="attr-${key}" data-attr="${key}" type="range" min="${min*scale}" max="${max*scale}" step="${pos?1:step}" value="${value*scale}"></div></div>`};
const section=(title,ic,inner,extra='')=>`<section class="prop"><h3><span data-icon="${ic}"></span>${title}${extra}</h3>${inner}</section>`;
// Fog (vertical foggers, profile fogjett): a Fog level (ch1) of its own, beside Level (LED brightness), plus Flash fog (fog.flash):
// full fog on the selected foggers until pressed again (turns itself off after 30 s). Live only, never recorded.
function secIntensity({st,fixtures}){const v=progOverrides(runtime)[selected[0]]?.intensity??(runtime.master?st.intensity/runtime.master:0),fog=fixtures.filter(f=>['fogjett','cloud9'].includes(f.profile)),fogLevel=progOverrides(runtime)[fog[0]?.id]?.fog??runtime.frames.find(x=>x.id===fog[0]?.id)?.fog??0,flashing=fog.some(f=>runtime.fogFlash?.ids.includes(f.id)),low=fixtures.filter(f=>f.profile==='cloud9'),fanLevel=progOverrides(runtime)[low[0]?.id]?.fan??runtime.frames.find(x=>x.id===low[0]?.id)?.fan??0;
 return section('Intensity','sun',slider('intensity','Level','sun',v,{big:true})+`<div class="quick-levels">${[0,25,50,75,100].map(n=>`<button class="pill" data-level="${n/100}">${n?n+'%':'Off'}</button>`).join('')}</div>`+(fog.length?slider('fog',`Fog · ${fog.length} unit${fog.length===1?'':'s'}`,'haze',fogLevel)+(low.length?slider('fan',`Fan speed · ${low.length} low fog`,'speed',fanLevel):'')+`<button id="fogFlash" class="chip-button wide ${flashing?'active':''}" aria-pressed="${flashing}">${icon('haze')}${flashing?'Flash fog on · press to stop':'Flash fog'}</button><p class="hint">Fog sets the fog amount; Level and Colour set the LEDs. Flash fog gives full fog until pressed again (off by itself after 30 s). Blackout and the grand master stop fog.</p>`:'')+dmxTestHTML(fixtures))}
// DMX test (dmx.test / dmx.clear): raw values on each channel of the selected fixtures (one type), sent over everything while
// armed, never saved. For bringing up a fixture whose profile does not respond (Fog Fury Jett, 2026-11-29).
function dmxTestHTML(fixtures){const profs=[...new Set(fixtures.map(f=>f.profile))],n=profs.length===1?schema.profiles[profs[0]]?.channels??0:0;if(!n||n>24)return '';const cur=runtime.dmxTest?.[fixtures[0].id]??{},on=fixtures.some(f=>runtime.dmxTest?.[f.id]);
 return `<details class="more dmx-test" ${on?'open':''}><summary>${icon('sliders')}DMX test${on?' · sending':''}</summary><p class="hint">Raw values for channels 1–${n} of ${fixtures.length===1?esc(fixtures[0].id):fixtures.length+' fixtures'}, over everything, while output is armed. Not saved. Leave a box empty to keep what the show sends.</p><div class="dmx-grid">${Array.from({length:n},(_,i)=>`<label class="mini"><span>Ch ${i+1}</span><input type="number" min="0" max="255" step="1" data-dmx-ch="${i+1}" value="${cur[i+1]??''}"></label>`).join('')}</div><div class="dialog-actions"><button class="chip-button" id="dmxClear">Clear</button><button class="chip-button primary" id="dmxSend">Send</button></div></details>`}
function secColor(info,compact=false){
 const {st,hasMover,moverProfile,washes}=info,wheel=hasMover&&!washes.length&&moverProfile?COLOR_WHEELS[moverProfile]:null;
 // A palette with emitter values (Hog CTB/CTO) shows its tint and a short label, so CTB is not mistaken for white.
const palTint=p=>{const c=[1,3,5].map(i=>parseInt(p.color.slice(i,i+2),16)/255),a=p.amber??0,m=p.mint??0,t=c.map((v,i)=>Math.min(1,v*(1-.35*m)+m*[.55,.95,.7][i]*.35+a*[1,.55,0][i]*.35));return '#'+t.map(v=>Math.round(v*255).toString(16).padStart(2,'0')).join('')};
const swatch=(hex,title,attr='data-color',pal='')=>{const p=pal&&show.palettes.find(x=>x.id===pal),em=p&&(p.amber!==undefined||p.mint!==undefined);return `<button class="swatch ${em?'labelled':''}" ${attr}="${esc(hex)}" ${pal?`data-pal="${esc(pal)}"`:''} style="--c:${esc(em?palTint(p):hex)}" title="${esc(title)}" aria-label="${esc(title)}">${em?`<b>${esc(p.name.split(/[\s·]/)[0].slice(0,3))}</b>`:''}</button>`};
 let html=wheel?`<div class="swatches">${wheel.map(([hex])=>swatch(hex,'Wheel color')).join('')}</div><p class="hint">Wheel colors this fixture can actually make.</p>`:'';
 if(!info.fixtures.every(f=>['beam200','beam7r'].includes(f.profile)))html+=`<div class="swatches">${[{id:'white',name:'White',color:'#ffffff'},...show.palettes.filter(p=>p.id!=='white'&&p.color.toLowerCase()!=='#ffffff')].map(p=>`<span class="palette-chip">${swatch(p.color,p.name,'data-color',p.id)}${mode==='build'&&p.id!=='white'&&show.palettes.some(x=>x.id===p.id)?`<button class="x" data-delete-palette="${esc(p.id)}" aria-label="Delete ${esc(p.name)}">×</button>`:''}</span>`).join('')}<label class="swatch custom" title="Custom color"><input id="color" type="color" value="${hexOf(st.color)}" aria-label="Custom color"></label>${mode==='build'?`<button class="swatch add" id="savePalette" title="Save this color" aria-label="Save this color">${icon('plus')}</button>`:''}</div>`;
 if(info.wheelFixtures.length){const target=info.wheelFixtures.find(f=>f.id===selected[0])??info.wheelFixtures[0],wheel=fixtureWheel(target,runtime.frames.find(f=>f.id===target.id)),shared=sharedWheelColors(info.fixtures);
  html+=`<div class="swatches wheel-swatches">${shared.some(c=>c.entries.every(e=>e.value===0&&(e.secondary??0)===0))?'':'<button class="swatch" data-wheel-neutral style="--c:#ffffff" title="White / open · wheel 0" aria-label="White / open wheel"></button>'}${shared.map((c,i)=>`<button class="swatch" data-wheel-slot="${i}" style="--c:${esc(bandSwatch(c.bands))}" title="${esc(c.name)} · ${c.entries.map(e=>esc(e.id)+': '+e.value).join(', ')}" aria-label="${esc(c.name)}"></button>`).join('')}${mode==='build'?`<button class="swatch add" id="saveWheelColor" title="Save the wheel color you see" aria-label="Save wheel color">${icon('save')}</button>`:''}</div><p class="hint">${shared.length?'Calibrated wheel colors for these heads.':'No wheel colors saved yet — move the wheel, then save what you see.'}</p>`;
  if(!compact)html+=slider('colorWheel',`Wheel · ch ${info.has200&&info.has7R?'9 / 1':info.has200?'9':'1'}`,'palette',wheel.value,{min:0,max:info.has7R?119:127,step:1})+(info.has200?slider('colorWheel2','Colour 2 · ch 10','palette',wheel.secondary,{min:0,max:255,step:1}):'');}
 if(washes.length&&!compact)html+=slider('white',washes.some(f=>f.profile==='q120')?'Warm white':washes.every(f=>f.profile.startsWith('tetra'))?'Amber':'White','white',st.white??0)+(washes.some(f=>f.profile==='colorado')&&!hasMover?slider('zoom','Zoom','zoom',st.zoom):'');
 return section('Color','palette',html);
}
function secBeam(info,compact=false){
 const {st,hasMH7,moverProfile}=info;let html='';
 if(hasMH7&&!compact)html+=`<div class="seg-row"><div class="segmented wide"><button data-optical="beam" class="${st.opticalMode!=='spot'?'active':''}"><span data-icon="beam"></span>Beam</button><button data-optical="spot" class="${st.opticalMode==='spot'?'active':''}" title="Unverified on this rig"><span data-icon="target"></span>Spot<small>unverified</small></button></div></div>`;
 if(moverProfile){const slots=GOBOS[moverProfile]?.length??(schema.profiles[moverProfile].maxGobo??17)+1;html+=`<div class="gobo-grid ${compact?'compact':''}">${Array.from({length:slots},(_,i)=>`<button class="gobo-button ${(st.gobo??0)===i?'active':''}" data-gobo="${i}" title="${esc(goboName(moverProfile,i))}">${goboIcon(moverProfile,i)}<span>${i||'Open'}</span></button>`).join('')}</div>`}
 else html+=`<p class="hint">Select one fixture type to pick gobos — each model has its own wheel.</p>`;
 // A profile can name its prisms (prismNames), e.g. the R3s: prism 1 = 5-face narrow spread, prism 2 = 8-face, both = wide.
 const {has200,has7R}=info,single=has200||has7R,pn=moverProfile?schema.profiles[moverProfile]?.prismNames??{}:{},prisms=[[0,'Single'],[1,pn[1]??(hasMH7?'4-facet':has7R&&!has200?'8-face':has200&&!has7R?'3-face':'Prism 1')],...(single?[]:[[2,pn[2]??(hasMH7?'8-facet':'Prism 2')]]),...(hasMH7||single?[]:[[3,pn[3]??'Both']])];
 html+=`<div class="icon-choices">${prisms.map(([v,label])=>`<button class="choice ${(st.prism??0)===v?'active':''}" data-prism="${v}">${prismIcon(v)}<span>${label}</span></button>`).join('')}</div>`;
 // Prism rotation (prismRotation, −1 CCW … 0 stopped … 1 CW) for types whose encoder drives it (operator 2026-12-14: "make its beam rotate").
 if(!compact&&(st.prism??0)>0&&moverProfile&&schema.profiles[moverProfile]?.attributes?.includes('prismRotation'))html+=slider('prismRotation','Prism rotation','orbit',st.prismRotation??0,{min:-1,max:1});
 if(!compact)html+=(hasMH7?slider('zoom','Zoom','zoom',st.zoom??.5):'')+slider('focus','Focus','focus',st.focus??.5)+slider('frost','Frost','frost',st.frost??0)+(has200||has7R?slider('goboShake','Gobo shake','twinkle',st.goboShake??0):'')+(hasMH7?`<details class="more"><summary>${icon('info')}MH7 notes</summary><p>Static gobos work in Beam mode; Spot parks the wheel. Frost switches on at 50%. Colors snap to the nearest wheel slot. Preview beams are illustrative.</p></details>`:'');
 if(!compact)html+=beamPool(info);
 return section('Beam','beam',html);
}
// Beam presets (beam.capture / beam.apply): the Build Beam tab, and the Beam tab of the Position | Beam preset pool in the
// Show-mode Look panel (operator 2026-11-28: "a tab, same as position | beam").
function beamPool(info,label=true){const profs=new Set(info.movers.map(f=>f.profile)),pool=(show.beamPresets??[]).map(p=>{const fits=!p.profiles||p.profiles.some(x=>profs.has(x));return `<span class="palette-chip"><button class="pool-button ${fits?'':'dim'}" data-beam-preset="${esc(p.id)}" ${fits?'':'disabled'} title="${esc(p.profiles?'For '+p.profiles.map(x=>schema.profiles[x]?.name??x).join(', '):'Any fixture')}">${icon('beam')}<span>${esc(p.name)}</span></button>${mode==='build'?`<button class="x" data-delete-beam="${esc(p.id)}" aria-label="Delete ${esc(p.name)}">×</button>`:''}</span>`}).join('');
 return `${label?'<label class="field-label">Beam presets</label>':''}<div class="pool">${pool||'<p class="hint">No beam presets yet. Set prism, focus and frost, then save them here.</p>'}</div><div class="inline-form"><input id="beamName" type="text" placeholder="Beam name" aria-label="Beam preset name"><button id="captureBeam" class="chip-button"><span data-icon="save"></span>Save for ${info.movers.length}</button></div>`}
function prismIcon(v){const dots=v===0?[[12,12]]:v===1?[[8,8],[16,8],[8,16],[16,16]]:v===2?Array.from({length:8},(_,i)=>[12+6*Math.cos(i*Math.PI/4),12+6*Math.sin(i*Math.PI/4)]):[[12,12],...Array.from({length:6},(_,i)=>[12+7*Math.cos(i*Math.PI/3),12+7*Math.sin(i*Math.PI/3)])];return `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${dots.map(([x,y])=>`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${v===0?4:2}" fill="currentColor"/>`).join('')}</svg>`}
// Switch fixtures (plugin devices, docs/PLUGINS.md): On / Off switch them now (plugin.switch: also the programmer, so Save
// records it) and the list shows what each device itself reports, kept live by paintSwitches().
function switchState(id,r=runtime){const s=r?.switches?.[id];if(!s)return {cls:'unknown',text:'No state yet'};if(s.error)return {cls:'error',text:s.error};if(s.pending)return {cls:'pending',text:`Switching ${s.asked?'on':'off'}…`};if(s.online===false)return {cls:'offline',text:'Offline'};return s.on===true?{cls:'on',text:'On'}:s.on===false?{cls:'off',text:'Off'}:{cls:'unknown',text:'Unknown'}}
function switchStatusHTML(list){return list.map(f=>{const st=switchState(f.id);return `<div class="switch-row"><span class="sw-dot ${st.cls}"></span><span class="sw-name">${esc(f.name)}<small>${esc(f.id)}</small></span><span class="sw-text ${st.cls}">${esc(st.text)}</span></div>`}).join('')}
function secSwitch({switches}){
 if(!switches.length)return '';const armed=runtime.output.armed;
 return section('Switch','plug',`<div class="lamp-buttons"><button class="lamp switch-on" data-switch="on">${icon('sun')}<span>On</span></button><button class="lamp switch-off" data-switch="off">${icon('moon')}<span>Off</span></button></div><div id="switchStatus" class="switch-status">${switchStatusHTML(switches)}</div><p class="hint">${armed?'Output is on: switches follow the show. On / Off switch them now and set the programmer, so Save keeps it in a cue; Clear hands them back to the cues.':'Output is off: On / Off switch the devices directly. Cues and masters switch them once output is on.'} State is what each device reports.</p>`);
}
let switchKey='';
function paintSwitches(r){const el=$('#switchStatus');if(!el){switchKey='';return}const list=show.fixtures.filter(f=>f.profile==='switch'&&selected.includes(f.id)),key=JSON.stringify(list.map(f=>r.switches?.[f.id]??null));if(key===switchKey)return;switchKey=key;el.innerHTML=switchStatusHTML(list)}
function secLamp({lampFixtures}){
 if(!lampFixtures.length)return '';const armed=runtime.output.armed;
 return section('Lamp','flame',`<div class="lamp-buttons"><button class="lamp strike" data-lamp="strike" ${armed?'':'disabled'}>${icon('flame')}<span>Strike</span></button><button class="lamp douse" data-lamp="douse" ${armed?'':'disabled'}>${icon('flameOff')}<span>Douse</span></button></div><p id="lampStatus" class="hint">${armed?'Applies to selected lamp heads':'Arm output to control lamps'}</p><details class="more"><summary>${icon('info')}Lamp safety</summary><p>Lamp state is never confirmed — check the fixtures. MH7: allow 5 minutes after striking before dousing, and douse needs “Off via DMX” enabled. Follow each fixture's cooling time before restriking. Lamp commands are never saved in cues.</p></details>`);
}
// Selected moving heads with where they point now: what the on-screen pad and a USB joystick steer.
function moverTargets(){return selected.map(id=>{const f=fixture(id),p=runtime.frames.find(f=>f.id===id);return MOVERS.includes(f?.profile)&&p?{id,position:{pan:p.pan,tilt:p.tilt},calibration:f.calibration}:null}).filter(Boolean)}
function secPosition(info,full){
 const {st,one}=info,c=one?.calibration;
 const pool=show.points.map(p=>{const has=selected.some(id=>p.positions[id]);return `<span class="palette-chip"><button class="pool-button ${has?'':'dim'}" data-point="${esc(p.id)}" ${has?'':'disabled'} title="${Object.keys(p.positions).length} fixtures">${icon('target')}<span>${esc(p.name)}</span></button>${mode==='build'?`<button class="x" data-delete-point="${esc(p.id)}" aria-label="Delete ${esc(p.name)}">×</button>`:''}</span>`}).join('');
 const tabs=!full,beamTab=tabs&&presetPool==='beam';
 let html=(tabs?`<div class="seg-row"><div class="segmented wide"><button data-preset-pool="position" class="${beamTab?'':'active'}"><span data-icon="target"></span>Position</button><button data-preset-pool="beam" class="${beamTab?'active':''}"><span data-icon="beam"></span>Beam</button></div></div>`:'')+(beamTab?beamPool(info,false):`<div class="pool">${pool||'<p class="hint">No saved positions yet.</p>'}</div><div class="inline-form"><input id="pointName" type="text" placeholder="Position name" aria-label="Position name"><button id="capturePoint" class="chip-button"><span data-icon="save"></span>Save for ${info.movers.length}</button></div>`)+`<button id="setHome" class="chip-button wide" title="Make where these heads point now their home position, replacing the old home"><span data-icon="target"></span>Set current position as home (${info.movers.length})</button>`;
 html+=`<div class="seg-row"><div class="segmented"><button data-position-mode="joystick" class="${positionMode==='joystick'?'active':''}"><span data-icon="joystick"></span>Joystick</button><button data-position-mode="sliders" class="${positionMode==='sliders'?'active':''}"><span data-icon="sliders"></span>Fine</button></div>${positionMode==='joystick'?`${runtime.joystick?`<span class="usb-stick" title="USB joystick: the stick steers the selected moving heads. Buttons 3/4 select the next/previous head, 6/1/5 set Fine/Normal/Fast.">${icon('joystick')}${esc(runtime.joystick.name)} · ${esc({fine:'Fine',normal:'Normal',fast:'Fast'}[runtime.joystick.speed]??'Normal')}</span>`:''}<div class="segmented small">${[['.025','Fine'],['.1','Normal'],['.25','Fast']].map(([v,l])=>`<button data-joy-speed="${v}" class="${String(joystickSpeed)===v.replace(/^\./,'0.')||joystickSpeed===+v?'active':''}">${l}</button>`).join('')}</div>`:''}</div>`;
 html+=positionMode==='joystick'?`<div id="joystick" class="joystick" tabindex="0" role="group" aria-label="Pan and tilt joystick. Hold and drag, or hold arrow keys."><span class="joy-up">${icon('up')}</span><span class="joy-down">${icon('down')}</span><span class="joy-left">${icon('left')}</span><span class="joy-right">${icon('right')}</span><span class="joystick-knob"></span></div>`
  :slider('pan','Pan','orbit',st.pan,{min:c?.panRange[0]??0,max:c?.panRange[1]??1,step:.0001})+slider('tilt','Tilt','up',st.tilt,{min:c?.tiltRange[0]??0,max:c?.tiltRange[1]??1,step:.0001});
 if(full&&info.movers.some(f=>['rogue','beam200'].includes(f.profile)))html+=slider('movementSpeed','Motor speed','speed',st.movementSpeed??1);
 return section('Position','position',html);
}
function secStage({one,hasMover,st}){
 if(!one)return `<div class="panel-empty small"><p>Select a single fixture to place it on the stage model or align its beam.</p></div>`;
 const pos=one.position;
 let html=section('Placement','stage',`<div class="nudge"><div class="nudge-pad">${[['x',-1,'left','Stage left'],['z',-1,'up','Upstage'],['z',1,'down','Downstage'],['x',1,'right','Stage right']].map(([axis,dir,ic,label])=>`<button class="round-button" data-nudge="${axis}" data-dir="${dir}" title="${label}" aria-label="${label}">${icon(ic)}</button>`).join('')}<span class="nudge-center">${icon('target')}</span></div><div class="nudge-height"><button class="round-button" data-nudge="y" data-dir="1" title="Raise" aria-label="Raise">${icon('up')}</button><span>Height</span><button class="round-button" data-nudge="y" data-dir="-1" title="Lower" aria-label="Lower">${icon('down')}</button></div><div class="segmented small vertical">${['.1','.5','1'].map(v=>`<button data-step="${v}" class="${nudgeStep===+v?'active':''}">${v} m</button>`).join('')}</div></div><div class="xyz">${pos.map((v,i)=>`<label><span>${'XYZ'[i]}</span><input data-place="${i}" type="number" step=".1" min="-50" max="50" value="${v}"></label>`).join('')}</div><p class="hint">Meters · −Z is upstage. Moves the preview only; the real light and patch are unchanged.</p>`);
 if(hasMover){const c=one.calibration;html+=section('Beam alignment','target',`<button id="beginAlignment" class="chip-button wide"><span data-icon="target"></span>Hold real pose &amp; align preview</button><p class="hint">${c.alignment?'Aligned · '+esc(c.alignment.name):'Preview aim is not calibrated.'}</p><details class="more"><summary>${icon('sliders')}Limits &amp; home</summary><div class="two-col">${[['panMin','Pan min',c.panRange[0]],['panMax','Pan max',c.panRange[1]],['tiltMin','Tilt min',c.tiltRange[0]],['tiltMax','Tilt max',c.tiltRange[1]]].map(([id,l,v])=>`<label class="mini"><span>${l}</span><input id="${id}" type="number" step=".001" min="0" max="1" value="${v}"></label>`).join('')}</div><label class="check"><input id="reviewed" type="checkbox" ${c.reviewed?'checked':''}>Checked on the real fixture</label><button id="saveCalibration" class="chip-button wide"><span data-icon="save"></span>Save limits &amp; current home (tilt ${Math.round(st.tilt*255)})</button></details>`)}
 return html;
}
let nudgeStep=.1;
function secPatch({one}){
 if(!one)return `<div class="panel-empty small"><p>Select a single fixture to edit its patch.</p></div>`;
 if(one.profile==='switch')return section('Device','plug',`<div class="patch-card"><strong>${esc(schema.profiles.switch.name)}</strong><span class="ok">${esc(one.device.plugin)} · ${esc(one.device.id)}</span></div><label class="mini"><span>Label</span><input id="switchName" type="text" maxlength="100" value="${esc(one.name)}"></label><label class="check-row"><input type="checkbox" id="switchHold" ${one.device.onBlackout==='hold'?'checked':''}> Keep on through blackout (fans)</label><button id="saveSwitch" class="chip-button wide"><span data-icon="save"></span>Save</button><p class="hint">No DMX: this device is reached by its plugin. ☰ → Plugins lists every device and its state.</p>`);
 return section('Patch','patch',`<div class="patch-card"><strong>${esc(schema.profiles[one.profile].name)}</strong><span class="${one.verified?'ok':'warn'}">${one.verified?'Verified profile':'Unverified · preview only'}</span></div><label class="mini"><span>Label</span><input id="patchName" type="text" value="${esc(one.name)}"></label><div class="two-col"><label class="mini"><span>Hog universe</span><input id="patchUniverse" type="number" min="0" max="512" value="${one.universe}"></label><label class="mini"><span>Start address</span><input id="patchAddress" type="number" min="0" max="512" value="${one.address}"></label></div><button id="savePatch" class="chip-button wide"><span data-icon="save"></span>Save patch</button><p class="hint">Patch edits need preview mode. Don't invent channel maps — verify against the manufacturer manual.</p>`);
}
const liveFixture=createLiveControl((ids,values)=>{ensureStageView();return command('fixture.set',{ids,values})});
const liveMaster=createLiveControl((_ids,values)=>command('master.set',{value:values.value}));
function bindProgrammer(){
 const info=show&&selected.length?selectionInfo():null;
 $$('[data-prog]').forEach(b=>b.onclick=()=>{progTab=b.dataset.prog;drawSide()});
 if($('#backToCues'))$('#backToCues').onclick=()=>{side='cues';drawSide()};
 if($('#releaseSelected'))$('#releaseSelected').onclick=()=>quiet(command('override.release',{ids:selected.filter(id=>progOverrides(runtime)[id])}).then(()=>drawSide()));
 $$('[data-ovtab]').forEach(b=>b.onclick=()=>{ovTab=b.dataset.ovtab;drawSide()});
 $$('[data-fxmode]').forEach(b=>b.onclick=()=>{fxMode=b.dataset.fxmode;store.set('fxMode',fxMode);drawSide()});
 $$('[data-fx]').forEach(b=>{b.onclick=()=>runFx(b.dataset.fx);const p=allPresets()[b.dataset.fx];if(p?.custom)b.oncontextmenu=e=>{e.preventDefault();confirmDialog(`Delete “${p.name}”?`,'This custom effect is removed from the library. Cues already made with it keep their effects.','Delete effect',()=>command('preset.delete',{id:b.dataset.fx}).then(()=>{drawSide();undoToast(`Deleted effect “${p.name}”.`)}))}});
 if($('#fxSaveCustom'))$('#fxSaveCustom').onclick=customEffectDialog;
 $$('[data-fxparam]').forEach(el=>el.oninput=()=>liveFx(['fx'],{[el.dataset.fxparam]:+el.value}));
 $$('[data-fxcolor]').forEach(el=>el.oninput=()=>liveFx(['fx'],{[el.dataset.fxcolor]:el.value}));
 bindArgInputs('data-fxarg',(k,v)=>liveFx(['fx'],{['arg:'+k]:v}));
 if($('#fxSaveArgs'))$('#fxSaveArgs').onclick=async()=>{const cur=runtime.fxPreview??runtime.fx.filter(x=>x.fixtures.some(id=>selected.includes(id))).at(-1),pr=show.presets?.find(x=>x.id===cur?.preset);if(!pr)return;const args={...(pr.params.args??{})};for(const el of $$('[data-fxarg]'))args[el.dataset.fxarg]=argValue(el);try{await command('preset.save',{preset:{...structuredClone(pr),params:{...pr.params,args}}});toast(`“${pr.name}” keeps these settings.`)}catch{}};
 if($('#fxApplyBtn'))$('#fxApplyBtn').onclick=applyFxPreview;if($('#fxDiscard'))$('#fxDiscard').onclick=cancelFx;
 $$('[data-fx-stop]').forEach(b=>b.onclick=()=>{const x=runtime.fx.find(x=>x.id===b.dataset.fxStop);if(x)quiet(command('fx.stop',{ids:x.fixtures}).then(drawSide))});
 if(!info)return;
 if(aligning){bindAlignment(info.one);return}
 $$('[data-attr]').forEach(el=>{const update=()=>{el.dataset.editedAt=String(performance.now());const key=el.dataset.attr,value=+el.value/(['pan','tilt'].includes(key)?255:1);setText($(`[data-read="${key}"]`),attrRead(key,value));const ids=key==='colorWheel2'?info.fixtures.filter(f=>f.profile==='beam200').map(f=>f.id):key==='colorWheel'?info.wheelFixtures.map(f=>f.id):selected;liveFixture(ids,{[key]:value})};el.oninput=update;el.onchange=update});
 $$('[data-level]').forEach(b=>b.onclick=()=>quiet(command('fixture.set',{ids:selected,values:{intensity:+b.dataset.level}}).then(drawSide)));
 $$('[data-switch]').forEach(b=>b.onclick=async()=>{const ids=info.switches.map(f=>f.id),on=b.dataset.switch==='on';$$('[data-switch]').forEach(x=>x.disabled=true);try{const r=await command('plugin.switch',{ids,on});const bad=r.results.filter(x=>!x.confirmed);if(bad.length)toast(`${bad.length===1?bad[0].name:bad.length+' switches'}: ${bad[0].error??(bad[0].online===false?'offline':'did not confirm')}`,'error')}catch{}finally{$$('[data-switch]').forEach(x=>x.disabled=false)}});
 if($('#color'))$('#color').oninput=e=>liveFixture(selected,{color:e.target.value});
 // A saved palette goes through palette.apply, which picks each fixture's profile values (Hog CTO differs per type).
 // A palette with emitter values (e.g. Hog CTB = white RGB + mint) sets them; any other color puts amber and mint back
 // under the white level, only where a palette had set them, so a plain color after CTB does not keep the mint.
 $$('[data-color]').forEach(b=>b.onclick=()=>{const p=show.palettes.find(x=>x.id===b.dataset.pal);if(p)return quiet(command('palette.apply',{id:p.id,ids:selected}));const ov=selected.map(id=>runtime?.overrides?.[id]).find(o=>o&&(o.amber!==undefined||o.mint!==undefined)),extra=p&&(p.white!==undefined||p.amber!==undefined||p.mint!==undefined)?{...(p.white!==undefined?{white:p.white}:{}),amber:p.amber??0,mint:p.mint??0}:ov?{amber:ov.white??0,mint:ov.white??0}:{};quiet(command('fixture.set',{ids:selected,values:{color:b.dataset.color,...(b.dataset.color.toLowerCase()==='#ffffff'?{white:0}:{}),...extra}}))});
 $$('[data-delete-palette]').forEach(b=>b.onclick=()=>quiet(command('palette.delete',{id:b.dataset.deletePalette}).then(()=>undoToast('Colour deleted.'))));
 if($('#savePalette'))$('#savePalette').onclick=()=>{dialog('Save color',`<div class="inline-form"><span class="swatch" style="--c:${esc($('#color').value)}"></span><input id="paletteName" type="text" placeholder="e.g. Dawn gold"><button id="paletteSave" class="primary">Save</button></div>`);$('#paletteSave').onclick=async()=>{const name=$('#paletteName').value.trim();if(!name)return toast('Name the color first.');await command('palette.save',{id:uid('palette'),name,color:hexOf(current().color)});$('#dialog').close()}};
 $$('[data-wheel-neutral]').forEach(b=>b.onclick=async()=>{try{await command('fixture.set',{ids:info.wheelFixtures.map(f=>f.id),values:{color:'#ffffff',colorWheel:0}});const extra=info.fixtures.filter(f=>f.profile==='beam200').map(f=>f.id);if(extra.length)await command('fixture.set',{ids:extra,values:{colorWheel2:0}});drawSide()}catch{}});
 $$('[data-wheel-slot]').forEach(b=>b.onclick=async()=>{const c=sharedWheelColors(info.fixtures)[+b.dataset.wheelSlot];try{for(const e of c.entries)await command('fixture.set',{ids:[e.id],values:{color:c.color,colorWheel:e.value,...(e.secondary===undefined?{}:{colorWheel2:e.secondary})}});drawSide()}catch{}});
 if($('#saveWheelColor'))$('#saveWheelColor').onclick=()=>{
  // One observation per fixture type; scope profile copies it to every head of that type.
  const sources=selected.map(id=>info.wheelFixtures.find(f=>f.id===id)).filter(Boolean).filter((f,i,all)=>all.findIndex(x=>x.profile===f.profile)===i);
  const entries=wheelEntries(sources,runtime.frames),targets=show.fixtures.filter(f=>sources.some(x=>x.profile===f.profile));
  dialog('Save wheel color',`<p class="hint">Saves the color you see for ${targets.length===1?'fixture '+esc(targets[0].id):'all '+targets.length+' matching heads'}. Each fixture type keeps its own wheel value: ${entries.map(e=>esc(e.id)+' → '+e.value+(e.secondary===undefined?'':' / '+e.secondary)).join(' · ')}</p><div class="inline-form"><input id="wheelColorSwatch" type="color" value="#ffffff" aria-label="Observed color"><input id="wheelColorName" type="text" maxlength="100" placeholder="e.g. Deep blue" aria-label="Wheel color name"><button id="wheelColorSave" class="primary">Save</button></div>`);
  $('#wheelColorName').focus();$('#wheelColorSave').onclick=async()=>{const name=$('#wheelColorName').value.trim();if(!name)return toast('Name this color first.');try{await command('fixture.colors.save',{entries,scope:'profile',name,color:$('#wheelColorSwatch').value});$('#dialog').close();toast(`Wheel color saved for ${targets.length} fixture${targets.length===1?'':'s'}, cues and agents.`)}catch{}};
 };
 const moverIds=info.movers.map(f=>f.id);
 $$('[data-optical]').forEach(b=>b.onclick=()=>quiet(command('fixture.set',{ids:info.fixtures.filter(f=>f.profile==='mh7').map(f=>f.id),values:{opticalMode:b.dataset.optical}}).then(drawSide)));
 $$('[data-gobo]').forEach(b=>b.onclick=()=>quiet(command('fixture.set',{ids:moverIds,values:{gobo:+b.dataset.gobo}}).then(drawSide)));
 if($('#dmxSend'))$('#dmxSend').onclick=async()=>{const channels=Object.fromEntries($$('[data-dmx-ch]').filter(i=>i.value!=='').map(i=>[i.dataset.dmxCh,Math.max(0,Math.min(255,Math.round(+i.value)))]));if(!Object.keys(channels).length)return toast('Type a value in at least one channel.');try{for(const id of selected)await command('dmx.test',{id,channels});toast(runtime.output.armed?`DMX test sent to ${selected.length} fixture${selected.length===1?'':'s'}.`:'Saved for the test, but output is off: nothing is sent.')}catch{}};
 if($('#dmxClear'))$('#dmxClear').onclick=async()=>{try{for(const id of selected)await command('dmx.clear',{id});$$('[data-dmx-ch]').forEach(i=>i.value='');toast('DMX test cleared.')}catch{}};
 if($('#fogFlash'))$('#fogFlash').onclick=()=>{const ids=selected.filter(id=>['fogjett','cloud9'].includes(fixture(id)?.profile)),on=!ids.some(id=>runtime.fogFlash?.ids.includes(id));if(ids.length)quiet(command('fog.flash',on?{on,ids}:{on:false}).then(drawSide))};
 $$('[data-prism]').forEach(b=>b.onclick=()=>quiet(command('fixture.set',{ids:moverIds,values:{prism:+b.dataset.prism}}).then(drawSide)));
 if($('#setHome'))$('#setHome').onclick=()=>{const ids=info.movers.map(f=>f.id);if(!ids.length)return;confirmDialog('Set home',`Make where ${ids.length} head${ids.length===1?'':'s'} point now their home position? This replaces the old home.`,'Set home',()=>command('calibration.home',{ids}).then(r=>toast(`Home set for ${r.created?.homes?.length??ids.length} head${ids.length===1?'':'s'}`)))};
 $$('[data-lamp]').forEach(b=>b.onclick=()=>quiet(command('fixture.lamp',{ids:info.lampFixtures.map(f=>f.id),action:b.dataset.lamp}).then(()=>toast('Lamp command sent for 5 seconds — check the actual lamps.'))));
 $$('[data-point]').forEach(b=>b.onclick=()=>quiet(command('point.recall',{id:b.dataset.point,ids:selected})));
 $$('[data-beam-preset]').forEach(b=>b.onclick=()=>quiet(command('beam.apply',{id:b.dataset.beamPreset,ids:moverIds}).then(drawSide)));
 $$('[data-delete-beam]').forEach(b=>b.onclick=()=>quiet(command('beam.delete',{id:b.dataset.deleteBeam}).then(()=>undoToast('Beam look deleted.'))));
 if($('#captureBeam'))$('#captureBeam').onclick=async()=>{const name=$('#beamName').value.trim();if(!name)return toast('Name this beam preset first.');if(!moverIds.length)return toast('Select moving heads first.');await command('beam.capture',{id:uid('beam'),name,ids:moverIds});toast(`Beam preset “${name}” saved.`)};
 $$('[data-delete-point]').forEach(b=>b.onclick=()=>quiet(command('point.delete',{id:b.dataset.deletePoint}).then(()=>undoToast('Position deleted.'))));
 if($('#capturePoint'))$('#capturePoint').onclick=async()=>{const name=$('#pointName').value.trim();if(!name)return toast('Name this position first.');if(!moverIds.length)return toast('Select moving heads first.');await command('point.save',{id:uid('point'),name,fixtures:moverIds});toast(`“${name}” saved for ${moverIds.length} heads.`)};
 $$('[data-position-mode]').forEach(b=>b.onclick=()=>{positionMode=b.dataset.positionMode;drawSide()});
 $$('[data-preset-pool]').forEach(b=>b.onclick=()=>{presetPool=b.dataset.presetPool;store.set('presetPool',presetPool);drawSide()});
 $$('[data-joy-speed]').forEach(b=>b.onclick=()=>{joystickSpeed=+b.dataset.joySpeed;drawSide()});
 if($('#joystick'))destroyJoystick=mountJoystick($('#joystick'),{getSpeed:()=>joystickSpeed,getTargets:moverTargets,onMove:(id,position)=>liveFixture([id],position)});
 const one=info.one;
 $$('[data-step]').forEach(b=>b.onclick=()=>{nudgeStep=+b.dataset.step;drawSide()});
 $$('[data-nudge]').forEach(b=>b.onclick=()=>{const i='xyz'.indexOf(b.dataset.nudge),position=[...one.position];position[i]=Math.round((position[i]+nudgeStep*+b.dataset.dir)*100)/100;quiet(command('fixture.place',{id:one.id,position}))});
 $$('[data-place]').forEach(el=>el.onchange=()=>quiet(command('fixture.place',{id:one.id,position:$$('[data-place]').map(e=>+e.value)})));
 if($('#beginAlignment'))$('#beginAlignment').onclick=()=>beginAlignment(one).catch(e=>toast(e.message));
 if($('#saveCalibration'))$('#saveCalibration').onclick=async()=>{const f=structuredClone(fixture(one.id)??one);f.calibration.panRange=[+$('#panMin').value,+$('#panMax').value];f.calibration.tiltRange=[+$('#tiltMin').value,+$('#tiltMax').value];f.calibration.home=[current().pan,current().tilt];f.calibration.reviewed=$('#reviewed').checked;await command('fixture.patch',{fixture:f});toast('Calibration saved.')};
 if($('#saveSwitch'))$('#saveSwitch').onclick=async()=>{try{await command('plugin.patch',{plugin:one.device.plugin,devices:[{device:one.device.id,name:$('#switchName').value.trim()||one.name,onBlackout:$('#switchHold').checked?'hold':'off'}]});toast('Switch saved.')}catch{}};
 if($('#savePatch'))$('#savePatch').onclick=async()=>{const f=structuredClone(fixture(one.id)??one);f.name=$('#patchName').value;f.address=+$('#patchAddress').value;f.universe=+$('#patchUniverse').value;await command('fixture.patch',{fixture:f});toast('Patch saved.')};
}

// ── Beam alignment (build › Stage) ──
function cancelAlignment(){aligning=null;if(stage)stage.alignmentPreview=null}
async function beginAlignment(f){
 destroyJoystick?.();destroyJoystick=null;await command('calibration.hold',{id:f.id});
 const st=runtime.frames.find(x=>x.id===f.id),a=f.calibration.alignment;
 aligning={id:f.id,actual:[st.pan,st.tilt],virtual:aimAngles(f,st.pan,st.tilt),panSign:a?.panSign??1,tiltSign:a?.tiltSign??1};
 ensureStageView();if(stage)stage.alignmentPreview=aligning;drawSide();
}
function alignmentHTML(f){
 const a=aligning;
 return `<div class="prog-body">${section('Match the real beam','target',`<p class="hint">Real pose held at pan ${Math.round(a.actual[0]*255)}, tilt ${Math.round(a.actual[1]*255)}. Let the head settle, then aim the virtual beam to match. Preview only.</p>${[0,1].map(i=>`<div class="slider"><span class="slider-icon" data-icon="${i?'up':'orbit'}"></span><div class="slider-body"><div class="slider-head"><label>${i?'Virtual tilt · 0° down':'Virtual yaw'}</label><input class="deg" data-aim-number="${i}" type="number" min="-720" max="720" step=".5" value="${+a.virtual[i].toFixed(2)}"></div><input data-aim="${i}" type="range" min="-720" max="720" step=".5" value="${+a.virtual[i].toFixed(2)}"></div></div>`).join('')}<label class="mini"><span>Alignment name</span><input id="alignmentName" value="Stage alignment" maxlength="100"></label><details class="more"><summary>${icon('sliders')}Axis direction</summary>${['pan','tilt'].map(k=>`<label class="mini"><span>${k}</span><select id="align-${k}"><option value="1">Normal</option><option value="-1">Reverse</option></select></label>`).join('')}</details><div class="editor-actions"><button id="saveAlignment" class="primary"><span data-icon="check"></span>Calibrate &amp; save</button><button id="cancelAlignment" class="text-button">Cancel</button></div><p class="hint">One-point alignment; other angles use ${f.profile==='mh7'?250:270}° tilt / ${f.profile==='beam200'?450:540}° pan travel estimates.</p>`)}</div>`;
}
function bindAlignment(f){
 const a=aligning;for(const k of ['pan','tilt']){$('#align-'+k).value=String(a[k+'Sign']);$('#align-'+k).onchange=e=>a[k+'Sign']=+e.target.value}
 const move=(i,value)=>{if(!Number.isFinite(value)||Math.abs(value)>720)return;a.virtual[i]=value;$(`[data-aim="${i}"]`).value=value;$(`[data-aim-number="${i}"]`).value=value};
 $$('[data-aim]').forEach(el=>el.oninput=()=>move(+el.dataset.aim,+el.value));$$('[data-aim-number]').forEach(el=>el.oninput=()=>move(+el.dataset.aimNumber,+el.value));
 $('#cancelAlignment').onclick=()=>{cancelAlignment();drawSide()};
 $('#saveAlignment').onclick=async()=>{try{await command('calibration.align',{...a,name:$('#alignmentName').value.trim()||'Stage alignment'});cancelAlignment();drawSide();toast('Alignment saved in the show and available to agents.')}catch{}};
}

// ── LED wall ──
function syncLedWall(){const wall=show.ledWall,item=mediaList().find(m=>m.id===wall?.media);stage?.setLedWall(wall,item)}
function drawLedTray(){
 const tray=$('#ledTray');tray.hidden=!ledOpen;$('#ledButton').classList.toggle('active',ledOpen);if(!ledOpen)return;
 const wall=show.ledWall,items=mediaList();
 const tile=m=>`<div class="media-tile ${wall.media===m.id?'active':''}"><button data-media="${esc(m.id)}" title="${esc(m.name)}">${m.kind==='video'?`<span class="video-thumb">${icon('video')}</span>`:`<img src="${esc(m.src)}" alt="">`}<span>${esc(m.name)}</span></button>${show.media.some(x=>x.id===m.id)&&mode==='build'?`<button class="x" data-delete-media="${esc(m.id)}" aria-label="Delete ${esc(m.name)}">×</button>`:''}</div>`;
 tray.innerHTML=`<div class="tray-head"><strong>${icon('screen')}LED wall</strong><span class="hint">Preview only${runtime?.output.armed?' · video paused while output is live':''}</span><div class="segmented small">${['cover','contain','stretch'].map(f=>`<button data-fit="${f}" class="${wall.fit===f?'active':''}">${f[0].toUpperCase()+f.slice(1)}</button>`).join('')}</div><label class="tray-bright" title="Brightness">${icon('sun')}<input id="ledBrightness" type="range" min="0" max="1" step=".01" value="${wall.brightness}"></label><button class="round-button small" id="ledClose" aria-label="Close" data-icon="close"></button></div><div class="media-strip"><div class="media-tile ${wall.media==='off'?'active':''}"><button data-media="off"><span class="video-thumb off">${icon('moon')}</span><span>Off</span></button></div>${items.map(tile).join('')}<div class="media-tile"><button id="addMedia"><span class="video-thumb add">${icon('upload')}</span><span>Add image or video</span></button></div></div>`;
 fillIcons(tray);
 $$('[data-media]').forEach(b=>b.onclick=()=>quiet(command('ledwall.set',{media:b.dataset.media})));
 $$('[data-delete-media]').forEach(b=>b.onclick=()=>quiet(command('media.delete',{id:b.dataset.deleteMedia})));
 $$('[data-fit]').forEach(b=>b.onclick=()=>quiet(command('ledwall.set',{fit:b.dataset.fit})));
 $('#ledBrightness').onchange=e=>quiet(command('ledwall.set',{brightness:+e.target.value}));$('#ledBrightness').oninput=e=>stage?.setLedWall({...show.ledWall,brightness:+e.target.value},mediaList().find(m=>m.id===show.ledWall.media));
 $('#ledClose').onclick=()=>{ledOpen=false;drawLedTray()};$('#addMedia').onclick=()=>$('#mediaFile').click();
}
$('#mediaFile').onchange=async e=>{
 const file=e.target.files[0];e.target.value='';if(!file)return;if(file.size>500e6)return toast('Media file exceeds 500 MB.');
 toast(`Uploading ${file.name}…`);
 try{const r=await fetch(`/api/media?name=${encodeURIComponent(file.name.replace(/\.[^.]+$/,'').slice(0,100)||'Media')}&file=${encodeURIComponent(file.name)}`,{method:'POST',headers:{'x-lights-token':token,'content-type':file.type||'application/octet-stream'},body:file});const v=await r.json();if(!r.ok)throw Error(v.error);await refresh();await command('ledwall.set',{media:v.created.media});toast('On the LED wall.')}catch(err){toast(err.message)}
};

// ── Dialogs ──
function dialog(title,html){$('#dialog').classList.remove('wide');clearInterval(patchTimer);clearInterval(netTimer);$('#dialogTitle').textContent=title;$('#dialogBody').innerHTML=html;fillIcons($('#dialogBody'));if(!$('#dialog').open)$('#dialog').showModal();const f=$('#dialogBody').querySelector('input[type=text]:not([readonly]):not([disabled]),input[type=search]:not([disabled])');if(f&&!f.closest('details:not([open]),[hidden]'))f.focus()}
$('#dialog').addEventListener('keydown',e=>{if(e.key!=='Enter'||e.isComposing)return;const t=e.target;if(t.tagName!=='INPUT'||!['text','number','search'].includes(t.type)||t.onkeydown)return;const one=$$('#dialogBody .dialog-actions .primary:not([disabled])'),btn=t.closest('.inline-form')?.querySelector('button.primary:not([disabled])')??(one.length===1?one[0]:null);if(btn){e.preventDefault();btn.click()}});
function confirmDialog(title,text,action,run){dialog(title,`<p>${esc(text)}</p><div class="dialog-actions"><button class="ghost-button" id="confirmNo">Cancel</button><button class="primary danger" id="confirmYes">${esc(action)}</button></div>`);$('#confirmNo').onclick=()=>$('#dialog').close();$('#confirmYes').onclick=async()=>{try{await run();$('#dialog').close()}catch{}}}
// Save: update the playing cue (merge changes, keep its effects) or save a copy as a new cue after it.
function saveDialog(){
 const pb=runtime.playback,cue=pb&&show.cues.find(c=>c.id===pb.id),stack=runtime.stack,pg=stack?show.pages.find(p=>p.id===stack.page):page();
 const b=runtime.blind?.enabled,changed=new Set([...Object.keys(progOverrides(runtime)),...(b?[]:runtime.fx.flatMap(x=>x.fixtures))]).size,effects=b?0:runtime.fx.length;
 const usedOn=cue?show.pages.filter(p=>p.cues.some(e=>e.cue===cue.id)).length:0,liveName=stack?entryName(pg?.cues.find(e=>e.id===stack.entry)):cue?.name;
 dialog('Save changes',`<p class="hint">${changed} fixture${changed===1?'':'s'} changed${effects?` · ${effects} effect${effects===1?'':'s'}`:''}${b?' in blind':''}.</p>
  <div class="save-what"><div class="segmented small" id="saveScope"><button data-scope="look" class="active">Whole look</button><button data-scope="changes">Just my changes</button></div><div class="save-parts">${[['intensity','Intensity'],['color','Colour'],['position','Position'],['beam','Beam']].map(([k,l])=>`<label class="chip-check"><input type="checkbox" data-part="${k}" checked><span>${l}</span></label>`).join('')}</div><p class="hint" id="saveWhatHint"></p></div><div class="save-options">
  ${cue?`<button class="save-option" data-save="update">${icon('save')}<div><strong>Update “${esc(liveName)}”</strong><small>Adds your changes to this cue — its own effects keep running.${usedOn>1?` Used on ${usedOn} pages, all get the update.`:''}</small></div></button>`:''}
  <div class="save-option as-new">${icon('plus')}<div><strong>Save as new cue</strong><small>${cue?`A copy of “${esc(liveName)}” plus your changes`:effects?`The current look, with the running effect${effects===1?'':'s'} kept as effect${effects===1?'':'s'} in the cue`:'The current look'}${pg?`, placed ${stack?'right after it':'at the end of'} “${esc(pg.name)}”${stack?' and run':''}`:''}.</small><div class="inline-form"><input id="saveName" type="text" maxlength="100" value="${esc(cue?liveName+' · alt':'New look')}" aria-label="New cue name"><button class="primary" data-save="new">Save new</button></div></div></div>
  ${show.scenes.length?`<div class="save-option as-new">${icon('scene')}<div><strong>Update a scene</strong><small>Saves the whole look as it is now into the scene${b?' (the blind look)':''}. ${runtime.scene?'The active scene changes at once.':'Make it active from Scenes.'}</small><div class="inline-form"><select id="saveScene" aria-label="Scene to update">${show.scenes.map(s=>`<option value="${esc(s.id)}" ${runtime.scene?.id===s.id?'selected':''}>${esc(s.name)}${runtime.scene?.id===s.id?' · active':''}</option>`).join('')}</select><button class="primary" data-save="scene">Update scene</button></div></div></div>`:''}</div>
  ${cue?`<details class="more"><summary>${icon('sliders')}More</summary><button class="ghost-button" data-save="replace">${icon('record')}Replace “${esc(liveName)}” with the whole current look</button><p class="hint">Snapshots the whole look underneath as it is now. Running programmer effects stay effects on the cue.</p></details>`:''}`);
 // What to save, like Hog record masks: the whole look or just your changes, and which parts. A new cue with only some
 // parts (or just the changes) plays them over whatever runs underneath.
 const scope=()=>$('#saveScope .active').dataset.scope,parts=()=>[...$$('[data-part]')].filter(x=>x.checked).map(x=>x.dataset.part),only=()=>parts().length===4?{}:{only:parts()};
 const whatHint=()=>{const p=parts();setText($('#saveWhatHint'),!p.length?'Tick at least one part.':`${scope()==='changes'?'A new cue holds only what you changed':'A new cue holds the whole look'}${p.length<4||scope()==='changes'?`, and plays ${p.length<4?'only '+p.join(', '):'its changes'} over whatever runs underneath`:''}. Update a scene always saves everything.`)};
 $$('[data-scope]').forEach(x=>x.onclick=()=>{$$('[data-scope]').forEach(y=>y.classList.toggle('active',y===x));whatHint()});$$('[data-part]').forEach(x=>x.onchange=whatHint);whatHint();
 const after=()=>{$('#dialog').close();viewSource=runtime.preview?'preview':'live';drawSide()};
 $$('[data-save]').forEach(btn=>btn.onclick=async()=>{const kind=btn.dataset.save;if(kind!=='scene'&&!parts().length)return toast('Tick at least one part to save.');try{
  if(kind==='scene'){const sc=show.scenes.find(s=>s.id===$('#saveScene').value);await command('scene.capture',{id:sc.id,name:sc.name});toast(`Scene “${sc.name}” updated from the current look.`)}
  else if(kind==='update'){await command('cue.record',{id:cue.id,...only()});toast(`“${liveName}” updated.`)}
  else if(kind==='replace'){await command('cue.record',{id:cue.id,mode:'replace',...only()});toast(`“${liveName}” replaced with the current look.`)}
  else{const name=$('#saveName').value.trim()||'New look';const r=await command('cue.record',{id:uid('cue'),name,...only(),...(scope()==='changes'?{changes:true}:{}),...(pg?{page:pg.id}:{}),...(stack?{after:stack.entry,go:true}:{})});if(pg){pageId=pg.id;store.set('page',pageId)}toast(`Saved “${name}”${pg?' to '+pg.name:''}.`)}
  after()}catch{}});
}
function recordDialog(){
 dialog('Record look',`<p class="hint">${runtime.blind?.enabled?'Captures the <strong>blind</strong> look (not what is live)':'Captures every patched fixture as it looks right now'} — colors, beams and positions — and adds it to “${esc(page().name)}”.</p><label class="mini"><span>Cue name</span><input id="lookName" type="text" placeholder="e.g. Curtain call"></label><label class="mini"><span>Fade in · seconds (0 = cut)</span><input id="lookFade" type="number" min="0" max="60" step=".5" value="2"></label><div class="dialog-actions"><button id="saveLook" class="primary"><span data-icon="record"></span>Record</button></div>`);
 $('#lookName').focus();$('#saveLook').onclick=async()=>{const name=$('#lookName').value.trim();if(!name)return toast('Name the cue first.');await command('look.capture',{id:uid('look'),name,page:pageId,fade:Math.max(0,Math.min(60,+$('#lookFade').value||0))});$('#dialog').close();toast('Look recorded into the cue list.')};
}
function presetDialog(){
 const presets=Object.entries(allPresets()),cats=[['intensity','Intensity'],['color','Color'],['movement','Movement']];let chosen=presets[0][0];
 const defaultGroup=group&&group!=='all'?group:'backlights';
 dialog('Add an effect',`<div class="preset-cats">${cats.map(([c,label])=>`<h3>${label}</h3><div class="preset-grid">${presets.filter(([,p])=>p.category===c).map(([id,p])=>`<button class="preset ${id===chosen?'active':''}" data-preset="${id}" title="${esc(p.description??(p.effect==='code'?'Code effect written by the assistant':schema.effects[p.effect]?.description??''))}">${icon(p.icon)}<span>${esc(p.name)}</span>${p.effect==='code'?'<b class="code-badge">code</b>':''}</button>`).join('')}</div>`).join('')}</div>
 <div class="form-grid"><label class="mini"><span>Fixture group</span><select id="presetGroup">${sortedGroups().map(g=>`<option value="${esc(g.id)}" ${g.id===defaultGroup?'selected':''}>${esc(g.name)}</option>`).join('')}</select></label><label class="mini"><span>Name</span><input id="presetName" type="text" placeholder="Auto"></label><label class="mini color"><span>Colors</span><span class="color-pair"><input id="presetColor" type="color" value="#52d3ff"><input id="presetSecondary" type="color" value="#b758ef"></span></label><label class="mini"><span>Speed</span><input id="presetSpeed" type="range" min=".05" max="4" step=".05" value="1"></label><label class="mini"><span>Level</span><input id="presetLevel" type="range" min="0" max="1" step=".01" value=".85"></label><label class="mini"><span>Length · s</span><input id="presetDuration" type="number" min=".5" max="3600" step="1" value="20"></label><label class="mini"><span>Fade in · s</span><input id="presetFade" type="number" min="0" max="60" step=".5" value="2"></label></div>
 <p class="hint" id="presetHint"></p><div class="dialog-actions"><button id="presetCustom" class="ghost-button"><span data-icon="sliders"></span>Custom effect…</button><button id="presetPreview" class="ghost-button"><span data-icon="eye"></span>Preview</button><button id="presetAdd" class="primary"><span data-icon="plus"></span>Add to page</button></div>`);
 const pick=id=>{chosen=id;const p=allPresets()[id];p.params??={};$$('[data-preset]').forEach(b=>b.classList.toggle('active',b.dataset.preset===id));if(p.params.color)$('#presetColor').value=p.params.color;if(p.params.secondary)$('#presetSecondary').value=p.params.secondary;$('#presetSpeed').value=p.params.speed??1;$('#presetLevel').value=p.params.brightness??.85;$('#presetDuration').value=p.duration;$('#presetHint').textContent=(p.description??schema.effects[p.effect].description)+(p.movers?' Needs moving heads.':'')};pick(chosen);
 $$('[data-preset]').forEach(b=>b.onclick=()=>pick(b.dataset.preset));
 const args=()=>({preset:chosen,group:$('#presetGroup').value,color:$('#presetColor').value,secondary:$('#presetSecondary').value,speed:+$('#presetSpeed').value,brightness:+$('#presetLevel').value,duration:Math.max(.5,+$('#presetDuration').value||20),...($('#presetName').value.trim()?{name:$('#presetName').value.trim()}:{})});
 $('#presetPreview').onclick=()=>{const a=args(),p=allPresets()[a.preset],params={...p.params,color:a.color,secondary:a.secondary,speed:a.speed,brightness:a.brightness},fades=p.effect==='fade'?0:.7;previewCue({cue:{id:'preset-preview',name:`${p.name} · preview`,duration:a.duration,loop:p.loop,...(p.hold?{hold:true}:{}),tracks:[{group:a.group,effect:p.effect,start:0,duration:a.duration,params,fadeIn:fades,fadeOut:p.loop?fades:0}]}}).then(()=>toast('Previewing in the visualizer only.'))};
 $('#presetAdd').onclick=async()=>{await command('effect.apply',{...args(),page:pageId,fade:Math.max(0,Math.min(60,+$('#presetFade').value||0))});$('#dialog').close();toast('Effect added to the cue list.')};
 $('#presetCustom').onclick=designer;
}
// ── Library (docs/MASTERS-AND-SCENES.md): every saved cue as a tile in the stage's place; the right panel is the
// selected cue's sheet, like opening a cue on a Hog: what it holds, how it plays, and everything that fires it.
let libQuery='',libFilter='all',libKey='',libCue=null,libPeek=false;
const pagesOf=id=>show.pages.filter(pg=>pg.cues.some(e=>e.cue===id)),mastersOf=id=>slots().filter(m=>m.cue===id);
const cueFixtures=c=>new Set([...(c.look??[]).map(e=>e.id),...c.tracks.flatMap(t=>t.fixtures??show.groups.find(g=>g.id===t.group)?.fixtures??[])]);
// Named triggers that play the cue directly, or GO a page entry that holds it.
const triggersOf=id=>(show.triggers??[]).filter(t=>t.command==='cue.play'&&t.args?.id===id||t.command==='page.go'&&t.args?.entry&&show.pages.find(p=>p.id===t.args.id)?.cues.find(e=>e.id===t.args.entry)?.cue===id);
const cueKind=c=>c.tracks.length?(c.look?.length?'Look + effects':c.tracks.length===1?'Effect':`${c.tracks.length} effects`):'Look';
const cueEnds=c=>c.loop?'Loops':c.hold?'Holds at the end':'Stops at the end';
function drawLibraryView(){
 const el=$('#libraryView');if(!el||!show)return;const n=show.cues.length;
 if(!$('#libGrid'))el.innerHTML=`<div class="lib-view-head"><div class="lib-title"><h2>Cue library</h2><span id="libCount"></span></div><input id="libSearch" type="search" placeholder="Search ${n} cues" aria-label="Search cues"><div class="lib-filters">${[['all','All'],['unused','Unused'],['masters','On masters'],['page','This page'],['effects','Effects'],['looks','Looks']].map(([f,l])=>`<button class="pill" data-lib-filter="${f}">${l}</button>`).join('')}</div><div class="lib-make"><button id="libRecord" class="chip-button"><span data-icon="record"></span>Record look</button><button id="libEffect" class="chip-button"><span data-icon="spark"></span>Effect cue</button></div></div><div class="lib-grid" id="libGrid"></div><p class="hint lib-foot">Click a cue to open it on the right. Drag it onto a master below to put it on that key.</p>`;
 fillIcons(el);$('#libSearch').value=libQuery;$$('[data-lib-filter]').forEach(b=>{b.classList.toggle('active',b.dataset.libFilter===libFilter);b.onclick=()=>{libFilter=b.dataset.libFilter;drawLibraryView()}});
 $('#libSearch').oninput=e=>{libQuery=e.target.value;drawLibraryGrid()};$('#libRecord').disabled=!page();$('#libEffect').disabled=!page();$('#libRecord').onclick=recordDialog;$('#libEffect').onclick=presetDialog;
 drawLibraryGrid();
}
function drawLibraryGrid(){
 const el=$('#libGrid');if(!el)return;const p=page(),q=libQuery.trim().toLowerCase();
 const keep=c=>({unused:()=>!pagesOf(c.id).length&&!mastersOf(c.id).length&&!triggersOf(c.id).length,masters:()=>mastersOf(c.id).length>0,page:()=>!!p?.cues.some(e=>e.cue===c.id),effects:()=>c.tracks.length>0,looks:()=>!c.tracks.length}[libFilter]??(()=>true))();
 const list=show.cues.filter(c=>(!q||c.name.toLowerCase().includes(q)||(c.description??'').toLowerCase().includes(q))&&keep(c));setText($('#libCount'),list.length===show.cues.length?`${list.length} cues`:`${list.length} of ${show.cues.length}`);
 el.innerHTML=list.map(c=>{const pgs=pagesOf(c.id),ms=mastersOf(c.id),tr=triggersOf(c.id);
  return `<div class="lib-tile ${c.id===libCue?'selected':''}" data-lib-cue="${esc(c.id)}" tabindex="0" title="${esc(c.description??c.name)}"><div class="lt-top"><span class="pill-icon" data-icon="${c.tracks.length?'spark':'palette'}"></span><b class="live-dot" title="Running"></b><button class="round-button small eye" data-lib-preview="${esc(c.id)}" title="Preview on the stage (not live)" aria-label="Preview ${esc(c.name)}" data-icon="eye"></button></div><strong>${esc(c.name)}</strong><small>${cueKind(c)} · ${format(c.duration)} · ${c.loop?'loop':c.hold?'hold':'once'}</small><span class="lib-tags">${ms.map(m=>`<span class="tag key" title="Master ${slotIndex(m.id)+1} · ${ACTIONS[m.action][1]}">${m.key?esc(keyLabel(m.key)):'M'+(slotIndex(m.id)+1)}</span>`).join('')}${pgs.map(pg=>`<span class="tag" style="--page:${esc(pg.color??'#8bc9d0')}" title="On ${esc(pg.name)}">${esc(pg.name)}</span>`).join('')}${tr.length?`<span class="tag" title="Named triggers">${tr.length} trigger${tr.length===1?'':'s'}</span>`:''}${ms.length>1?`<span class="tag warn" title="On ${ms.length} masters: while one holds it up at full, the others' flashes show no change. Open a master's ⚙ to give it its own copy.">${icon('warning')}${ms.length} masters</span>`:''}${pgs.length||ms.length||tr.length?'':'<span class="tag muted">unused</span>'}</span></div>`}).join('')
  ||`<div class="panel-empty small"><p>${show.cues.length?'No cue matches.':'No cues yet. Record a look or make an effect cue.'}</p></div>`;
 fillIcons(el);libKey='';if(runtime)paintLibrary(runtime);
 $$('[data-lib-cue]').forEach(t=>{t.onclick=e=>{if(e.target.closest('button'))return;libCue=t.dataset.libCue;$$('[data-lib-cue]').forEach(x=>x.classList.toggle('selected',x===t));drawSide()};t.onkeydown=e=>{if(e.key==='Enter')t.click()};
  dragCueFrom(t,t.dataset.libCue);onMenu(t,(x,y)=>openLibraryMenu(t.dataset.libCue,x,y))});
 $$('[data-lib-preview]').forEach(b=>b.onclick=()=>peekCue(b.dataset.libPreview));
}
// Dragging a cue onto a master uses pointer events, not HTML drag and drop: the desktop shell (Tauri) takes native drops
// for files, so drop events never reach the page there. A press that moves less than 6 px is still a click.
function dragCueFrom(el,id){
 el.onpointerdown=e=>{
  if(e.button!==0||e.target.closest('button'))return;const x0=e.clientX,y0=e.clientY;let ghost=null,over=null;
  const move=ev=>{
   if(!ghost){if(Math.hypot(ev.clientX-x0,ev.clientY-y0)<6)return;ghost=document.createElement('div');ghost.className='drag-ghost';ghost.textContent=show.cues.find(c=>c.id===id)?.name??id;document.body.append(ghost);document.body.classList.add('dragging-cue')}
   ghost.style.transform=`translate(${ev.clientX+14}px,${ev.clientY+14}px)`;const slot=document.elementFromPoint(ev.clientX,ev.clientY)?.closest('[data-master]');
   if(slot!==over){over?.classList.remove('drop');over=slot;over?.classList.add('drop')}
  };
  const end=ev=>{removeEventListener('pointermove',move);removeEventListener('pointerup',end);removeEventListener('pointercancel',end);if(!ghost)return;
   ghost.remove();document.body.classList.remove('dragging-cue');over?.classList.remove('drop');if(ev.type==='pointerup'&&over)assignMaster(over.dataset.master,id)};
  addEventListener('pointermove',move);addEventListener('pointerup',end);addEventListener('pointercancel',end);
 };
}
// Previewing from the library shows the stage (visualizer only, not live); Back to the library returns.
function peekCue(id){libPeek=true;applyStageView();previewCue({id,fade:1}).then(()=>toast('Previewing on the stage only, not live.'))}
// The cue sheet: what the cue holds, how it plays, where it is used and what fires it, with its actions.
function cueSheet(){
 const c=show.cues.find(x=>x.id===libCue);if(!c)return `<div class="panel-empty">${icon('library')}<p>Click a cue in the library to open it here: what it holds, how it plays, and every page, master and trigger that fires it.</p></div>`;
 const pgs=show.pages.flatMap(pg=>pg.cues.map((e,i)=>({pg,e,i})).filter(x=>x.e.cue===c.id)),ms=mastersOf(c.id),tr=triggersOf(c.id),fx=cueFixtures(c),running=(runtime.running??[]).some(r=>r.id===c.id);
 const sec=(title,body,count)=>`<section class="sheet-sec"><h3>${title}${count!==undefined?`<span>${count}</span>`:''}</h3>${body}</section>`;
 const used=[...pgs.map(({pg,e,i})=>`<li><span class="tag" style="--page:${esc(pg.color??'#8bc9d0')}">${esc(pg.name)}</span><span>Cue ${i+1}${e.label?` · “${esc(e.label)}”`:''}</span><small>${e.fade>0?`Fade ${e.fade}s`:'Cut'} · ${e.follow==='auto'?`then auto-follow after ${e.wait!==undefined?+e.wait.toFixed(2)+' s':format(c.duration)}`:'waits for GO'}${e.send?.length?` · sends ${e.send.map(x=>`${x.message} → ${esc(show.targets.find(t=>t.id===x.target)?.name??x.target)}`).join(', ')}`:''}</small></li>`),
  ...ms.map(m=>`<li><span class="tag key">${m.key?esc(keyLabel(m.key)):'–'}</span><span>Master ${slotIndex(m.id)+1}${m.label?` · “${esc(m.label)}”`:''}</span><small>${ACTIONS[m.action][1]}: ${ACTIONS[m.action][2]}${m.fade?` Fade ${m.fade}s.`:''}</small></li>`),
  ...tr.map(t=>`<li><span class="tag">Trigger</span><span>${esc(t.name)}</span><small>OSC <code>/stagelight/trigger ${esc(t.name)}</code>${t.description?' · '+esc(t.description):''}</small></li>`)].join('');
 const tracks=c.tracks.map(t=>{const p=t.params??{},sw=[p.color,p.secondary].filter(Boolean).map(h=>`<i class="sw" style="background:${esc(h)}"></i>`).join('');return `<li><span class="pill-icon" data-icon="${esc(schema.effects[t.effect]?.icon??'spark')}"></span><span>${esc(schema.effects[t.effect]?.name??t.effect)} on ${t.group?esc(show.groups.find(g=>g.id===t.group)?.name??t.group):t.fixtures.length+' fixtures'}${sw}</span><small>${format(t.start)}–${format(t.start+t.duration)} · in ${t.fadeIn??0}s / out ${t.fadeOut??0}s${t.layer?' · on top of the '+t.layer:''}${p.speed!==undefined?` · speed ${p.speed}`:''}${p.brightness!==undefined?` · level ${Math.round(p.brightness*100)}%`:''}</small></li>`}).join('');
 const pct=v=>Math.round(v*100)+'%',extra=v=>[v.gobo?`gobo ${v.gobo}`:'',v.prism?`prism ${v.prism}`:'',v.frost?`frost ${pct(v.frost)}`:'',v.zoom!==undefined?`zoom ${pct(v.zoom)}`:'',v.white?`white ${pct(v.white)}`:'',v.opticalMode?v.opticalMode:''].filter(Boolean).join(' · ');
 const look=(c.look??[]).slice().sort((a,b)=>(b.values.intensity??0)-(a.values.intensity??0)),lit=look.filter(e=>(e.values.intensity??0)>0).length,cap=libShowAll?look.length:40;
 const lookRows=look.slice(0,cap).map(e=>{const v=e.values,f=fixture(e.id);return `<tr><td>${esc(e.id)}</td><td>${v.intensity!==undefined?pct(v.intensity):''}</td><td>${v.color?`<i class="sw" style="background:${esc(v.color)}"></i>`:''}</td><td>${v.pan!==undefined&&f&&MOVERS.includes(f.profile)?`${pct(v.pan)} / ${pct(v.tilt??0)}`:''}</td><td>${esc(extra(v))}</td></tr>`}).join('');
 return `<div class="cue-sheet"><div class="sheet-head"><span class="pill-icon" data-icon="${c.tracks.length?'spark':'palette'}"></span><div><input id="sheetName" value="${esc(c.name)}" aria-label="Cue name" maxlength="100"><small>${cueKind(c)} · ${fx.size} fixtures${running?' · <b class="go-text">running</b>':''}</small></div></div>
  <div class="sheet-actions"><button class="chip-button" id="sheetPreview"><span data-icon="eye"></span>Preview</button><button class="chip-button" id="sheetMaster"><span data-icon="masters"></span>Put on a master</button><button class="chip-button" id="sheetAdd" ${page()?'':'disabled'}><span data-icon="plus"></span>Add to ${esc(page()?.name??'page')}</button><button class="chip-button danger" id="sheetDelete"><span data-icon="trash"></span>Delete</button></div>
  <div class="sheet-body">${sec('How it plays',`<dl class="sheet-dl"><dt>Length</dt><dd>${format(c.duration)} (${+c.duration.toFixed(2)} s)</dd><dt>At the end</dt><dd>${cueEnds(c)}</dd><dt>Fixtures</dt><dd>${fx.size}${look.length?` · ${lit} lit in its look`:''}</dd>${c.description?`<dt>Notes</dt><dd>${esc(c.description)}</dd>`:''}</dl><p class="hint">Fade and follow are set where the cue is used: per page entry (fade, auto-follow, sends) and per master (action and fade).</p>`)}
  ${ms.length>1?`<p class="warning">${icon('warning')}<span>On masters ${ms.map(m=>slotIndex(m.id)+1).join(', ')}: while one of them holds this cue up at full, the others' flashes show no change. Open a master's ⚙ and choose <b>Give it its own copy</b>.</span></p>`:''}
  ${sec('Fired by',used?`<ul class="sheet-list">${used}</ul>`:'<p class="hint">Nothing fires this cue yet. Add it to a page, put it on a master, or name a trigger for it in Network &amp; triggers.</p>',pgs.length+ms.length+tr.length)}
  ${sec('Remote control',`<ul class="sheet-list"><li><span class="tag">OSC</span><span><code>/stagelight/play ${esc(c.id)}</code></span><small>Plays it outside any page, from LiveStage or another app (port ${show.settings.osc?.port??1461}).</small></li><li><span class="tag">MCP</span><span><code>lights_cue_play {id:"${esc(c.id)}"}</code></span><small>Cue ID for agents and triggers.</small></li></ul>`)}
  ${c.tracks.length?sec('Effects',`<ul class="sheet-list">${tracks}</ul>`,c.tracks.length):''}
  ${look.length?sec('Look',`<table class="sheet-table"><thead><tr><th>Fixture</th><th>Level</th><th>Colour</th><th>Pan / tilt</th><th>Beam</th></tr></thead><tbody>${lookRows}</tbody></table>${look.length>cap?`<button class="ghost-button small" id="sheetAll">Show all ${look.length} fixtures</button>`:''}`,look.length):''}</div></div>`;
}
let libShowAll=false;
function bindLibrary(){
 const c=mode==='library'&&show.cues.find(x=>x.id===libCue);if(!c||!$('#sheetName'))return;
 $('#sheetName').onchange=e=>{const name=e.target.value.trim();if(name&&name!==c.name)quiet(command('cue.save',{cue:{...structuredClone(c),name}}))};
 $('#sheetPreview').onclick=()=>peekCue(c.id);$('#sheetMaster').onclick=()=>masterPicker(c.id);
 $('#sheetAdd').onclick=async()=>{const pg=structuredClone(page());pg.cues.push({id:uid('entry'),cue:c.id,fade:2,follow:'manual'});await quiet(savePage(pg));toast(`Added to “${pg.name}”.`)};
 $('#sheetDelete').onclick=()=>{const n=pagesOf(c.id).length,m=mastersOf(c.id).length,t=triggersOf(c.id).length,uses=[n?`${n} page${n===1?'':'s'}`:'',m?`${m} master${m===1?'':'s'}`:'',t?`${t} trigger${t===1?'':'s'}`:''].filter(Boolean);
  confirmDialog(`Delete “${c.name}”?`,`It is removed from the library${uses.length?' and from '+uses.join(', '):''}.${t?' Triggers that play it will report an unknown cue.':''}`,'Delete cue',async()=>{await command('cue.delete',{id:c.id});undoToast(`Deleted cue “${c.name}”.`);libCue=null;drawSide()})};
 if($('#sheetAll'))$('#sheetAll').onclick=()=>{libShowAll=true;drawSide()};
}
function paintLibrary(r){
 if(mode!=='library')return;const ids=(r.running??[]).map(c=>c.id),key=ids.join('|');if(key===libKey)return;libKey=key;
 for(const t of $$('[data-lib-cue]'))t.classList.toggle('running',ids.includes(t.dataset.libCue));
}

// ── Masters (docs/MASTERS-AND-SCENES.md): slots under the stage that fire a cue from a key, through masters.trigger ──
// Flash (default) plays while the key is held; toggle, go, pause and release act on a press. The key sits bold in the
// slot's corner: click it and press another key to change it. A key someone else has gets a Swap / Take it choice.
const ACTIONS={flash:['bolt','Flash','Hold the key: the cue plays. Let go: it stops.'],toggle:['toggle','Toggle','Press: the cue plays. Press again: it stops.'],go:['play','Go','Press: the cue plays from the top. Pressing again restarts it.'],pause:['pause','Pause','Press: the running cue freezes. Press again: it carries on.'],release:['stop','Release','Press: the running cue stops, fading out over the fade time.']};
const DESK_NAMES={highlight:'Highlight',clear:'Clear',blackout:'Blackout',tap:'Tap tempo',stop:'Stop all'};
let learning=null,conflict=null,masterQueue=Promise.resolve();const heldMasters=new Set(),heldKeys=new Map();
const slots=()=>show?.masters?.slots??[],slotIndex=id=>slots().findIndex(m=>m.id===id),slotOf=id=>slots().find(m=>m.id===id);
const slotCue=m=>m?.cue?show.cues.find(c=>c.id===m.cue):null,slotName=m=>m.label??slotCue(m)?.name??'';
// The pane under the stage shows the fixture buttons or the masters (per viewer). Library mode always shows the masters.
const paneShown=()=>mode==='library'?'masters':simpleOn()?(mastersOpen?'masters':'none'):pane;
function setPane(p){pane=p;store.set('bottomPane',p);applyPane()}
function applyPane(){
 const p=paneShown();$('.fixture-strip').hidden=p!=='fixtures';$('#mastersPane').hidden=p!=='masters';paintMastersFold();
 $$('[data-pane]').forEach(b=>{const on=b.dataset.pane===p;b.classList.toggle('active',on);b.setAttribute('aria-pressed',String(on));b.title=(on?'Hide the ':'Show the ')+(b.dataset.pane==='masters'?'masters':'fixture buttons')+' under the stage'});
 if(p==='masters')paintBank();
}
// The APC40 profile's desk settings (controller.save deskNumbers/deskColors): auto shows them only while it is connected.
function deskShows(k){const v=show.controllers?.find(c=>c.id==='apc40mk2')?.[k]??'auto';return v==='on'||(v==='auto'&&!!runtime?.controller)}
function drawMasters(){
 const el=$('#masterBank');if(!el||!show)return;const nums=deskShows('deskNumbers'),cols=deskShows('deskColors');el.dataset.mode=`${nums}${cols}`;
 el.innerHTML=slots().map((m,i)=>{const cue=slotCue(m),[ic,label,hint]=ACTIONS[m.action],learn=learning===m.id,c=conflict?.slot===m.id?conflict:null,col=cols&&cue?padColor(masterColor(show,m)):null;
  const keyTitle=nums?`APC40 track ${i%8+1} · fader bank ${Math.floor(i/8)+1}${m.key?` · key ${keyLabel(m.key)}`:''} · click, then press a key`:m.key?'Click, then press a new key':'Click, then press a key for this master';
  return `<div class="master-slot ${cue?'':'empty'} ${learn?'learning':''} ${col?'colored':''}" data-master="${esc(m.id)}" ${col?`style="--mc:${col}"`:''} title="Master ${i+1}${cue?` · ${label}: ${hint}`:' · click to choose a cue'}"><button class="m-key ${m.key||nums?'':'none'}" data-master-key="${esc(m.id)}" title="${esc(keyTitle)}">${learn?'Press a key…':nums?i%8+1:m.key?esc(keyLabel(m.key)):'+ key'}</button>${cue?`<span class="m-action" title="${label}">${m.priority?`<span class="m-badge prio" title="Highest precedence: wins over the scene and every other cue">${icon('up')}</span>`:''}${m.sound?`<button class="m-badge ${m.sound.enabled===false?'off':''}" data-master-sound="${esc(m.id)}" title="Sound trigger ${m.sound.enabled===false?'off':'on'} · input ${m.sound.channel} · click${m.key?` or Shift+${esc(keyLabel(m.key))}`:''} to switch">${icon('wave')}</button>`:''}${icon(ic)}</span><div class="m-strip">${m.sound?`<span class="m-meter ${m.sound.enabled===false?'off':''}" data-master-meter="${esc(m.id)}" title="Input ${m.sound.channel} level · ${m.sound.mode==='follow'?'the line is where the lights start':'hits above the line flash it'}"><i></i><b style="bottom:${dbPct(-6-54*(m.sound.sensitivity??.5))}%"></b></span>`:''}<span class="m-level" data-master-level="${esc(m.id)}" title="Level: drag the fader"><i></i><b></b></span></div>`:''}<button class="m-edit" data-master-edit="${esc(m.id)}" title="Cue, action, fade and key" aria-label="Edit master ${i+1}" data-icon="sliders"></button>${cue?`<strong class="m-name">${esc(slotName(m))}</strong><span class="m-state"><em></em><i><b></b></i></span>`:`<span class="m-empty">${icon('plus')}Assign cue</span>`}${c?`<div class="m-conflict" role="alert"><p><strong>${esc(keyLabel(c.key))}</strong> ${c.owner}</p><div>${c.swap?`<button class="chip-button" data-conflict="swap" title="${esc(c.swap)}">Swap</button>`:''}<button class="chip-button accent" data-conflict="take">Take it</button><button class="chip-button" data-conflict="cancel">Cancel</button></div></div>`:''}</div>`}).join('')
  +(slots().length<60?`<button class="master-slot add-slot" id="addMaster" title="Add a master">${icon('plus')}Add master</button>`:'');
 fillIcons(el);bindMasters();paintBank();if(runtime)paintMasters(runtime,true);
}
function bindMasters(){
 $$('[data-master]').forEach(el=>{const id=el.dataset.master,up=()=>releaseMaster(id);
  el.onpointerdown=e=>{if(e.button!==0||e.target.closest('button,.m-conflict,.m-level')||!slotCue(slotOf(id)))return;e.preventDefault();try{el.setPointerCapture(e.pointerId)}catch{}pointerMasters.set(e.pointerId,id);pressMaster(id)};
  el.onpointerup=up;el.onpointercancel=up;el.onlostpointercapture=up;
  el.onclick=e=>{if(!e.target.closest('button,.m-conflict')&&!slotCue(slotOf(id)))cuePicker(id)};
  el.oncontextmenu=e=>{e.preventDefault();openMasterPop(id,el)};
 });
 $$('[data-master-level]').forEach(dragLevel);
 $$('[data-master-sound]').forEach(b=>b.onclick=e=>{e.stopPropagation();toggleSound(b.dataset.masterSound)});
 $$('[data-master-key]').forEach(b=>b.onclick=e=>{e.stopPropagation();startLearning(b.dataset.masterKey)});
 $$('[data-master-edit]').forEach(b=>b.onclick=e=>{e.stopPropagation();openMasterPop(b.dataset.masterEdit,b.closest('[data-master]'))});
 $$('[data-conflict]').forEach(b=>b.onclick=e=>{e.stopPropagation();resolveConflict(b.dataset.conflict)});
 if($('#addMaster'))$('#addMaster').onclick=addMaster;
}
// Presses go out one after another, so a quick tap's let-go can never overtake its press.
function sendMaster(slot,down){masterQueue=masterQueue.then(()=>command('masters.trigger',{slot,down},{timeout:3000})).catch(()=>{});return masterQueue}
function pressMaster(id){if(heldMasters.has(id))return;heldMasters.add(id);sendMaster(id,true)}
function releaseMaster(id){if(heldMasters.delete(id))sendMaster(id,false)}
function releaseAllMasters(){heldKeys.clear();pointerMasters.clear();for(const id of [...heldMasters])releaseMaster(id)}
// A slot held by the mouse or a finger is let go wherever the pointer is released, even if the bank was redrawn while it
// was held (the slot it was captured on is gone then, so its own pointerup never fires).
const pointerMasters=new Map();
function releasePointerMasters(e){const id=pointerMasters.get(e.pointerId);if(id!==undefined){pointerMasters.delete(e.pointerId);releaseMaster(id)}}
addEventListener('pointerup',releasePointerMasters,true);addEventListener('pointercancel',releasePointerMasters,true);
function assignMaster(id,cueId){const m=slotOf(id),cue=show.cues.find(c=>c.id===cueId);quiet(command('masters.assign',{slot:id,cue:cueId}).then(()=>toast(`Master ${slotIndex(id)+1}${m.key?` (${keyLabel(m.key)})`:''}: ${ACTIONS[m.action][1].toLowerCase()} “${cue.name}”.${m.key&&m.action==='flash'?` Hold ${keyLabel(m.key)} to flash it.`:''}`)))}
function addMaster(){const n=Math.max(0,...slots().map(m=>+(/^m(\d+)$/.exec(m.id)?.[1]??0)))+1;quiet(command('masters.save',{slots:[...structuredClone(slots()),{id:'m'+n,action:'flash',fade:0}]}).then(()=>$('#masterBank').scrollTo({left:1e6,behavior:'smooth'})))}
function cuePicker(id){
 const m=slotOf(id);
 dialog(`Cue for master ${slotIndex(id)+1}${m.key?' · '+keyLabel(m.key):''}`,`<input id="pickSearch" type="search" placeholder="Search the cue library" aria-label="Search cues"><div class="pool-list pick-list" id="pickList"></div><p class="hint">${ACTIONS[m.action][1]}: ${ACTIONS[m.action][2]} Change what it does with ${icon('sliders')} on the master.</p>`);
 const draw=()=>{const q=$('#pickSearch').value.trim().toLowerCase();$('#pickList').innerHTML=show.cues.filter(c=>!q||c.name.toLowerCase().includes(q)).map(c=>`<button class="pool-row" data-pick="${esc(c.id)}"><span class="pill-icon" data-icon="${c.tracks.length?'spark':'palette'}"></span><strong>${esc(c.name)}</strong><small>${format(c.duration)}${c.loop?' · loop':''}</small></button>`).join('')||'<p class="hint">No cue matches.</p>';fillIcons($('#pickList'));$$('[data-pick]').forEach(b=>b.onclick=()=>{$('#dialog').close();assignMaster(id,b.dataset.pick)})};
 $('#pickSearch').oninput=draw;draw();$('#pickSearch').focus();
}
function masterPicker(cueId){
 const cue=show.cues.find(c=>c.id===cueId);
 dialog(`Put “${cue.name}” on a master`,`<div class="slot-pick">${slots().map((m,i)=>`<button class="slot-choice ${m.cue?'':'free'}" data-pick-slot="${esc(m.id)}"><b>${m.key?esc(keyLabel(m.key)):'–'}</b><span>Master ${i+1}</span><small>${m.cue?esc(slotName(m)):'empty'}</small></button>`).join('')}</div><p class="hint">Masters flash by default: hold the key and the cue plays, let go and it stops.</p>`);
 $$('[data-pick-slot]').forEach(b=>b.onclick=()=>{$('#dialog').close();assignMaster(b.dataset.pickSlot,cueId)});
}
// Key learning: the next key pressed becomes the slot's key. Esc cancels, Delete or Backspace removes the key.
function startLearning(id){closeMasterPop();learning=id;conflict=null;if(paneShown()!=='masters')setPane('masters');drawMasters()}
function learnKey(e){
 const id=learning,m=slotOf(id);if(['Shift','Meta','Control','Alt','CapsLock'].includes(e.key))return;
 if(e.key==='Escape'||!m){learning=null;drawMasters();return}
 if(e.code==='Delete'||e.code==='Backspace'){learning=null;quiet(command('masters.key',{slot:id,clear:true}));drawMasters();return}
 const why=reservedReason(e);if(why)return toast(why+'. Press another key, or Esc to cancel.');
 const key=keyOf(e);learning=null;if(key===m.key)return drawMasters();
 const other=slots().find(x=>x.id!==id&&x.key===key),desk=Object.keys(show.masters.desk).find(k=>show.masters.desk[k]===key);
 if(!other&&!desk){quiet(command('masters.key',{slot:id,key}));return drawMasters()}
 const owner=other?`Master ${slotIndex(other.id)+1}`:DESK_NAMES[desk];
 conflict={slot:id,key,owner:other?`is on ${owner}${slotName(other)?' · '+esc(slotName(other)):''}.`:`is the ${owner} key. ${owner} keeps its button.`,swap:m.key?`${owner} gets ${keyLabel(m.key)}`:''};
 drawMasters();
}
function resolveConflict(how){const c=conflict;conflict=null;if(c&&how!=='cancel')quiet(command('masters.key',{slot:c.slot,key:c.key,conflict:how}));drawMasters()}
// Other masters that hold the same cue (masters.status sharedWith).
const sharedWith=m=>m?.cue?slots().filter(x=>x.id!==m.id&&x.cue===m.cue):[];
function openMasterPop(id,anchor){
 const m=slotOf(id),cue=slotCue(m),pop=$('#masterPop');if(!m)return;learning=null;
 pop.innerHTML=`<div class="mp-head"><strong>Master ${slotIndex(id)+1}</strong><button class="m-key ${m.key?'':'none'}" id="mpKey" title="Click, then press a key">${m.key?esc(keyLabel(m.key)):'+ key'}</button><button class="round-button small" id="mpClose" aria-label="Close" data-icon="close"></button></div>
  <label class="field-label">Cue</label><button class="chip-button wide mp-cue" id="mpCue"><span data-icon="${cue?.tracks?.length?'spark':'palette'}"></span><span>${cue?esc(cue.name):'Choose a cue…'}</span>${cue?'<small>Change</small>':''}</button>
  ${cue&&sharedWith(m).length?`<p class="warning mp-shared">${icon('warning')}<span>${esc(cue.name)} is also on master${sharedWith(m).length>1?'s':''} ${sharedWith(m).map(x=>slotIndex(x.id)+1).join(', ')}. While one of them holds it up at full, this master's flash shows no change. <button class="chip-button small" id="mpOwn">Give it its own copy</button></span></p>`:''}
  <label class="field-label">When the key is pressed</label><div class="segmented mp-actions">${Object.entries(ACTIONS).map(([a,[ic,label,hint]])=>`<button data-mp-action="${a}" class="${m.action===a?'active':''}" title="${esc(hint)}"><span data-icon="${ic}"></span>${label}</button>`).join('')}</div><p class="hint" id="mpHint">${ACTIONS[m.action][2]}</p>
  <div class="mp-row"><label class="mini"><span>Fade · s</span><input id="mpFade" type="number" min="0" max="60" step=".5" value="${m.fade??0}"></label><label class="mini"><span>Label</span><input id="mpLabel" type="text" maxlength="40" value="${esc(m.label??'')}" placeholder="${esc(cue?.name??'Cue name')}"></label></div>
  <div class="mp-row"><label class="mini"><span>Pad colour</span><input id="mpColor" type="color" value="${esc(masterColor(show,m))}"></label><label class="mini"><span>MIDI note out (ProPresenter)</span><input id="mpNote" type="number" min="0" max="127" placeholder="none" value="${m.midi?.note??''}"></label></div>
  <label class="check-row mp-priority" title="While this master's cue runs, its lights ignore the scene and every other cue, even newer ones. Manual changes, Highlight, Park, the grand master and Blackout still apply."><input type="checkbox" id="mpPriority" ${m.priority?'checked':''}><span><strong>Highest precedence</strong><small>Wins over the scene and every other cue, like a high-priority Hog cuelist.</small></span></label>
  <label class="check-row mp-solo" title="On the APC40 this master's Solo button kills every light its cue uses, over every cue, scene and master, until pressed again (lit blue while killed)."><input type="checkbox" id="mpSoloKill" ${m.soloKill?'checked':''}><span><strong>Solo kills its lights</strong><small>Its APC40 Solo button turns them off over everything; press again to bring them back.</small></span></label>
  ${cue?`<div class="mp-tempo"><label class="check-row" title="On: the cue follows the global tempo (tap tempo, ½, ×2). Off: it keeps its own speed."><input type="checkbox" id="mpTempo" ${cue.bpm?'checked':''}><span><strong>Follow the global tempo</strong><small>${cue.bpm?`Plays at tap tempo ÷ ${Math.round(cue.bpm)}`:'Off: it keeps its own speed'}</small></span></label><label class="mini"><span>Speed ×</span><input id="mpSpeed" type="number" min="0.25" max="4" step="0.25" value="${cue.speed??1}"></label></div>`:''}
  <section class="mp-sound" id="mpSound"></section>
  ${cue?`<button class="ghost-button small danger" id="mpClear"><span data-icon="trash"></span>Clear this master</button>`:''}`;
 pop.hidden=false;fillIcons(pop);
 const place=()=>{const r=anchor.getBoundingClientRect(),pr=pop.getBoundingClientRect();pop.style.left=Math.max(8,Math.min(r.left,innerWidth-pr.width-8))+'px';pop.style.top=Math.max(8,Math.min(r.top-pr.height-10,innerHeight-pr.height-8))+'px'};place();popPlace=place;
 if(!popObserver){popObserver=new ResizeObserver(()=>{if(!pop.hidden)popPlace?.()});popObserver.observe(pop)}
 // masters.own copies the shared cue for this master, so its flashes and fader never meet the other masters' (2026-11-01).
 if($('#mpOwn'))$('#mpOwn').onclick=()=>quiet(command('masters.own',{slot:id}).then(r=>{toast(`Master ${slotIndex(id)+1} now has its own copy: ${show.cues.find(c=>c.id===r.created.cue)?.name??r.created.cue}.`);openMasterPop(id,anchor)}));
 $('#mpClose').onclick=closeMasterPop;$('#mpKey').onclick=()=>startLearning(id);$('#mpCue').onclick=()=>{closeMasterPop();cuePicker(id)};
 $$('[data-mp-action]').forEach(b=>b.onclick=()=>{$$('[data-mp-action]').forEach(x=>x.classList.toggle('active',x===b));setText($('#mpHint'),ACTIONS[b.dataset.mpAction][2]);quiet(command('masters.assign',{slot:id,action:b.dataset.mpAction}))});
 $('#mpFade').onchange=e=>quiet(command('masters.assign',{slot:id,fade:Math.max(0,Math.min(60,+e.target.value||0))}));
 $('#mpLabel').onchange=e=>quiet(command('masters.assign',{slot:id,label:e.target.value.trim()}));
 if($('#mpClear'))$('#mpClear').onclick=()=>{closeMasterPop();quiet(command('masters.assign',{slot:id,clear:true}))};
 $('#mpPriority').onchange=e=>quiet(command('masters.assign',{slot:id,priority:e.target.checked}));
 $('#mpSoloKill').onchange=e=>quiet(command('masters.assign',{slot:id,soloKill:e.target.checked}));
 // Tempo: follow the global tempo (cue.bpm) or not, and the cue's own speed (cue.speed). Saved on the master's cue.
 const saveTempo=()=>{const next=structuredClone(cue),on=$('#mpTempo').checked,sp=Math.max(.25,Math.min(4,+$('#mpSpeed').value||1));if(on)next.bpm=cue.bpm??Math.round(runtime?.tempo?.bpm??120);else delete next.bpm;if(sp===1)delete next.speed;else next.speed=sp;const sm=$('#mpTempo').closest('label').querySelector('small');if(sm)sm.textContent=on?`Plays at tap tempo ÷ ${next.bpm}`:'Off: it keeps its own speed';quiet(command('cue.save',{cue:next}).then(()=>toast(`${cue.name}: ${on?'follows the tempo':'own speed'}${sp!==1?` × ${sp}`:''}.`)))};
 if($('#mpTempo')){$('#mpTempo').onchange=saveTempo;$('#mpSpeed').onchange=saveTempo}
 $('#mpColor').onchange=e=>quiet(command('masters.assign',{slot:id,color:e.target.value}));
 $('#mpNote').onchange=e=>{const v=e.target.value.trim();quiet(command('masters.assign',v===''?{slot:id,clearMidi:true}:{slot:id,midi:{note:Math.max(0,Math.min(127,Math.round(+v))),channel:1}}))};
 // Sound trigger: the panel is loaded only when the sound module is on.
 const box=$('#mpSound');
 if(show.settings.modules?.sound?.enabled)import('./sound-panel.js').then(({mountSoundPanel})=>{if(box.isConnected&&!$('#masterPop').hidden)popCleanup=mountSoundPanel(box,{slot:id,command,quiet,toast,esc,icon,fillIcons,slotOf,cueOf:cid=>show.cues.find(c=>c.id===cid),getRuntime:()=>runtime})});
 else box.innerHTML=`<p class="hint">${icon('wave')} To flash this master from a drum or any audio input, turn on <strong>Sound triggers</strong> in Settings → Modules.</p>`;
}
// Switch a master's sound trigger on or off live (masters.sound): its badge, Shift + its key, or an APC40 Activator.
function toggleSound(id){quiet(command('masters.sound',{slot:id}).then(v=>toast(`Master ${slotIndex(id)+1}${slotOf(id)?.key?` (${keyLabel(slotOf(id).key)})`:''}: sound trigger ${v.created.sound?'on':'off'}.`)))}
function closeMasterPop(){$('#masterPop').hidden=true;popCleanup?.();popCleanup=null}
let popCleanup=null,popPlace=null,popObserver=null;
// Input meters and faders show −60…0 dBFS bottom to top, like a mixer channel strip.
const dbPct=db=>Math.max(0,Math.min(100,(db+60)/60*100));
// A master's level bar works like its fader (masters.level): drag it; at most one command every 60 ms while dragging.
function dragLevel(bar){
 const id=bar.dataset.masterLevel;let timer=null,next=null;const send=()=>{timer=null;if(next!==null){const v=next;next=null;quiet(command('masters.level',{slot:id,level:v}))}};
 const at=e=>{const r=bar.getBoundingClientRect();return Math.round(Math.max(0,Math.min(1,(r.bottom-e.clientY)/r.height))*100)/100};
 bar.onpointerdown=e=>{e.preventDefault();e.stopPropagation();bar.setPointerCapture(e.pointerId);next=at(e);send();
  bar.onpointermove=ev=>{next=at(ev);bar.querySelector('i').style.height=next*100+'%';bar.querySelector('b').style.bottom=next*100+'%';timer??=setTimeout(send,60)};
  bar.onpointerup=bar.onpointercancel=()=>{bar.onpointermove=null;clearTimeout(timer);send()}};
}
// Bank paging: the arrow keys or the chevrons move by as many masters as fit.
function paintBank(){
 const el=$('#masterBank');if(!el||$('#mastersPane').hidden)return;const first=el.querySelector('.master-slot'),w=(first?.getBoundingClientRect().width??124)+8,n=slots().length;
 const from=Math.min(n,Math.round(el.scrollLeft/w)+1),to=Math.min(n,Math.floor((el.scrollLeft+el.clientWidth+8)/w));
 setText($('#bankCount'),n?`${from}–${Math.max(from,to)} of ${n}`:'');$('#bankPrev').disabled=el.scrollLeft<=2;$('#bankNext').disabled=el.scrollLeft+el.clientWidth>=el.scrollWidth-2;
}
function pageBank(dir){const el=$('#masterBank');el.scrollBy({left:dir*el.clientWidth,behavior:'smooth'})}
// Live state per slot: Held (a flash is down), Running, Paused, with the cue's progress. Only changed slots are touched.
function paintMasters(r,force=false){
 if(!show||$('#mastersPane').hidden)return;
 // Connecting or unplugging the APC40 switches the numbers and colours (auto) on or off.
 if($('#masterBank').dataset.mode!==`${deskShows('deskNumbers')}${deskShows('deskColors')}`)return drawMasters();const running=new Map((r.running??[]).map(c=>[c.id,c])),held=new Set(r.masters?.held??[]);
 for(const el of $$('[data-master]')){const m=slotOf(el.dataset.master);if(!m?.cue)continue;const c=running.get(m.cue),st=held.has(m.id)?'held':c?(c.paused?'paused':'running'):'idle';
  if(force||el.dataset.st!==st){el.dataset.st=st;el.classList.toggle('held',st==='held');el.classList.toggle('running',st!=='idle'&&st!=='paused');el.classList.toggle('paused',st==='paused');setText(el.querySelector('.m-state em'),{held:'Held',running:'Running',paused:'Paused',idle:''}[st])}
  const bar=el.querySelector('.m-state b'),w=c?Math.min(100,c.elapsed/c.duration*100).toFixed(1)+'%':'0%';if(bar&&bar.style.width!==w)bar.style.width=w;
  const lv=el.querySelector('.m-level i'),cap=el.querySelector('.m-level b'),level=r.masters?.levels?.[m.id]??(c?1:0),h=Math.round(level*100)+'%';if(lv&&lv.style.height!==h){lv.style.height=h;cap.style.bottom=h}
  const meter=el.querySelector('.m-meter i');if(meter){const db=r.sound?.meter?.[m.id],mh=(db===undefined?0:dbPct(db)).toFixed(1)+'%';if(meter.style.height!==mh)meter.style.height=mh}}
 // The controller's fader bank (Bank ◀ ▶ on the APC40) is outlined on the eight masters it controls.
 const bank=r.controller?.bank;if(bank!==paintMasters.bank){paintMasters.bank=bank;$$('[data-master]').forEach((el,i)=>el.classList.toggle('in-bank',bank!==undefined&&i>=bank*8&&i<bank*8+8));
  if(bank!==undefined){const el=$$('[data-master]')[bank*8];el?.scrollIntoView({block:'nearest',inline:'start',behavior:'smooth'})}}
}
function designer(){
 dialog('Custom effect',`<div class="form-grid"><label class="mini"><span>Name</span><input id="fxName" value="My light study" type="text"></label><label class="mini"><span>Group</span><select id="fxGroup">${sortedGroups().map(g=>`<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('')}</select></label><label class="mini"><span>Effect</span><select id="fxType">${Object.entries(schema.effects).map(([id,d])=>`<option value="${id}">${esc(d.name)}</option>`).join('')}</select></label><label class="mini"><span>Duration · s</span><input id="fxDuration" type="number" value="20" min="1" max="3600"></label><label class="mini color"><span>Colors</span><span class="color-pair"><input id="fxColor" type="color" value="#52d3ff"><input id="fxSecondary" type="color" value="#b758ef"></span></label><label class="mini"><span>Speed</span><input id="fxSpeed" type="range" min=".05" max="4" step=".05" value=".8"></label><label class="mini"><span>Level</span><input id="fxIntensity" type="range" min="0" max="1" step=".01" value=".7"></label></div><p class="hint">Agents can build any multi-track cue with lights_cue_save; this form covers one track.</p><div class="dialog-actions"><button id="fxPreview" class="ghost-button"><span data-icon="eye"></span>Preview</button><button id="fxSave" class="primary"><span data-icon="plus"></span>Save &amp; add to page</button></div>`);
 $('#fxGroup').value=group&&group!=='all'?group:'backlights';$('#fxType').value='chase';
 const params=()=>({color:$('#fxColor').value,secondary:$('#fxSecondary').value,speed:+$('#fxSpeed').value,brightness:+$('#fxIntensity').value});
 $('#fxPreview').onclick=()=>{const duration=+$('#fxDuration').value;previewCue({cue:{id:'custom-preview',name:$('#fxName').value||'Custom effect',duration,loop:true,tracks:[{group:$('#fxGroup').value,effect:$('#fxType').value,start:0,duration,params:params(),fadeIn:.7,fadeOut:.7}]}}).then(()=>toast('Previewing in the visualizer only.'))};
 $('#fxSave').onclick=async()=>{const name=$('#fxName').value,id=uid('cue'),g=$('#fxGroup').value,type=$('#fxType').value,duration=+$('#fxDuration').value,p=params();await command('cue.save',{cue:{id,name,duration,loop:true,tracks:[{group:g,effect:type,start:0,duration,params:p,fadeIn:.7,fadeOut:.7}]}});if(page()){const pg=structuredClone(page());pg.cues.push({id:uid('entry'),cue:id,fade:2,follow:'manual'});await savePage(pg)}$('#dialog').close();toast('Effect saved to the library and page.')};
}
function editCue(cueId){
 const cue=structuredClone(show.cues.find(c=>c.id===cueId));if(!cue)return;
 dialog('Edit cue',`<label class="mini"><span>Name</span><input id="editName" type="text" value="${esc(cue.name)}"></label><div class="form-grid"><label class="mini"><span>Length · s</span><input id="editDuration" type="number" min=".1" max="3600" step=".5" value="${cue.duration}"></label><label class="check"><input id="editLoop" type="checkbox" ${cue.loop?'checked':''}>Loop</label><label class="check"><input id="editHold" type="checkbox" ${cue.hold?'checked':''}>Hold last frame</label></div>${cue.tracks.length?`<label class="mini"><span>Track</span><select id="editTrack">${cue.tracks.map((t,i)=>`<option value="${i}">${t.start}s · ${esc(t.group?show.groups.find(g=>g.id===t.group)?.name??t.group:(t.fixtures?.length??0)+' fixtures')} · ${esc(schema.effects[t.effect]?.name??t.effect)}</option>`).join('')}</select></label><div id="trackFields"></div>`:'<p class="hint">A recorded still look. Adjust fixtures and record a new look to change it, or edit the definition below.</p>'}<details class="more"><summary>${icon('edit')}Full cue definition</summary><textarea id="cueJson" spellcheck="false">${esc(JSON.stringify(cue,null,2))}</textarea><button id="saveJson" class="ghost-button">Validate &amp; save definition</button></details><div class="dialog-actions"><button id="cueSave" class="primary"><span data-icon="save"></span>Save cue</button></div>`);
 const sync=()=>{$('#cueJson').value=JSON.stringify(cue,null,2)};
 const draw=()=>{const t=cue.tracks[+$('#editTrack').value];t.params??={};if(t.effect==='code'){$('#trackFields').innerHTML=Object.keys(t.params.args??{}).length?`<div class="form-grid">${argInputs(t.params.args,'data-trackarg')}</div><p class="hint">A code effect: these are its settings. Its code is written by the assistant.</p>`:'<p class="hint">A code effect with no settings. Its code is written by the assistant.</p>';bindArgInputs('data-trackarg',(k,v)=>{t.params.args={...(t.params.args??{}),[k]:v};sync()});return}$('#trackFields').innerHTML=`<div class="form-grid"><label class="mini color"><span>Color</span><input id="editColor" type="color" value="${t.params.color??'#6ddcff'}"></label><label class="mini"><span>Speed</span><input id="editSpeed" type="number" min=".05" max="4" step=".05" value="${t.params.speed??1}"></label><label class="mini"><span>Level</span><input id="editIntensity" type="range" min="0" max="1" step=".01" value="${t.params.brightness??.8}"></label><label class="mini"><span>Position A</span><select id="editPoint"><option value="">Fixture home</option>${show.points.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label></div>`;$('#editPoint').value=t.params.pointA??'';for(const el of ['editColor','editSpeed','editIntensity','editPoint'])$('#'+el).onchange=()=>{t.params.color=$('#editColor').value;t.params.speed=+$('#editSpeed').value;t.params.brightness=+$('#editIntensity').value;if($('#editPoint').value)t.params.pointA=$('#editPoint').value;else delete t.params.pointA;sync()}};
 if(cue.tracks.length){draw();$('#editTrack').onchange=draw}
 $('#cueSave').onclick=async()=>{cue.name=$('#editName').value;cue.duration=+$('#editDuration').value;cue.loop=$('#editLoop').checked;if($('#editHold').checked)cue.hold=true;else delete cue.hold;for(const t of cue.tracks)if(t.start+t.duration>cue.duration)t.duration=Math.max(.1,cue.duration-t.start);await command('cue.save',{cue});$('#dialog').close();toast('Saved. The next GO uses the new version.')};
 $('#saveJson').onclick=async()=>{try{await command('cue.save',{cue:JSON.parse($('#cueJson').value)});$('#dialog').close();toast('Cue validated and saved.')}catch(e){toast(e.message)}};
}
function connection(){const o=runtime.output;dialog('Connection & diagnostics',`<div class="form-grid"><label class="mini"><span>Mac Ethernet address</span><select id="sourceIP">${[...new Set([show.settings.source,...o.interfaces.map(i=>i.address)])].map(ip=>`<option>${esc(ip)}</option>`).join('')}</select></label><label class="mini"><span>Hog FixtureNet address</span><input id="targetIP" type="text" value="${esc(show.settings.target)}"></label>${[1,2,3,4,5,6,7,8].map(u=>`<label class="mini"><span>Hog ${u} → Art-Net</span><input data-mapping="${u}" type="number" min="0" max="32767" placeholder="Not routed" value="${show.settings.mappings[u]??''}"></label>`).join('')}</div><button id="saveConnection" class="ghost-button"><span data-icon="save"></span>Save connection</button><dl class="diagnostic"><dt>Output</dt><dd>${o.armed?'Sending':'Disarmed'}</dd><dt>Receiver</dt><dd>Unconfirmed · UDP has no acknowledgment</dd><dt>Packets sent</dt><dd>${o.packets.toLocaleString()}</dd><dt>Last send error</dt><dd>${esc(o.lastError??'None')}</dd><dt>Engine delays</dt><dd>${runtime.slowFrames} intervals over 100 ms</dd><dt>Unreviewed movers</dt><dd>${show.fixtures.filter(f=>f.profile==='rogue'&&!f.calibration.reviewed).length} · spatial calibration pending</dd></dl><details class="more"><summary>${icon('list')}Recent events</summary><pre>${runtime.logs.map(l=>esc(l.at.slice(11,19)+' '+l.message)).join('\n')}</pre></details><p><a href="/help/hog-setup.html" target="_blank">Hog connection field guide ↗</a></p>`);$('#sourceIP').value=show.settings.source;$('#saveConnection').onclick=async()=>{await command('output.configure',{source:$('#sourceIP').value,target:$('#targetIP').value,mappings:Object.fromEntries($$('[data-mapping]').filter(e=>e.value.trim()!=='').map(e=>[e.dataset.mapping,+e.value]))});toast('Network settings saved.')}}
// Connect an agent: exact config for this Mac, copy buttons, and a live Connected state from agent.hello.
let connectInfo=null,connectClient=store.get('connectClient','claude-code');
const CLIENTS={
 'claude-code':{label:'Claude Code',where:'Run this once in a terminal. The agent picks it up in new sessions (or run /mcp in an open one).',snippet:c=>`claude mcp add ${c.name} -s user -e LIGHTS_URL=${c.url} -- "${c.node}" "${c.server}"`},
 'claude-desktop':{label:'Claude Desktop / Cursor',where:'Paste into Claude Desktop → Settings → Developer → Edit Config (claude_desktop_config.json), or Cursor’s ~/.cursor/mcp.json, then restart the app.',snippet:c=>JSON.stringify({mcpServers:{[c.name]:{command:c.node,args:[c.server],env:{LIGHTS_URL:c.url}}}},null,2)},
 'codex':{label:'Codex',where:'Add to ~/.codex/config.toml, then start a new Codex session.',snippet:c=>`[mcp_servers.${c.name}]\ncommand = "${c.node}"\nargs = ["${c.server}"]\nenv = { LIGHTS_URL = "${c.url}" }`},
 'other':{label:'Other',where:'Any MCP client that runs a local stdio server: command, arguments and one environment variable.',snippet:c=>`command: ${c.node}\nargs:    ${c.server}\nenv:     LIGHTS_URL=${c.url}`}
};
const agentBrief=()=>`You are connected to StageLight, a lighting desk, through its MCP server "stagelight" (tools named lights_*).
Start every session with lights_schema (commands, effects, presets, icons) and lights_status (show, pages, cue lists, fixtures, groups, what is live right now).
How the desk works: pages are scenes with cue lists (lights_page_save, lights_page_go). Effects layer on the current look (lights_fx_preview, then lights_fx_apply). Save changes into cues with lights_cue_record. Custom effects go in the library with lights_preset_save. lights_patch_report shows every fixture and its DMX.
Rules: preview first (lights_fx_preview, lights_preview_cue or lights_blind_set) and tell me what you see before anything goes live. Never call lights_output_arm unless I explicitly ask for physical output. A sent Art-Net packet is not proof a light responded. Do not invent fixture channel maps.`;
async function copyText(text,button){try{await navigator.clipboard.writeText(text)}catch{const t=document.createElement('textarea');t.value=text;document.body.append(t);t.select();document.execCommand('copy');t.remove()}const label=button.innerHTML;button.innerHTML=`${icon('check')}Copied`;setTimeout(()=>{if(button.isConnected)button.innerHTML=label},1500)}
async function agentHelp(){
 try{connectInfo??=await fetch('/api/connect').then(r=>r.json())}catch{return toast('Could not read connection details from the engine.')}
 const c=connectInfo,cl=CLIENTS[connectClient]??CLIENTS['claude-code'];
 dialog('Connect an agent',`<div id="agentStatus" class="agent-status"></div>
 <ol class="steps"><li><div class="step-head"><b>1</b><strong>Add StageLight to your agent</strong></div><div class="segmented small client-tabs">${Object.entries(CLIENTS).map(([k,v])=>`<button data-client="${k}" class="${k===connectClient?'active':''}">${esc(v.label)}</button>`).join('')}</div><p class="hint">${esc(cl.where)}</p><div class="copy-block"><pre id="clientSnippet">${esc(cl.snippet(c))}</pre><button class="chip-button accent" id="copySnippet">${icon('copy')}Copy</button></div></li>
 <li><div class="step-head"><b>2</b><strong>Reload the agent</strong></div><p class="hint">Restart it or reload its MCP servers. This window turns to <em>Connected</em> as soon as StageLight hears from it.</p></li>
 <li><div class="step-head"><b>3</b><strong>Give it its instructions</strong></div><p class="hint">Paste this as your first message so it knows how StageLight works and the safety rules.</p><div class="copy-block"><pre class="brief">${esc(agentBrief())}</pre><button class="chip-button accent" id="copyBrief">${icon('copy')}Copy instructions</button></div></li></ol>
 <details class="more"><summary>${icon('list')}All ${Object.values(schema.commands).filter(x=>!x.internal).length} tools</summary><pre id="mcpTools"></pre></details><p class="hint">Agent on another computer? Turn on Settings → Other computers and give its MCP server LIGHTS_URL=&lt;this Mac's IP&gt; (plus LIGHTS_CODE if you set a code), or run this MCP server on this Mac over ssh (<a href="/help/agent-api.html#remote" target="_blank">how ↗</a>).</p><p class="hint">Engine ${esc(c.url)} · MCP server ${esc(c.server)} · <a href="/help/agent-api.html" target="_blank">API and MCP reference ↗</a></p>`);
 $('#mcpTools').textContent=Object.entries(schema.commands).filter(([,x])=>!x.internal).map(([k])=>'lights_'+k.replaceAll('.','_')).join('\n');
 $$('[data-client]').forEach(b=>b.onclick=()=>{connectClient=b.dataset.client;store.set('connectClient',connectClient);agentHelp()});
 $('#copySnippet').onclick=e=>copyText(cl.snippet(c),e.currentTarget);$('#copyBrief').onclick=e=>copyText(agentBrief(),e.currentTarget);
 paintAgentStatus(runtime);
}
function paintAgentStatus(r){
 const agents=r?.agents??[];$('#agentChip').hidden=!agents.length;setText($('#agentChip span:last-child'),agents.length>1?`${agents.length} agents`:agents.length?'Agent connected':'');$('#agentChip').title=agents.map(a=>a.client+(a.version?' '+a.version:'')).join(', ');
 const el=$('#agentStatus');if(!el)return;const key=agents.map(a=>a.client+a.version).join('|');if(el.dataset.key===key&&el.innerHTML)return;el.dataset.key=key;
 el.className='agent-status '+(agents.length?'connected':'waiting');
 el.innerHTML=agents.length?`<span class="as-icon">${icon('check')}</span><div><strong>Connected</strong><small>${agents.map(a=>esc(a.client+(a.version?' '+a.version:''))).join(' · ')}</small></div><button class="primary" id="agentDone">Done</button>`:`<span class="as-icon"><i class="pulse-dot"></i></span><div><strong>Waiting for an agent…</strong><small>Follow the steps below. Nothing to press here — it updates by itself.</small></div>`;
 if($('#agentDone'))$('#agentDone').onclick=()=>$('#dialog').close();
}
// Show files (show.save / show.open / show.files, docs/SHOW-FILES.md): named shows in a folder on this Mac, like documents.
let showFileKey='';
// runtime.showFile.error: the show could not be written to disk (edits are live, not on disk). The dot becomes a warning
// with the reason as its title, and the reason is toasted once.
let saveErrorShown='';
function paintShowFile(r){const f=r?.showFile,err=f?.error??'',name=f?.name??show?.name.split('·')[0].trim()??'',key=`${name}|${f?.name?1:0}|${f?.dirty?1:0}|${err}`;if(key===showFileKey)return;showFileKey=key;const el=$('#showName');
 if(err&&err!==saveErrorShown)toast(`The show could not be saved to disk: ${err}. Your edits are live but not on disk.`,'error');saveErrorShown=err;
 el.innerHTML=`<span>${esc(name)}</span>${err?`<span class="save-warn" aria-label="Not saved to disk">${icon('warning')}</span>`:f?.dirty?'<i class="unsaved-dot" aria-hidden="true"></i>':''}`;el.classList.toggle('unsaved',!!f?.dirty);el.classList.toggle('save-failed',!!err);
 el.title=err?`Not saved to disk: ${err} · edits are live but not on disk`:!f?.name?'Not saved to a show file yet · ⌘S to save':f.dirty?`${f.name} · unsaved changes · ⌘S to save`:`${f.name} · saved · click to open another show`}
const when=iso=>new Date(iso).toLocaleString([],{dateStyle:'medium',timeStyle:'short'});
function folderBar(folder,back){return `<div class="file-folder"><span data-icon="folder"></span><span class="file-path" title="${esc(folder??'')}">${esc(folder?(folder.split('/').length>4?'…/'+folder.split('/').slice(-2).join('/'):folder):'No folder')}</span><button class="chip-button" id="fileFolder">Change…</button><button class="chip-button" id="fileReveal">Show in Finder</button></div>`}
function wireFolderBar(back){
 $('#fileReveal').onclick=()=>quiet(command('show.reveal',{}));
 $('#fileFolder').onclick=async()=>{try{const r=await fetch('/api/choose-folder',{method:'POST',headers:{'x-lights-token':token}}).then(r=>r.json());if(r.error)throw Error(r.error);if(r.path){await command('show.folder.set',{path:r.path});back()}}catch(e){toast(e.message)}};
}
async function saveShow(){const f=runtime?.showFile;if(!f?.name)return saveAsDialog();try{await command('show.save',{});toast(`Saved “${f.name}”.`)}catch{}}
async function saveAsDialog(){
 let list;try{list=await command('show.files')}catch{return}const cur=list.current.name??show.name.split('·')[0].trim();
 dialog('Save show as',`<label class="field-label" for="saveName">Name</label><input id="saveName" class="file-name" value="${esc(cur)}" maxlength="80" autocomplete="off" spellcheck="false">${folderBar(list.folder)}
  ${list.files.length?`<div class="field-label">In this folder</div><div class="pool-list file-list">${list.files.map(f=>`<button class="pool-row" data-file-name="${esc(f.name)}"><span class="pill-icon" data-icon="${f.valid?'show':'warning'}"></span><strong>${esc(f.name)}</strong><small>${esc(when(f.modified))}</small></button>`).join('')}</div>`:''}
  <p class="hint">Saves the whole show: patch, placement, groups, cues, pages, scenes and masters. Media files stay in this Mac's library.</p><div class="dialog-actions"><button class="ghost-button" id="saveCancel">Cancel</button><button class="primary" id="saveGo"><span data-icon="save"></span>Save</button></div>`);
 const input=$('#saveName');input.focus();input.select();wireFolderBar(saveAsDialog);$('#saveCancel').onclick=()=>$('#dialog').close();
 $$('[data-file-name]').forEach(b=>b.onclick=()=>{input.value=b.dataset.fileName;input.focus()});
 const go=async()=>{const name=input.value.trim().replace(/\.json$/i,'');if(!name)return toast('Name the show first.');
  const save=overwrite=>command('show.save',{name,...(overwrite?{overwrite}:{})}).then(()=>{$('#dialog').close();toast(`Saved “${name}”.`)}),same=n=>n.toLowerCase()===name.toLowerCase();
  // Saving over another file asks first; saving to the open show's own file is a plain Save.
  if(list.files.some(f=>same(f.name))&&!(list.current.name&&same(list.current.name)))return confirmDialog(`Replace “${name}”?`,`A show with this name is already in ${list.folder}. Saving replaces it with the current show.`,'Replace',()=>save(true));
  quiet(save(false))};
 $('#saveGo').onclick=()=>go();input.onkeydown=e=>{if(e.key==='Enter')go()};
}
async function openDialog(){
 let list;try{list=await command('show.files')}catch{return}let chosen=null;
 dialog('Open show',`<input id="openSearch" type="search" placeholder="Search ${list.files.length} saved shows" aria-label="Search shows"><div class="pool-list file-list" id="openList"></div>${folderBar(list.folder)}
  <div class="dialog-actions"><button class="ghost-button" id="openCancel">Cancel</button><button class="primary" id="openGo" disabled><span data-icon="upload"></span>Open</button></div>`);
 const draw=()=>{const q=$('#openSearch').value.trim().toLowerCase(),rows=list.files.filter(f=>!q||f.name.toLowerCase().includes(q)||f.title?.toLowerCase().includes(q));if(chosen&&!rows.some(f=>f.name===chosen))chosen=null;
  $('#openList').innerHTML=rows.map(f=>`<button class="pool-row file-row${f.name===chosen?' selected':''}" data-open="${esc(f.name)}" ${f.valid?'':'disabled'}><span class="pill-icon" data-icon="${f.valid?'show':'warning'}"></span><span class="file-main"><strong>${esc(f.name)}${f.name===list.current.name?' <em>open now</em>':''}</strong><small>${f.valid?`${esc(f.title&&f.title!==f.name?f.title+' · ':'')}${f.fixtures} fixtures · ${f.cues} cues`:'Not a StageLight show'}</small></span><small>${esc(when(f.modified))}</small></button>`).join('')||`<p class="hint">${list.files.length?'No show matches.':'No saved shows in this folder yet. Use Save show as… to make one.'}</p>`;
  fillIcons($('#openList'));$('#openGo').disabled=!chosen;
  $$('[data-open]').forEach(b=>{b.onclick=()=>{chosen=b.dataset.open;draw()};b.ondblclick=()=>{chosen=b.dataset.open;open()}})};
 const open=async()=>{if(!chosen)return;const name=chosen,f=runtime.showFile,run=async discard=>{await command('show.open',{name,...(discard?{discard}:{})});cancelAlignment();selected=[];group=null;standby=null;editingEntry=null;libCue=null;closeMasterPop();drawAll();$('#dialog').close();toast(`Opened “${name}”. Output remains disarmed.`)};
  // Like any document app: unsaved changes ask first, with Save offered when the show already has a file.
  if(f.dirty){dialog(`Open “${name}”?`,`<p>${f.name?`“${esc(f.name)}” has unsaved changes.`:'The current show has not been saved to a file. Cancel and use Save show as… to keep it.'} Opening replaces it; a copy stays in Settings → Show versions.</p><div class="dialog-actions"><button class="ghost-button" id="openNo">Cancel</button><button class="ghost-button danger" id="openDiscard">Don't save</button>${f.name?'<button class="primary" id="openSave"><span data-icon="save"></span>Save and open</button>':''}</div>`);
   $('#openNo').onclick=()=>$('#dialog').close();$('#openDiscard').onclick=()=>quiet(run(true));if($('#openSave'))$('#openSave').onclick=()=>quiet(command('show.save',{}).then(()=>run(false)));return}
  quiet(run(false))};
 $('#openSearch').oninput=draw;$('#openSearch').onkeydown=e=>{if(e.key==='Enter'){const first=$('[data-open]:not([disabled])');if(!chosen&&first)chosen=first.dataset.open;open()}};
 $('#openGo').onclick=open;$('#openCancel').onclick=()=>$('#dialog').close();wireFolderBar(openDialog);draw();$('#openSearch').focus();
}
function importDialog(){dialog('Import a show',`<p class="hint">Includes fixtures, placement, alignment, positions, groups, cues, pages and LED wall choice. Network settings stay. Output must be disarmed; the current show is backed up. Imported media files are not inside the show file.</p><input id="showFile" type="file" accept=".json,application/json" aria-label="Show file"><div class="dialog-actions"><button id="loadShow" class="primary"><span data-icon="upload"></span>Import</button></div>`);$('#loadShow').onclick=async()=>{try{const file=$('#showFile').files[0];if(!file)return toast('Choose an exported show file.');if(file.size>30e6)throw Error(`Show file is ${(file.size/1e6).toFixed(1)} MB: the limit is 30 MB`);await command('show.import',{show:JSON.parse(await file.text())});cancelAlignment();selected=[];group=null;standby=null;editingEntry=null;libCue=null;closeMasterPop();drawAll();$('#dialog').close();toast('Show imported. Output remains disarmed.')}catch(e){toast(e.message,'error')}}}
function helpDialog(){dialog('Guides',`<div class="pool-list"><a class="pool-row link" href="/help/operator.html" target="_blank"><span class="pill-icon" data-icon="show"></span><strong>Running the show</strong><small>Pages, GO, overrides</small></a><a class="pool-row link" href="/help/hog-setup.html" target="_blank"><span class="pill-icon" data-icon="plug"></span><strong>Hog 4 setup</strong><small>Field guide</small></a><a class="pool-row link" href="/help/mh7.html" target="_blank"><span class="pill-icon" data-icon="beam"></span><strong>MH7 notes</strong><small>Verified behavior</small></a><a class="pool-row link" href="/help/cloud-sync.html" target="_blank"><span class="pill-icon" data-icon="cloud"></span><strong>Sync shows with Dropbox</strong><small>Home and venue</small></a><a class="pool-row link" href="/help/firebase-sync.html" target="_blank"><span class="pill-icon" data-icon="cloud"></span><strong>Firebase cloud versions</strong><small>Push, pull, restore</small></a><a class="pool-row link" href="/help/triggers.html" target="_blank"><span class="pill-icon" data-icon="network"></span><strong>Triggers from other apps</strong><small>OSC setup</small></a><a class="pool-row link" href="/help/agent-api.html" target="_blank"><span class="pill-icon" data-icon="agent"></span><strong>Agent API</strong><small>HTTP, OSC, MCP</small></a></div><h3>Keys</h3><dl class="diagnostic"><dt>Space</dt><dd>GO</dd><dt>⌫</dt><dd>Back</dd>${Object.entries(DESK_NAMES).filter(([k])=>show.masters.desk[k]).map(([k,n])=>`<dt>${esc(keyLabel(show.masters.desk[k]))}</dt><dd>${n}</dd>`).join('')}<dt>← →</dt><dd>Page through the masters</dd><dt>Master keys</dt><dd>${esc(slots().filter(m=>m.key).slice(0,9).map(m=>keyLabel(m.key)).join(' '))}… shown on each master</dd><dt>Esc</dt><dd>Close panels</dd></dl><p class="hint">Version 0.2 prototype. The stage is an approximate spatial model, not a photometric simulator.</p>`)}
// Art-Net output: where the desk sends DMX and a check of the path (output.status / output.check / output.configure,
// the same commands agents use as lights_output_*). The check sends no DMX.
let lastCheck=null;
function outputSection(){
 return `<section class="prop net-settings"><h3><span data-icon="plug"></span>Art-Net output</h3>
 <div id="outState" class="out-state"></div>
 <div class="form-grid"><label class="mini"><span>Network card</span><select id="outSource"></select></label>
 <label class="mini"><span>Console or Art-Net node IP</span><input id="outTarget" type="text" inputmode="decimal" spellcheck="false" value="${esc(show.settings.target)}" placeholder="10.0.0.1"></label></div>
 <div class="dialog-actions left"><button id="outCheck" class="ghost-button"><span data-icon="network"></span>Check connection</button><button id="outSave" class="ghost-button"><span data-icon="save"></span>Save addresses</button><button id="outMore" class="link-button">Universe mapping…</button></div>
 <ul id="outSteps" class="check-steps"></ul>
 <p class="hint">The check pings the address and asks it to identify itself over Art-Net. It sends no DMX. Agents: lights_output_status, lights_output_check.</p></section>`;
}
function paintOutputState(){
 const el=$('#outState');if(!el)return;const o=runtime.output,key=[o.armed,o.packets,o.lastError,o.failing,o.sourceAdapter,show.settings.source].join('|');if(el.dataset.key===key)return;el.dataset.key=key;
 el.className='out-state '+(o.armed?'live':'off');
 el.innerHTML=o.armed&&o.failing?`<i></i><div><strong>Output armed · packets are not getting out</strong><small>${esc(o.lastError??'Art-Net send failed')} · ${o.recovering?'reopening the socket':'still trying'} · ${o.packets.toLocaleString()} packets sent so far</small></div>`:o.armed?`<i></i><div><strong>Output on</strong><small>Sending to ${esc(show.settings.target)}${o.sourceAdapter?' from '+esc(o.sourceAdapter):''} · ${esc(show.settings.source)}${o.sourceFollowed?' (card IP changed from '+esc(o.sourceFollowed.from)+')':''} · ${o.packets.toLocaleString()} packets${o.lastError?' · '+esc(o.lastError):''}</small></div>`:`<i></i><div><strong>Output off</strong><small>Nothing is sent to the rig. The visualizer is preview only until you arm output.</small></div><button class="primary danger small" id="outArm">Arm output…</button>`;
 if($('#outArm'))$('#outArm').onclick=armDialog;
}
function paintChecks(c){
 const el=$('#outSteps');if(!el)return;if(!c){el.innerHTML='';return}
 el.innerHTML=c.steps.map(x=>`<li class="${x.ok?'ok':'bad'}">${icon(x.ok?'check':'warning')}<span>${esc(x.label)}</span></li>`).join('')+`<li class="muted"><span>Checked ${esc(new Date(c.at).toLocaleTimeString())} · ${esc(c.target)}</span></li>`;
}
// Network card picker: Automatic (the card on the console's subnet) or a named card, whatever IP it has now.
const subnetOf=(ip,mask)=>{const n=x=>x.split('.').reduce((a,v)=>a*256+Number(v),0);return (n(ip)&n(mask))>>>0};
function cardFor(target){return runtime.output.interfaces.find(i=>!i.internal&&/^\d+\.\d+\.\d+\.\d+$/.test(target)&&subnetOf(i.address,i.netmask)===subnetOf(target,i.netmask))??null}
function paintCards(){const sel=$('#outSource');if(!sel)return;const target=$('#outTarget')?.value.trim()||show.settings.target,cards=runtime.output.interfaces.filter(i=>!i.internal),auto=cardFor(target),chosen=sel.dataset.chosen??show.settings.adapter??'auto';
 const opts=[`<option value="auto">Automatic · ${auto?esc(auto.name+' · '+auto.address):'no card on '+esc(target)+"'s subnet"}</option>`,...cards.map(i=>`<option value="${esc(i.name)}">${esc(i.name)} · ${esc(i.address)}${auto?.name===i.name?' · same subnet as console':''}</option>`)];
 if(chosen!=='auto'&&!cards.some(i=>i.name===chosen))opts.push(`<option value="${esc(chosen)}">${esc(chosen)} · not connected</option>`);
 sel.innerHTML=opts.join('');sel.value=chosen}
function wireOutputSection(){
 paintCards();$('#outSource').onchange=e=>{e.target.dataset.chosen=e.target.value};$('#outTarget').oninput=paintCards;paintOutputState();paintChecks(lastCheck&&lastCheck.target===show.settings.target?lastCheck:null);
 const addr=()=>{const target=$('#outTarget').value.trim(),adapter=$('#outSource').value,card=adapter==='auto'?cardFor(target):runtime.output.interfaces.find(i=>i.name===adapter);return {adapter,target,source:card?.address??show.settings.source}};
 $('#outCheck').onclick=async e=>{const b=e.currentTarget;b.disabled=true;$('#outSteps').innerHTML=`<li class="muted"><span>Checking ${esc(addr().target)}…</span></li>`;try{lastCheck=await command('output.check',addr());paintChecks(lastCheck)}catch{$('#outSteps').innerHTML=''}finally{if(b.isConnected)b.disabled=false}};
 $('#outSave').onclick=async()=>{const a=addr();try{await command('output.configure',{...a,mappings:show.settings.mappings});toast(runtime.output.armed?`Output now sending to ${a.target}.`:'Addresses saved.')}catch{}};
 $('#outMore').onclick=connection;
}
// Other computers (docs/REMOTE-ACCESS.md, remote.status / remote.configure, lights_remote_*): one switch lets computers on
// this network reach StageLight (LiveStage over OSC, the wall video link, agents over HTTP), with an optional numeric code.
// Off by default; saved on this Mac, not in the show.
let remoteTimer=null;
const remoteSection=()=>`<section class="prop" id="remoteSection"><h3><span data-icon="network"></span>Other computers</h3><div id="remoteBody"><p class="hint">Loading…</p></div></section>`;
async function drawRemote(full=true){
 const el=$('#remoteBody');if(!el){clearInterval(remoteTimer);return}let r;try{r=await fetchRemote()}catch{return}if(!$('#remoteBody'))return;
 // The 3 s refresh repaints only the state line and the computers list, never the fields being edited.
 if(!full&&el.dataset.drawn)return paintRemoteLive(r);el.dataset.drawn='1';
 const ip=r.addresses[0]?.address??null,http=r.addresses[0]?.http??`http://<this Mac's IP>:${r.port}`;
 el.innerHTML=`<div id="remoteState" class="out-state"></div>
 <label class="check-row"><label class="switch small"><input type="checkbox" id="remoteOn" ${r.enabled?'checked':''}><span></span></label> Let other computers on this network connect</label>
 ${r.enabled?`<label class="field-label">On the other computer, use this Mac's address</label><div class="pool-list">${r.addresses.map(a=>`<div class="pool-row"><span class="pill-icon">${icon('network')}</span><strong class="addr-ip">${esc(a.address)}</strong><small>${esc(a.name)} · LiveStage: host ${esc(a.address)}, port ${r.oscPort??1461} · agents ${esc(a.http)}</small><button class="round-button small" data-copy-ip="${esc(a.address)}" title="Copy ${esc(a.address)}">${icon('copy')}</button></div>`).join('')||'<p class="hint">This Mac is not on a network right now.</p>'}</div>`:''}
 <div class="form-grid"><label class="mini"><span>Code (optional, digits)</span><input id="remoteCode" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" maxlength="12" placeholder="No code" value="${esc(r.code??'')}"></label></div>
 <div class="dialog-actions left"><button id="remoteCodeSave" class="ghost-button"><span data-icon="save"></span>Save code</button><button id="remoteCodeNew" class="ghost-button"><span data-icon="key"></span>Make one</button>${r.code?'<button id="remoteCodeClear" class="link-button">No code</button>':''}${r.enabled?`<button class="ghost-button" id="remoteCopyCmd">${icon('copy')}Copy agent command</button>`:''}</div>
 <p class="hint">${r.code?'Other computers send this code once (LiveStage: the same code in Settings → StageLight), then stay connected until you change it.':'With no code, any computer on this network that has this Mac\'s address can connect.'}</p>
 <label class="check-row"><input type="checkbox" id="remoteLive" ${r.allowLive?'checked':''}> Let other computers run the live rig while output is armed (agents and apps over HTTP; LiveStage's OSC cues always work)</label>
 <details class="more"><summary>${icon('list')}Port</summary><div class="form-grid"><label class="mini"><span>HTTP port for agents and apps</span><input id="remotePort" type="number" min="1024" max="65535" value="${r.port}" ${r.portFromEnv?'disabled title="Set by LIGHTS_REMOTE_PORT"':''}></label></div><div class="dialog-actions left"><button id="remotePortSave" class="ghost-button"><span data-icon="save"></span>Save port</button></div></details>
 <div id="remoteClients"></div>
 <p class="hint">Only computers on this Mac's local network (or a VPN such as Tailscale) are let in. They can never arm output, unlock, import or open shows, or change these settings. There is no encryption, so keep it to the show network. Agents: lights_remote_status.</p>`;
 paintRemoteLive(r);
 const save=async args=>{try{await command('remote.configure',args)}catch{}drawRemote()};
 $('#remoteOn').onchange=e=>save({enabled:e.target.checked});
 $('#remoteCodeSave').onclick=()=>{const c=$('#remoteCode').value.trim();if(c&&!/^\d{4,12}$/.test(c))return toast('The code is 4 to 12 digits, like 345677.');save({code:c})};
 $('#remoteCodeNew').onclick=()=>{const c=String(crypto.getRandomValues(new Uint32Array(1))[0]%1e6).padStart(6,'0');save({code:c})};
 $('#remoteCodeClear')?.addEventListener('click',()=>save({code:''}));
 $('#remoteLive').onchange=e=>save({allowLive:e.target.checked});
 $('#remotePortSave').onclick=()=>{const port=+$('#remotePort').value;if(r.portFromEnv||port===r.port)return;save({port})};
 $$('[data-copy-ip]').forEach(b=>b.onclick=e=>copyText(b.dataset.copyIp,e.currentTarget));
 $('#remoteCopyCmd')?.addEventListener('click',e=>copyText(`claude mcp add stagelight-show -e LIGHTS_URL=${ip??http}${r.code?` -e LIGHTS_CODE=${r.code}`:''} -- node /path/to/stagelight/mcp/server.mjs`,e.currentTarget));
}
const fetchRemote=()=>command('remote.status');
// Show network (StageNet, docs/STAGENET.md; network.peers / network.test / network.add, the same commands agents use as
// lights_network_*): every StageMics, LiveStage and StageLight on this network, found by itself (UDP 1449), so nobody
// types IPs that change. Read-only: nothing here changes a show, a desk or the rig. Refreshed every 3 s while Settings is open.
let stageNetTimer=null;const stageNetTests=new Map();
const stageNetSection=()=>`<section class="prop" id="stageNetSection"><h3><span data-icon="network"></span>Show network</h3><div id="stageNetBody"><p class="hint">Loading…</p></div></section>`;
const stageNetAge=ms=>ms<3000?'now':ms<60000?Math.round(ms/1000)+' s ago':Math.round(ms/60000)+' min ago';
async function drawStageNet(){
 const el=$('#stageNetBody');if(!el){clearInterval(stageNetTimer);return}let r;try{r=await command('network.peers')}catch{return}if(!$('#stageNetBody'))return;
 if(!el.dataset.drawn){el.dataset.drawn='1';
  el.innerHTML=`<div id="stageNetState" class="out-state"></div><div id="stageNetList" class="pool-list"></div>
  <div class="form-grid"><label class="mini"><span>App on another subnet? Its computer's IP</span><input id="stageNetAddr" type="text" inputmode="decimal" spellcheck="false" placeholder="192.168.5.20"></label></div>
  <div class="dialog-actions left"><button id="stageNetAdd" class="ghost-button">${icon('plus')}Add address</button></div><div id="stageNetManual"></div>
  <p class="hint">StageMics, LiveStage and StageLight find each other by themselves on the same network, so nobody types an IP that DHCP can change. Each app must be running and its computer's firewall must let UDP 1449 in. Read-only: nothing here changes a show, a desk or the rig. Agents: lights_network_peers, lights_network_test, lights_network_add.</p>`;
  $('#stageNetAdd').onclick=async e=>{const a=$('#stageNetAddr').value.trim();if(!/^\d{1,3}(\.\d{1,3}){3}$/.test(a))return toast('Type an IPv4 address, like 192.168.5.20.');const b=e.currentTarget;b.disabled=true;
   try{const x=await command('network.add',{address:a});toast(x.note);$('#stageNetAddr').value=''}catch{}finally{if(b.isConnected)b.disabled=false}drawStageNet()};
 }
 const st=$('#stageNetState'),me=r.self;
 if(st){st.className='out-state '+(r.listening?'open':'off');st.innerHTML=`<i></i><div><strong>${r.listening?`${r.peers.length?r.peers.length+(r.peers.length===1?' app':' apps'):'No other app'} seen`:'Not listening'}</strong><small>${esc(r.error??(me?`This computer: ${me.addrs[0]??'no network'} · OSC ${me.ports?.osc??'off'}${me.ports?.http?` · other computers ${me.ports.http}`:''} · StageNet ${r.port}${me.addrs.length>1?` (also ${me.addrs.slice(1).join(', ')})`:''} · announced as ${me.name} · ${me.status}`:'StageNet is off in this engine.'))}</small></div>`}
 const list=$('#stageNetList');
 if(list)list.innerHTML=r.peers.map(p=>{const t=stageNetTests.get(p.id);
  const links=p.links.map(l=>`${esc(l.to)} ${esc(l.target)}${l.ok===true?' ✓':l.ok===false?' ✗':''}`).join(', ');
  return `<div class="pool-row stagenet-peer"><span class="net-dot ${p.online?'on':'late'}" title="${p.online?'Online':'Last heard '+stageNetAge(p.ageMs)}"></span><div class="stagenet-text"><strong>${esc(p.label)} · ${esc(p.name)}${p.showMachine?' <span class="badge auto">Show machine</span>':''}${p.manual?' <span class="badge muted">by address</span>':''}</strong>
   <small>${esc(p.host||p.ip)} · ${esc(p.ip)}${p.version?' · v'+esc(p.version):''}${p.show?' · show '+esc(p.show):''}${p.busy?' · '+esc(p.busy):''}</small><small>${esc(p.status)}${links?' · '+links:''}</small>
   ${t?`<small class="${t.running?'':t.ok?'ok-text':'warn'}">${t.running?'Testing…':esc(t.steps.map(s=>s.label).join(' · '))}</small>`:''}</div>
   <button class="ghost-button small" data-stagenet-test="${esc(p.id)}">Test the link</button></div>`}).join('')||`<p class="hint">${r.listening?'No StageMics, LiveStage or other StageLight heard yet. They appear within a few seconds of starting on this network.':''}</p>`;
 $$('[data-stagenet-test]').forEach(b=>b.onclick=async()=>{const id=b.dataset.stagenetTest;stageNetTests.set(id,{running:true,steps:[]});drawStageNet();
  try{stageNetTests.set(id,await command('network.test',{peer:id}))}catch(e){stageNetTests.set(id,{ok:false,steps:[{label:e.message||'The test failed'}]})}drawStageNet()});
 const man=$('#stageNetManual');
 if(man)man.innerHTML=r.manual.length?`<div class="badges">${r.manual.map(a=>`<span class="badge">${esc(a)}${r.peers.some(p=>p.ip===a)?'':' · no answer'} <button class="link-button" data-stagenet-remove="${esc(a)}" title="Stop asking ${esc(a)}">${icon('close')}</button></span>`).join('')}</div>`:'';
 $$('[data-stagenet-remove]').forEach(b=>b.onclick=async()=>{try{await command('network.add',{address:b.dataset.stagenetRemove,remove:true})}catch{}drawStageNet()});
}
function paintRemoteLive(r){
 const st=$('#remoteState');if(st){st.className='out-state '+(r.enabled&&r.listening?'open':'off');st.innerHTML=`<i></i><div><strong>${r.enabled?(r.listening?`On${r.code?' · code needed':''}${r.connected?` · ${r.connected} connected`:''}`:'On, but not listening'):'Off'}</strong><small>${r.enabled?(r.listening?esc(r.addresses.map(a=>a.address).join(', ')||'No network'):esc(r.error??'starting…')):'Only this Mac can reach StageLight.'}</small></div>`}
 const el=$('#remoteClients');if(!el)return;
 el.innerHTML=r.clients.length?`<label class="field-label">Computers seen</label><div class="pool-list">${r.clients.slice(0,8).map(c=>`<div class="pool-row"><span class="pill-icon">${icon(c.connected?'agent':'network')}</span><strong>${esc(c.ip)}${c.connected?' · connected':''}</strong><small>${esc(c.client??c.via.map(v=>v==='osc'?'OSC':v==='http'?'HTTP':v).join(' + '))} · ${c.commands} commands${c.refused?` · ${c.refused} refused`:''} · last ${esc(new Date(c.lastSeen).toLocaleTimeString())}${c.lastCommand?' · '+esc(c.lastCommand):''}</small></div>`).join('')}</div>`:r.enabled?'<p class="hint">No other computer has connected yet.</p>':''}
// Running cues (cue.pause / cue.release, docs/CUE-PLAYBACK.md) live on their own cue-list rows: while a cue runs, its
// play/GO button becomes Pause (Play again while paused) and a Stop button appears beside it. Rows change only when the
// running set or a paused state changes.
let entryControlsKey=null;
function paintRunning(r){
 const fd=r.find,hud=$('#findHud');if(hud){hud.hidden=!fd?.active;if(fd?.active){$('#findId').textContent=fd.id;$('#findName').textContent=fd.name!==fd.id?fd.name:(fd.profile??'');$('#findCount').textContent=`Find · ${fd.index+1} / ${fd.total}${fd.patch?' · '+fd.patch:''}`}}
 const fb=$('#findButton');if(fb){fb.classList.toggle('active',!!fd?.active);fb.setAttribute('aria-pressed',fd?.active?'true':'false')}
 const btn=$('#highlightButton');if(btn){btn.classList.toggle('active',!!r.highlight);btn.setAttribute('aria-pressed',r.highlight?'true':'false')}
 const running=new Map((r.running??[]).map(c=>[c.id,c])),key=[...running.values()].map(c=>c.id+(c.paused?'p':'')).join('|')+'#'+rev;
 if(key===entryControlsKey)return;entryControlsKey=key;
 $$('[data-entry-row]').forEach(row=>{const go=row.querySelector('[data-go-entry]'),stop=row.querySelector('[data-stop-entry]');if(!go)return;
  const cueId=stop?.dataset.stopEntry,c=cueId&&running.get(cueId),state=c?(c.paused?'paused':'playing'):'idle';
  go.dataset.icon0??=go.dataset.icon;go.dataset.title0??=go.title;go.dataset.cue=cueId??'';
  if(go.dataset.run!==state){go.dataset.run=state;go.innerHTML=icon(state==='playing'?'pause':state==='paused'?'play':go.dataset.icon0);go.title=state==='playing'?'Pause: freeze this cue where it is':state==='paused'?'Resume from where it paused':go.dataset.title0;go.classList.toggle('active',state!=='idle')}
  if(stop)stop.hidden=state==='idle';row.classList.toggle('running',state!=='idle');row.classList.toggle('paused',state==='paused')});
}
// The active scene shows under Now, and Stop says it fades back to it. The Scenes list redraws only when it changes.
function paintScene(r){
 const sc=r.scene,line=$('#sceneLine');if(line.hidden!==!sc)line.hidden=!sc;if(sc)setText(line.lastElementChild,'Scene · '+sc.name);
 const sk=show?.masters?.desk?.stop,stopTitle=`Stop all${sk?` (${keyLabel(sk)})`:''}: running cues stop and manual changes clear · ${sc?`fade back to scene ${sc.name}`:'fade to dark'}`;if($('#stopButton').title!==stopTitle)$('#stopButton').title=stopTitle;
 if(railTab==='scenes'&&(sc?.id??'')!==sceneKey)drawPages();
}
// Tap tempo (tempo.tap / tempo.set / tempo.scale, docs/MIDI-AND-SOUND.md): cues with a bpm follow the live tempo. The
// beat dot is a CSS animation restarted only when the tempo or the last tap changes.
let tempoKey='';
function paintTempo(r){
 const t=r.tempo??{},bpm=t.bpm??t.cue;setText($('#bpmValue'),bpm?String(Math.round(bpm*10)/10):'—');setText($('#bpmSource'),t.bpm?(t.source==='tap'?'TAP':'BPM'):t.cue?'CUE':'BPM');
 $('#tempo').classList.toggle('live',!!t.bpm);$('[data-tempo="reset"]').disabled=!t.bpm;$('#tapButton').title=t.bpm?`Live tempo ${t.bpm} BPM${t.cue?` (cue ${t.cue})`:''}: tap on the beat (T). Shift+T or ↺ goes back to the cue's own tempo.`:t.cue?`The cue's own tempo, ${t.cue} BPM: tap on the beat (T) to follow the band`:'Tap tempo (T): tap on the beat';
 // A live tempo far from the cue's own (a stray tap: 58 BPM on 2026-11-01) shows amber with the speed it plays the cues at.
 $('#tempo').classList.toggle('far',!!t.far);if(t.far){setText($('#bpmSource'),`×${t.ratio}`);$('#tapButton').title=`Live tempo ${t.bpm} BPM against the cue's ${t.cue??'own'} BPM: cues play at ×${t.ratio}. Shift+T or ↺ goes back to the cue's own tempo.`}
 const key=bpm+'|'+(t.anchorAt??'');if(key===tempoKey)return;tempoKey=key;
 const dot=$('#tapButton .beat-dot');dot.style.animation='none';if(!bpm)return;void dot.offsetWidth;const p=60/bpm;dot.style.animation=`beat ${p}s linear ${-(((Date.now()-(t.anchorAt??Date.now()))/1000)%p)}s infinite`;
}
// Sound hits blink their master (runtime.sound.hits), so even a hit shorter than a desk frame is seen.
const lastHits={};
const blink=el=>{if(!el)return;el.classList.remove('hit-blink');void el.offsetWidth;el.classList.add('hit-blink')};
function paintHits(r){for(const [id,n] of Object.entries(r.sound?.hits??{})){if(lastHits[id]!==undefined&&n!==lastHits[id])blink($(`[data-master="${CSS.escape(id)}"]`));lastHits[id]=n}}
// Performance lock (performance.lock): one click locks; unlocking needs the padlock held for a second.
let lockKey='';
// Manual takeover (docs/MANUAL-TAKEOVER.md): the SOS when the show goes out of sync. One press, no question: LiveStage, other
// apps, other computers and agents are ignored (counted and logged by the engine), the operator's own controls keep working.
// Following remote commands again asks first; nothing ignored is replayed.
let takeoverKey='';
function paintTakeover(r){const t=r.takeover??{on:false},key=JSON.stringify(t);if(key===takeoverKey)return;takeoverKey=key;
 const b=$('#takeoverButton'),bar=$('#takeoverBanner');if(!b||!bar)return;b.classList.toggle('on',!!t.on);b.setAttribute('aria-pressed',String(!!t.on));document.body.classList.toggle('takeover',!!t.on);
 b.title=t.on?'Manual takeover is on: press to follow remote commands again':'Manual takeover: ignore commands from LiveStage and other apps and run the show by hand';
 bar.hidden=!t.on;if(!t.on)return;
 // Built once; later only the text changes, so a stream of ignored commands never swaps the button under the operator's finger.
 if(!$('#takeoverOff')){bar.innerHTML=`${icon('hand')}<span><strong>MANUAL TAKEOVER</strong>: <span id="takeoverText"></span></span><button class="primary" id="takeoverOff">Follow remote commands again</button>`;$('#takeoverOff').onclick=followRemoteAgain}
 $('#takeoverText').textContent=`commands from LiveStage and other apps are ignored · ${t.ignored} ignored${t.last?`, last: ${t.last.what} from ${t.last.from}`:''}`}
function followRemoteAgain(){confirmDialog('Follow remote commands again?','LiveStage, other apps, other computers and agents will control StageLight again from now on. Nothing that was ignored is replayed.','Follow remote commands again',()=>command('takeover.set',{on:false}))}
$('#takeoverButton').onclick=()=>runtime?.takeover?.on?followRemoteAgain():quiet(command('takeover.set',{on:true}));
function paintLock(r){
 const on=!!r.locked,key=on+'|'+mode;if(key===lockKey)return;lockKey=key;document.body.classList.toggle('locked',on);const b=$('#lockButton');b.setAttribute('aria-pressed',String(on));
 b.innerHTML=`${icon(on?'lock':'unlock')}<span>${on?'Locked':'Unlocked'}</span><i class="hold-fill"></i>`;b.title=on?'Locked for the show: hold for 1 second to unlock':'Lock the show for the performance: editing off, playback on';$('#lockBanner').hidden=!(on&&mode!=='show');fillIcons($('#lockBanner'));
}
{const b=$('#lockButton');let hold=null,downLocked=false;
 addEventListener('blur',()=>{if(hold){clearTimeout(hold);hold=null;b.classList.remove('holding')}});
 b.onpointerdown=e=>{downLocked=!!runtime?.locked;if(!downLocked)return;e.preventDefault();b.classList.add('holding');hold=setTimeout(()=>{hold=null;b.classList.remove('holding');quiet(command('performance.lock',{enabled:false}).then(()=>toast('Unlocked: the show can be edited.')))},1000)};
 b.onpointerup=b.onpointerleave=b.onpointercancel=()=>{if(hold){clearTimeout(hold);hold=null;b.classList.remove('holding');toast('Hold the padlock for a second to unlock.')}};
 b.onclick=()=>{if(downLocked){downLocked=false;return}if(!runtime?.locked)quiet(command('performance.lock',{enabled:true}).then(()=>toast('Locked for the show. A version was saved. Hold the padlock to unlock.')))}}
// Desk code changed on disk while the engine kept running (runtime.desk, engine/desk-build.mjs): offer a reload, never
// force one, since a reload mid-show lets go of held keys. Shown with the health banner.
const deskUpdate=r=>r.desk?.build&&deskBuild&&r.desk.build!==deskBuild?[{id:'desk',level:'warn',message:'The desk was updated on this Mac. Reload when you have a moment (held keys are let go).',reload:true}]:[];
// runtime.health: problems the operator must see during a show, worst first. Redrawn only when the list changes.
// × hides one warning for this viewer until its message changes or the problem clears and comes back (the engine still
// reports it in status / lights_status). Not saved anywhere: a reload shows it again.
let healthKey='';const healthHidden=new Map();
function paintHealth(r){const all=[...(r.health??[]),...deskUpdate(r)];for(const [id] of healthHidden)if(!all.some(h=>h.id===id))healthHidden.delete(id);
 const list=all.filter(h=>healthHidden.get(h.id)!==h.message),key=JSON.stringify(list);if(key===healthKey)return;healthKey=key;const el=$('#healthBar');if(!el)return;el.hidden=!list.length;
 el.innerHTML=list.map((h,i)=>`<p class="${h.level==='error'?'error':''}">${icon('warning')}<span>${esc(h.message)}${h.reload?' <button class="chip-button small" id="deskReload">Reload the desk</button>':''}${h.clear?` <button class="chip-button small" data-clear-held="${i}">Clear these fixtures</button>`:''}</span><button class="health-close" data-health="${i}" aria-label="Hide this message">${icon('close')}</button></p>`).join('');if($('#deskReload'))$('#deskReload').onclick=()=>location.reload();
 el.querySelectorAll('[data-clear-held]').forEach(b=>b.onclick=()=>quiet(command('override.release',{ids:list[+b.dataset.clearHeld].clear})));
 el.querySelectorAll('[data-health]').forEach(b=>b.onclick=()=>{const h=list[+b.dataset.health];healthHidden.set(h.id,h.message);healthKey='';paintHealth(runtime)})}
// After an unexpected engine restart during a show (runtime.resume): one press puts it back; nothing happens on its own.
let resumeKey='';
function paintResume(r){
 const x=r.resume,key=x?JSON.stringify(x):'';if(key===resumeKey)return;resumeKey=key;const bar=$('#resumeBar');bar.hidden=!x;if(!x)return;
 const at=x.at?new Date(x.at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):'',cues=x.running?.length?`${x.running.length} running cue${x.running.length===1?'':'s'} (${x.running.map(esc).join(', ')})`:null;
 const parts=[x.armed?'arm output':null,x.scene?`scene ${esc(x.scene)}`:null,x.cue?`${esc(x.page)} cue ${x.cue.number} “${esc(x.cue.name)}”`:null,cues,x.overrides||x.effects?`${x.overrides+x.effects} manual change${x.overrides+x.effects===1?'':'s'}`:null,x.kills?`${x.kills} kill${x.kills===1?'':'s'}`:null,x.blackout?'blackout':null,x.tempo?`${x.tempo} BPM`:null].filter(Boolean);
 bar.innerHTML=`${icon('warning')}<div><strong>${x.reason==='restart'?`The engine was restarted${at?' at '+at:''} while the rig held its look.`:`The engine restarted${at?' at '+at:''} during the show.`}</strong><small>Resume puts it all back in one go, output last so nothing goes dark: ${parts.join(' · ')||'nothing was live'}.${x.armed?' This arms physical output.':''}</small></div><button class="primary${x.armed?' danger':''}" id="resumeGo">Resume</button><button class="ghost-button" id="resumeNo">Dismiss</button>`;
 $('#resumeGo').onclick=()=>quiet(command('resume.apply',x.armed?{confirmation:'ENABLE_PHYSICAL_OUTPUT'}:{}).then(()=>toast('Resumed where the show was.')));$('#resumeNo').onclick=()=>quiet(command('resume.dismiss',{}));
}
// Pre-show check (show.check): rig path, patch and safety in one list, plus rig check and lock.
function preshowDialog(){
 dialog('Pre-show check','<p class="hint">Checks the path to the rig, the patch and show safety. Sends no DMX.</p><ul class="check-list" id="checkRows"><li class="muted"><div><strong>Checking…</strong></div></li></ul><div class="dialog-actions"><button class="ghost-button" id="checkAgain"><span data-icon="restore"></span>Check again</button><button class="ghost-button" id="checkRig"><span data-icon="play"></span>Run rig check</button><button class="primary" id="checkLock"><span data-icon="lock"></span>Lock for the show</button></div>');
 const run=async()=>{$('#checkRows').innerHTML='<li class="muted"><div><strong>Checking…</strong></div></li>';try{const c=await command('show.check',{});$('#checkRows').innerHTML=c.rows.map(r=>`<li class="${r.state}"><span class="ck">${icon(r.state==='pass'?'check':r.state==='fail'?'close':'warning')}</span><div><strong>${esc(r.label)}</strong><small>${esc(r.detail)}</small></div></li>`).join('')}catch{$('#checkRows').innerHTML=''}};
 const rig=show.pages.find(p=>/rig/i.test(p.id+' '+p.name));$('#checkRig').disabled=!rig?.cues.length;$('#checkRig').title=rig?`GO “${rig.name}”`:'No rig check page';
 $('#checkRig').onclick=()=>{$('#dialog').close();quiet(command('page.go',{id:rig.id,entry:rig.cues[0].id}))};$('#checkAgain').onclick=run;
 $('#checkLock').disabled=!!runtime.locked;$('#checkLock').onclick=async()=>{await quiet(command('performance.lock',{enabled:true}));$('#dialog').close();toast('Locked for the show. Hold the padlock for a second to unlock.')};run();
}
// Show versions (show.versions / show.restore) and modules (modules.set) in Settings.
async function drawVersions(){
 const el=$('#versionList');if(!el)return;try{const {versions}=await command('show.versions');const label={edits:'Edits','performance-lock':'Locked for a show','before-import':'Before an import','before-delete':'Before removing fixtures','before-restore':'Before a restore','before-sync':'Before taking a newer version from Dropbox','before-merge':'Before a Dropbox merge','before-cloud-open':'Before opening from the cloud','before-cloud-pull':'Before pulling from the cloud','before-cloud-merge':'Before a cloud merge','before-cloud-restore':'Before restoring a cloud version','before-open':'Before opening a show'};
  el.innerHTML=versions.length?versions.slice(0,30).map(v=>`<div class="pool-row"><span class="pill-icon" data-icon="restore"></span><strong>${esc(new Date(v.at).toLocaleString([],{dateStyle:'medium',timeStyle:'short'}))}</strong><small>${esc(label[v.reason]??v.reason)} · ${Math.round(v.bytes/1024)} KB</small><button class="chip-button" data-restore="${esc(v.id)}">Restore</button></div>`).join(''):'<p class="hint">No versions yet: they appear after the first edits.</p>';fillIcons(el);
  $$('[data-restore]').forEach(b=>b.onclick=()=>confirmDialog('Restore this version?','The current show is saved as a version first, so this can be undone. Network settings stay. Output must be off and the show unlocked.','Restore',async()=>{await command('show.restore',{id:b.dataset.restore});toast('Show restored.')}))}catch{el.innerHTML=''}
}
// Audio input names (sound.inputs.set): what the mixer sends on each sound card channel, shown in every trigger picker.
// Editable with the module off. Rows run to the device's channel count, or past the last named input.
let inputRows=0;
function inputNames(list,sound){
 const names=new Map(list.map(a=>[a.channel,a.name])),dev=sound?.devices?.find(d=>d.name===sound.device),n=Math.max(inputRows,Math.min(dev?.inputs??0,64),...names.keys(),8);inputRows=n;
 return `<details class="input-names" ${list.length?'':'open'}><summary>${icon('wave')}Input names · ${list.length} named</summary><small>Name each sound card channel after what the mixer sends on it (e.g. Dante 3 = KIK IN). Saved in the show.</small><div class="input-grid">${Array.from({length:n},(_,i)=>`<label class="mini"><span>${i+1}</span><input data-input="${i+1}" maxlength="40" value="${esc(names.get(i+1)??'')}" placeholder="Input ${i+1}"></label>`).join('')}</div><button class="chip-button" id="moreInputs">Add 8 channels</button></details>`;
}
// Base buttons 7–12 of the joystick (top row 8/10/12 for positions, bottom row 7/9/11 for beam looks): each can send the
// selected heads home, recall a saved position or apply a saved beam look (modules.set joystick.buttons).
function joyButtonRows(buttons){
 const opt=(v,l,cur)=>`<option value="${esc(v)}" ${v===cur?'selected':''}>${esc(l)}</option>`;
 const row=n=>{const cur=buttons[n]??'none',known=cur==='none'||cur==='home'||show.points.some(p=>'position:'+p.id===cur)||(show.beamPresets??[]).some(b=>'beam:'+b.id===cur);
  return `<label class="mini"><span>Button ${n}</span><select data-joy-button="${n}">${opt('none','Nothing',cur)}${opt('home','Home (each head’s saved home)',cur)}${known?'':opt(cur,cur+' · not in this show',cur)}<optgroup label="Positions">${show.points.map(p=>opt('position:'+p.id,p.name,cur)).join('')}</optgroup><optgroup label="Beam looks">${(show.beamPresets??[]).map(b=>opt('beam:'+b.id,b.name,cur)).join('')}</optgroup></select></label>`};
 return `<div class="joy-buttons"><small>Base buttons · top row (positions)</small>${[8,10,12].map(row).join('')}<small>Base buttons · bottom row (beam looks)</small>${[7,9,11].map(row).join('')}</div>`;
}
async function drawModules(){
 const el=$('#modulesBody');if(!el)return;let m;try{m=await command('modules.status')}catch{return}
 const sound=m.sound.enabled?await command('sound.status').catch(()=>null):null,midi=m.midi.enabled?await command('midi.status').catch(()=>null):null,helper=m.helper.error?`<p class="warning">${icon('warning')}${esc(m.helper.error)}</p>`:'';
 el.innerHTML=`<div class="module-row"><label class="switch"><input type="checkbox" data-module="sound" ${m.sound.enabled?'checked':''}><span></span></label><div><strong>${icon('wave')}Sound triggers</strong><small>Flash a master from a drum on an audio input (Dante Virtual Soundcard or any interface). Give a master its channel in the master's ⚙.</small>
   ${sound?`<div class="device-row"><label class="mini"><span>Input device</span><select id="soundDevice"><option value="">Choose…</option>${sound.devices.map(d=>`<option value="${esc(d.name)}" ${d.name===sound.device?'selected':''}>${esc(d.name)}${d.device?` (now ${esc(d.device)})`:''} · ${d.inputs} in</option>`).join('')}${sound.device&&!sound.devices.some(d=>d.name===sound.device)?`<option selected value="${esc(sound.device)}">${esc(sound.device)} · not connected</option>`:''}</select></label><button class="round-button small" id="soundRefresh" title="Look for audio devices again" aria-label="Refresh devices" data-icon="restore"></button></div><small>Any input works: Dante, an interface, a virtual device (BlackHole, Loopback) or the laptop mic. For the whole band, use the mixer's main mix with the Full band.</small><small>${sound.open?.ok?`Listening on ${esc(sound.open.device)} · ${sound.triggers.length} trigger${sound.triggers.length===1?'':'s'}`:sound.device?'Not listening yet':''}</small>`:''}</div></div>
  ${inputNames(m.sound.inputs,sound)}
  <div class="module-row"><label class="switch"><input type="checkbox" data-module="midi" ${m.midi.enabled?'checked':''}><span></span></label><div><strong>${icon('midi')}MIDI</strong><small>A virtual “StageLight” MIDI port for ProPresenter, and the APC40 mkII.</small>
   ${midi?`<label class="check-row"><input type="checkbox" id="midiVirtual" ${midi.virtualPort?'checked':''}> Virtual port “StageLight”</label><small>APC40 mkII: ${midi.controller?'connected':'not connected'}</small>${['deskNumbers','deskColors'].map(k=>`<label class="mini"><span>${k==='deskNumbers'?'Masters show track numbers 1–8 instead of keys':'Masters show their pad colours'}</span><select data-desk-set="${k}">${[['auto','Auto: while the APC40 is connected'],['on','On'],['off','Off']].map(([v,l])=>`<option value="${v}" ${midi.profile[k]===v?'selected':''}>${l}</option>`).join('')}</select></label>`).join('')}<button class="chip-button" id="editApc"><span data-icon="sliders"></span>Edit APC40 profile…</button>`:''}</div></div>
  <div class="module-row"><label class="switch"><input type="checkbox" data-module="joystick" ${m.joystick.enabled?'checked':''}><span></span></label><div><strong>${icon('joystick')}USB joystick</strong><small>A USB joystick or gamepad steers pan and tilt of the selected moving heads, whichever window is in front. Push forward to tilt up.</small>
   ${m.joystick.enabled?`<small>${m.joystick.connected?.length?`Connected: ${m.joystick.connected.map(d=>esc(d.name)).join(', ')}`:'No joystick found: plug one in.'}</small><label class="mini"><span>Speed</span><select id="joySpeed">${[['fine','Fine'],['normal','Normal'],['fast','Fast']].map(([v,l])=>`<option value="${v}" ${m.joystick.speed===v?'selected':''}>${l}</option>`).join('')}</select></label><label class="check-row"><input type="checkbox" id="joyInvert" ${m.joystick.invertY?'checked':''}> Invert tilt (pull back to tilt up)</label><label class="mini"><span>Quick-select group (thumb button 2)</span><select id="joyGroup">${(()=>{const cur=m.joystick.quickGroup??'audience',known=cur==='all'||show.groups.some(g=>g.id===cur);return `${known?'':`<option value="${esc(cur)}" selected>${esc(cur)} · not in this show</option>`}<option value="all" ${cur==='all'?'selected':''}>Whole rig</option>${show.groups.map(g=>`<option value="${esc(g.id)}" ${g.id===cur?'selected':''}>${esc(g.name??g.id)}</option>`).join('')}`})()}</select></label><small>Stick: pan/tilt · Hat: zoom (up/down), focus (left/right) · Dial: intensity · 3/4: next/previous head · 6/1/5: Fine/Normal/Fast · 2: quick-select group</small>${joyButtonRows(m.joystick.buttons??{})}`:''}</div></div>
  <div class="module-row"><label class="switch"><input type="checkbox" data-module="streamdeck" ${m.streamdeck.enabled?'checked':''}><span></span></label><div><strong>${icon('masters')}Stream Deck</strong><small>An Elgato Stream Deck shows the quick cues on its keys by itself: key 1 is the quick cue on pad 1, left to right, top to bottom. Dim when off, full when on; press to fire.</small>
   ${m.streamdeck.enabled?`<small>${m.streamdeck.connected?`Connected: ${esc(m.streamdeck.connected.model)} · ${m.streamdeck.keys?.length??0} quick cue${m.streamdeck.keys?.length===1?'':'s'} on its keys${m.streamdeck.offDeck?.length?` · ${m.streamdeck.offDeck.length} on pads past its last key`:''}`:m.streamdeck.unsupported?`${esc(m.streamdeck.unsupported.name)} is not a supported model (Original, v2, MK.2 or XL).`:'No Stream Deck found: plug one in. Quit the Elgato Stream Deck app if it holds the deck.'}</small><label class="mini"><span>Brightness</span><input type="range" id="deckBright" min="10" max="100" step="5" value="${m.streamdeck.brightness??70}"></label>`:''}</div></div>${helper}`;
 fillIcons(el);
 $$('[data-module]').forEach(c=>c.onchange=async()=>{await quiet(command('modules.set',{[c.dataset.module]:{enabled:c.checked}}));setTimeout(drawModules,400)});
 if($('#soundRefresh'))$('#soundRefresh').onclick=()=>drawModules();
 $$('[data-input]').forEach(x=>x.onchange=()=>quiet(command('sound.inputs.set',{inputs:[{channel:+x.dataset.input,name:x.value}]})));
 if($('#moreInputs'))$('#moreInputs').onclick=()=>{inputRows=Math.min(128,inputRows+8);drawModules().then(()=>{const d=$('.input-names');if(d)d.open=true})};
 if($('#soundDevice'))$('#soundDevice').onchange=async e=>{await quiet(command('modules.set',{sound:{enabled:true,device:e.target.value}}));setTimeout(drawModules,400)};
 if($('#joySpeed'))$('#joySpeed').onchange=e=>quiet(command('modules.set',{joystick:{enabled:true,speed:e.target.value}}));
 $$('[data-joy-button]').forEach(x=>x.onchange=async()=>{const st=await command('modules.status');await quiet(command('modules.set',{joystick:{enabled:true,buttons:{...(st.joystick.buttons??{}),[x.dataset.joyButton]:x.value}}}))});
 if($('#joyGroup'))$('#joyGroup').onchange=e=>quiet(command('modules.set',{joystick:{enabled:true,quickGroup:e.target.value}}));
 if($('#deckBright'))$('#deckBright').onchange=e=>quiet(command('modules.set',{streamdeck:{enabled:true,brightness:+e.target.value}}));
 if($('#joyInvert'))$('#joyInvert').onchange=e=>quiet(command('modules.set',{joystick:{enabled:true,invertY:e.target.checked}}));
 if($('#midiVirtual'))$('#midiVirtual').onchange=e=>quiet(command('modules.set',{midi:{enabled:true,virtualPort:e.target.checked}}));
 $$('[data-desk-set]').forEach(x=>x.onchange=()=>quiet(command('controller.save',{id:'apc40mk2',[x.dataset.deskSet]:x.value})));
 if($('#editApc'))$('#editApc').onclick=()=>import('./controller-editor.js').then(({openControllerEditor})=>openControllerEditor({dialog,command,quiet,toast,esc,icon,fillIcons,getShow:()=>show,getRuntime:()=>runtime,back:settingsDialog}));
}

// Dropbox sync (cloud.*, docs/CLOUD-SYNC.md): the pill by the show name, the "newer version" bar over the stage,
// the Settings section and the merge picker. The engine decides everything; the desk only shows runtime.cloud.
const CLOUD_TEXT={'not-set-up':['Dropbox','Set up Dropbox sync in Settings',''],'signed-out':['Sign in','Sign in to Dropbox to sync this show','attention'],'no-file':['Not synced','Save the show to a file (⌘S) to sync it with Dropbox',''],'not-uploaded':['Not in Dropbox','This show is not in Dropbox yet · click to upload','attention'],synced:['Synced','In step with Dropbox','ok'],'local-changes':['Not uploaded','Changed here since the last sync · click to upload','attention'],'cloud-changes':['Newer in Dropbox','A newer version is in Dropbox · click to bring it in','newer'],'both-changed':['Changed on both','Changed here and on another computer · click to merge','newer'],conflicts:['Choose changes','The merge needs you to choose · click to choose','newer']};
let cloudKey='',cloudSettingsKey='',cloudHintDismissed='';
const cloudFrom=n=>n?.computer?`from ${n.computer}`:'from another computer';
function paintCloud(r){
 const c=r?.cloud,btn=$('#cloudButton'),hint=$('#cloudHint');if(!btn)return;
 const key=c?[c.state,c.busy,c.error,c.signedIn,c.account,c.conflicts,c.newer?.modified,c.lastSync,c.file].join('|'):'';if(key===cloudKey)return;cloudKey=key;
 // Settings redraws only when what it shows changes, never on busy (its own status read sets busy: that would loop).
 const settingsKey=c?[c.state,c.signedIn,c.account,c.error,c.lastSync,c.file,c.autoPush].join('|'):'';if($('#cloudBody')&&settingsKey!==cloudSettingsKey){cloudSettingsKey=settingsKey;drawCloud()}else cloudSettingsKey=settingsKey;
 btn.hidden=!c;if(!c){hint.hidden=true;return}
 const [label,title,cls]=CLOUD_TEXT[c.state]??['Dropbox','',''];btn.className='cloud-pill '+(c.error&&c.state!=='synced'?'attention':cls)+(c.busy?' busy':'');
 setText(btn.querySelector('.cloud-label'),c.busy?'Syncing…':c.state==='conflicts'?`${c.conflicts} to choose`:label);
 btn.title=`Dropbox${c.account?' · '+c.account:''} · ${c.state==='cloud-changes'||c.state==='both-changed'?`A newer version ${cloudFrom(c.newer)} is in Dropbox`:title}${c.lastSync?` · last sync ${when(c.lastSync)}`:''}${c.error?` · ${c.error}`:''}`;
 const bar=['cloud-changes','both-changed','conflicts'].includes(c.state)&&!!c.newer&&cloudHintDismissed!==(c.newer.modified??'')+c.state;
 if(bar){setText(hint.querySelector('strong'),c.state==='cloud-changes'?`A newer version of “${c.file}” ${cloudFrom(c.newer)}`:c.state==='both-changed'?`“${c.file}” changed here and ${cloudFrom(c.newer)}`:`Choose what to keep in “${c.file}”`);
  setText(hint.querySelector('small'),`${c.newer.savedAt||c.newer.modified?`Saved ${when(c.newer.savedAt??c.newer.modified)}. `:''}${c.state==='cloud-changes'?'Sync to bring it in. Your show stays as it is until you do.':c.state==='both-changed'?'Sync merges both: you only choose where the same thing was changed in both places.':`${c.conflicts} item${c.conflicts===1?' was':'s were'} changed in both places.`}${r.output?.armed?' Turn output off first.':''}`);
  setText($('#cloudHintGo'),c.state==='conflicts'?'Choose…':c.state==='both-changed'?'Merge':'Sync')}
 hint.hidden=!bar;
}
async function cloudSync(){
 const c=runtime?.cloud;if(!c)return settingsDialog();if(c.state==='not-set-up'||c.state==='signed-out')return cloudSettings();if(c.state==='no-file')return saveAsDialog();
 if(c.state==='conflicts'){const st=await command('cloud.status').catch(()=>null);if(st?.pending)return mergeDialog(st.pending);return}
 if(runtime.output.armed&&['cloud-changes','both-changed'].includes(c.state))return toast('Output is armed: bring in the Dropbox changes after the show (turn output off first). Your show stays as it is.');
 let r;try{r=await command('cloud.sync')}catch{return}
 if(r.did==='conflicts')return mergeDialog({conflicts:r.conflicts,changes:r.changes,from:runtime.cloud?.newer?.computer});
 if(r.did!=='nothing'&&r.did!=='uploaded')drawAll();
 toast({nothing:'Already in step with Dropbox.',uploaded:`Uploaded “${c.file}” to Dropbox.`,downloaded:`Brought in the newer “${c.file}”. Output remains as it was.`,merged:`Merged: ${r.changes?.theirs?.length??0} change${r.changes?.theirs?.length===1?'':'s'} from the other computer, ${r.changes?.mine?.length??0} from this Mac. Uploaded.`}[r.did]??'Synced.');
}
function changeList(changes){const t=changes?.theirs??[],m=changes?.mine??[];if(!t.length&&!m.length)return '';const li=a=>a.slice(0,60).map(x=>`<li>${esc(x)}</li>`).join('')+(a.length>60?`<li>…and ${a.length-60} more</li>`:'');
 return `<details class="cloud-changes"><summary>Also merged without asking: ${t.length} from the other computer, ${m.length} from this Mac</summary>${t.length?`<strong>From the other computer</strong><ul>${li(t)}</ul>`:''}${m.length?`<strong>From this Mac</strong><ul>${li(m)}</ul>`:''}</details>`}
function mergeDialog(p,{resolve=pick=>command('cloud.resolve',{choices:pick}).then(()=>toast(`Merged and uploaded “${runtime.cloud?.file??''}”.`)),go='Merge and upload',note='The result is uploaded to Dropbox.'}={}){
 const pick=Object.fromEntries(p.conflicts.map(c=>[c.key,'mine']));
 const draw=()=>{$('#mergeList').innerHTML=p.conflicts.map((c,i)=>`<div class="cloud-conflict"><strong>${esc(c.label)}</strong><div class="segmented"><button data-merge="${i}" data-side="mine" class="${pick[c.key]==='mine'?'active':''}">This Mac: ${esc(c.mine)}</button><button data-merge="${i}" data-side="theirs" class="${pick[c.key]==='theirs'?'active':''}">${esc(p.from??'Other computer')}: ${esc(c.theirs)}</button></div></div>`).join('');
  $$('[data-merge]').forEach(b=>b.onclick=()=>{pick[p.conflicts[+b.dataset.merge].key]=b.dataset.side;draw()})};
 dialog('Choose what to keep',`<p>${p.conflicts.length===1?'This item was':'These '+p.conflicts.length+' items were'} changed both on this Mac and ${p.from?'on '+esc(p.from):'on another computer'}. Pick the version to keep for each. Everything else is merged already.</p><div class="dialog-actions"><button class="chip-button" id="mergeMine">All this Mac</button><button class="chip-button" id="mergeTheirs">All ${esc(p.from??'other computer')}</button></div><div class="cloud-conflicts" id="mergeList"></div>${changeList(p.changes)}<p class="hint">The show before the merge is kept in Settings → Show versions. ${esc(note)}</p><div class="dialog-actions"><button class="ghost-button" id="mergeLater">Later</button><button class="primary" id="mergeGo"><span data-icon="cloud"></span>${esc(go)}</button></div>`);
 draw();$('#mergeMine').onclick=()=>{for(const k in pick)pick[k]='mine';draw()};$('#mergeTheirs').onclick=()=>{for(const k in pick)pick[k]='theirs';draw()};$('#mergeLater').onclick=()=>$('#dialog').close();
 $('#mergeGo').onclick=async()=>{try{await resolve(pick);$('#dialog').close();drawAll()}catch{}};
}
async function openFromDropbox(){
 let st;try{st=await command('cloud.status',{list:true})}catch{return}
 dialog('Open a show from Dropbox',`<div class="pool-list file-list">${(st.files??[]).map(f=>`<button class="pool-row file-row" data-cloud-open="${esc(f.name)}"><span class="pill-icon" data-icon="cloud"></span><span class="file-main"><strong>${esc(f.name)}${f.name===st.file?' <em>open now</em>':''}</strong><small>${Math.round(f.bytes/1024)} KB</small></span><small>${esc(when(f.modified))}</small></button>`).join('')||'<p class="hint">No shows in Dropbox yet. Save a show here with Dropbox signed in and it is uploaded.</p>'}</div><p class="hint">Opening saves it into this Mac's shows folder and keeps it synced. This Mac's network settings stay. Output must be off.</p>`);
 $$('[data-cloud-open]').forEach(b=>b.onclick=()=>{const name=b.dataset.cloudOpen,go=discard=>command('cloud.open',{name,...(discard?{discard}:{})}).then(()=>{cancelAlignment();selected=[];group=null;standby=null;editingEntry=null;libCue=null;closeMasterPop();drawAll();$('#dialog').close();toast(`Opened “${name}” from Dropbox. Output remains disarmed.`)});
  if(runtime.showFile?.dirty)return confirmDialog(`Open “${name}”?`,'The current show has unsaved changes. Opening replaces it; a copy stays in Settings → Show versions.','Open anyway',()=>go(true));quiet(go(false))});
}
function cloudSettings(){settingsDialog();setTimeout(()=>$('#cloudSection')?.scrollIntoView({block:'start'}),50)}
async function drawCloud(){
 const el=$('#cloudBody');if(!el)return;let st;try{st=await command('cloud.status')}catch{return}
 const [label]=CLOUD_TEXT[st.state]??[''],keyForm=`<div class="cloud-row"><input id="cloudKey" placeholder="Dropbox app key" autocomplete="off" spellcheck="false" maxlength="200"><button class="chip-button" id="cloudKeySave">Save key</button></div>`;
 el.innerHTML=st.state==='not-set-up'?`<p class="hint">Keep show files in step between this Mac and the others (home and venue) through your Dropbox. Each Mac signs in once in the browser; no password is stored here. It needs a Dropbox app key, made once in a couple of minutes: <a href="/help/cloud-sync.html" target="_blank">how to get one</a>.</p>${keyForm}`
  :!st.signedIn?`<p class="hint">App key ${esc(st.appKey??'')} saved. Sign in once on this Mac: the browser opens Dropbox, you allow StageLight, and it comes back here by itself.</p><div class="cloud-row"><button class="primary" id="cloudLogin"><span data-icon="cloud"></span>Sign in with Dropbox</button></div>
   <details class="cloud-changes"><summary>The browser did not come back?</summary><p class="hint">Open the sign-in link that shows a code, allow StageLight, then paste the code here.</p><div class="cloud-row"><button class="chip-button" id="cloudPasteLink">Open the code link</button><input id="cloudCode" placeholder="Paste the code" autocomplete="off" spellcheck="false"><button class="chip-button" id="cloudCodeGo">Finish</button></div><p class="hint">Sign-in address for the Dropbox app's redirect URIs: <code>${esc(st.redirect??'')}</code></p></details>
   <details class="cloud-changes"><summary>Change the app key</summary>${keyForm}</details>`
  :`<p><strong>Signed in as ${esc(st.account??'Dropbox')}</strong>${st.email?` · ${esc(st.email)}`:''} <span class="hint">on ${esc(st.computer)}</span> <button class="chip-button" id="cloudLogout">Sign out</button></p>
   <p class="hint">${st.file?`Open show “${esc(st.file)}”: <strong>${esc(label)}</strong>${st.lastSync?` · last sync ${esc(when(st.lastSync))}`:''}${st.remote?.computer?` · Dropbox copy saved on ${esc(st.remote.computer)}`:''}`:'Save the show to a file (⌘S) to sync it: files are synced by name.'}</p>
   ${st.error?`<p class="warning">${icon('warning')}${esc(st.error)}</p>`:''}
   <div class="cloud-row"><button class="primary" id="cloudSyncNow" ${st.file?'':'disabled'}><span data-icon="cloud"></span>Sync now</button><button class="chip-button" id="cloudOpen">Open a show from Dropbox…</button></div>
   <label class="check-row"><label class="switch small"><input type="checkbox" id="cloudAuto" ${st.autoPush?'checked':''}><span></span></label> Upload after every save</label><p class="hint">Uploads only when nothing newer is in Dropbox. Newer versions from other computers are never brought in by themselves: the bar over the stage asks, and output must be off. This Mac's network settings never sync.</p>`;
 fillIcons(el);
 const saveKey=()=>{const v=$('#cloudKey').value.trim();if(!v)return toast('Paste the app key first.');quiet(command('cloud.configure',{appKey:v}).then(drawCloud))};
 $$('#cloudKeySave').forEach(b=>b.onclick=saveKey);
 if($('#cloudLogin'))$('#cloudLogin').onclick=async()=>{try{const r=await command('cloud.login',{});if(!r.opened)window.open(r.url,'_blank');toast('Finish signing in in the browser, then come back here.')}catch{}};
 if($('#cloudPasteLink'))$('#cloudPasteLink').onclick=async()=>{try{const r=await command('cloud.login',{open:false});window.open(r.pasteUrl,'_blank')}catch{}};
 if($('#cloudCodeGo'))$('#cloudCodeGo').onclick=()=>{const code=$('#cloudCode').value.trim();if(code)quiet(command('cloud.login',{code}).then(()=>{toast('Signed in to Dropbox.');drawCloud()}))};
 if($('#cloudLogout'))$('#cloudLogout').onclick=()=>confirmDialog('Sign out of Dropbox?','Show files stay in Dropbox and in this Mac\'s shows folder. Sign in again to keep syncing.','Sign out',()=>command('cloud.logout').then(cloudSettings));
 if($('#cloudSyncNow'))$('#cloudSyncNow').onclick=()=>{$('#dialog').close();cloudSync()};
 if($('#cloudOpen'))$('#cloudOpen').onclick=openFromDropbox;
 if($('#cloudAuto'))$('#cloudAuto').onchange=e=>quiet(command('cloud.configure',{autoPush:e.target.checked}));
}
// Firebase cloud sync (firebase.*, docs/FIREBASE-SYNC.md): push the open show as the next version, pull (take in) the
// latest on another computer, restore any of the 30 kept versions. The engine decides; the desk shows runtime.firebase.
const FB_TEXT={'not-set-up':['Cloud','Set up Firebase cloud in Settings',''],'signed-out':['Cloud: sign in','Sign in to Firebase to push and pull this show','attention'],'no-file':['Cloud','Save the show to a file (⌘S) to push it',''],'not-pushed':['Not in cloud','This show is not in the cloud yet · click to push','attention'],synced:['Cloud','In step with the cloud','ok'],'local-changes':['Not pushed','Changed here since the last push or pull','attention'],'cloud-changes':['Newer in cloud','Another computer pushed a newer version · click to pull','newer'],'both-changed':['Changed on both','Changed here and pushed from another computer · pull merges both','newer'],conflicts:['Choose changes','A pull is waiting for you to choose','newer']};
let fbKey='',fbSettingsKey='';
function paintFirebase(r){
 const c=r?.firebase,btn=$('#firebaseButton');if(!btn)return;
 const key=c?[c.state,c.busy,c.error,c.signedIn,c.version,c.cloudVersion,c.conflicts,c.lastSync,c.file,c.progress?.done].join('|'):'';if(key===fbKey)return;fbKey=key;
 const settingsKey=c?[c.state,c.signedIn,c.account,c.error,c.version,c.cloudVersion,c.file].join('|'):'';if($('#firebaseBody')&&settingsKey!==fbSettingsKey&&!c?.busy){fbSettingsKey=settingsKey;drawFirebase()}else if(!c?.busy)fbSettingsKey=settingsKey;
 btn.hidden=!c;if(!c)return;const [label,title,cls]=FB_TEXT[c.state]??['Cloud','',''];
 btn.className='cloud-pill '+(c.error&&c.state!=='synced'?'attention':cls)+(c.busy?' busy':'');
 setText(btn.querySelector('.cloud-label'),c.busy?(c.progress?`${c.progress.phase==='upload'?'Uploading':'Downloading'} ${c.progress.done+1}/${c.progress.total}`:'Cloud…'):c.state==='conflicts'?`${c.conflicts} to choose`:label+(c.state==='synced'&&c.version?` v${c.version}`:''));
 btn.title=`Firebase cloud${c.account?' · '+c.account:''} · ${c.newer?`v${c.newer.version} from ${c.newer.from} (${when(c.newer.createdAt)}) is newer`:title}${c.lastSync?` · last sync ${when(c.lastSync)}`:''}${c.error?` · ${c.error}`:''}`;
}
function openPluginsPage({back}={}){import('./plugins-panel.js').then(({openPlugins})=>openPlugins({dialog,command,quiet,toast,esc,icon,fillIcons,getShow:()=>show,getRuntime:()=>runtime,back}))}
function firebaseSettings(){settingsDialog();setTimeout(()=>$('#firebaseSection')?.scrollIntoView({block:'start'}),50)}
// After a pull: the desk forgets what pointed into the old show, then says plainly what this Mac now has. The pop-up comes
// up on the next turn, after any dialog that started the pull (Restore's confirm, the armed/unsaved way out) has closed.
function fbAfterPull(r){
 if(!r)return;if(r.did==='conflicts')return mergeDialog({conflicts:r.conflicts,changes:r.changes,from:runtime.firebase?.newer?.from},{resolve:pick=>command('firebase.pull',{choices:pick}).then(x=>{fbAfterPull(x)}),go:'Merge',note:'Push afterwards to send the merged show.'});
 if(r.did!=='nothing'){cancelAlignment();selected=[];group=null;standby=null;editingEntry=null;libCue=null;closeMasterPop();drawAll()}
 const failed=r.media?.failed?.length?` ${r.media.failed.length} media file${r.media.failed.length===1?'':'s'} could not be downloaded.`:'';
 const name=r.name??runtime.showFile?.name??'the show',text=({nothing:r.hint??`Nothing newer in the cloud: this Mac already has v${r.version}.`,opened:`Opened “${name}” v${r.version} from the cloud.`,pulled:`Took in v${r.version}. This Mac now has v${r.version} of “${name}”.`,merged:`Merged v${r.version}: ${r.changes?.theirs?.length??0} change${r.changes?.theirs?.length===1?'':'s'} from the other computer, ${r.changes?.mine?.length??0} kept from this Mac. Push to send the result.`,restored:`Restored v${r.version}. Push to make it the cloud's newest version.`}[r.did]??'Done.')+failed+(r.did!=='nothing'&&runtime.output.armed?' Output is armed: the new look is live.':'');
 toast(text);setTimeout(()=>fbDone(r.did==='nothing'?'Already in step':r.did==='merged'?'Merged':'Synced',text,{ok:!failed,push:['merged','restored'].includes(r.did)}),0);
}
// The result pop-up: a tick and what changed, so a sync never happens silently.
function fbDone(title,text,{ok=true,push=false}={}){
 dialog(title,`${fbNote(ok?'ok':'warn',esc(text))}${fbStateLine()}<div class="dialog-actions">${push?'<button class="chip-button" id="fbDonePush"><span data-icon="cloud"></span>Push now</button>':''}<button class="primary" id="fbDoneClose">Done</button></div>`);
 $('#fbDoneClose').onclick=()=>$('#dialog').close();if($('#fbDonePush'))$('#fbDonePush').onclick=()=>fbPush();
}
const fbNote=(tone,html)=>`<p class="fb-note ${tone}">${icon(tone==='ok'?'check':'warning')}<span>${html}</span></p>`;
const fbCounts=c=>[c?.cues!=null?`${c.cues} cue${c.cues===1?'':'s'}`:'',c?.pages!=null?`${c.pages} page${c.pages===1?'':'s'}`:'',c?.fixtures!=null?`${c.fixtures} fixtures`:'',c?.groups!=null?`${c.groups} groups`:''].filter(Boolean).join(' · ');
function fbStateLine(){const c=runtime?.firebase;if(!c)return '';return `<p class="hint">${esc(c.file?`“${c.file}”`:'')}${c.version?` · this Mac has v${c.version}`:''}${c.cloudVersion?` · cloud v${c.cloudVersion}`:''}</p>`}
// The pill (as LiveStage's More → Cloud sync): this Mac and the cloud side by side, then Sync from cloud… shows the
// version before anything is taken in. Nothing is sent or taken in until a button here is pressed.
async function firebaseSync(){
 const c=runtime?.firebase;if(!c||['not-set-up','signed-out'].includes(c.state))return firebaseSettings();
 dialog('Firebase cloud','<p class="hint">Reading the cloud…</p>');
 let st;try{st=await command('firebase.status')}catch{return}
 if(!$('#dialog').open||$('#dialogTitle').textContent!=='Firebase cloud')return;
 const lt=st.latest,[label,title,cls]=FB_TEXT[st.state]??['','',''],changed=['local-changes','both-changed'].includes(st.state);
 const here=st.file?`<strong>“${esc(st.file)}”</strong><small>${st.link?`Has v${st.link.version}${st.link.syncedAt?` · synced ${esc(when(st.link.syncedAt))}`:''}`:'Not in the cloud yet'}</small>${changed?'<small class="fb-changed">Changed here since</small>':''}`:'<strong>No show file</strong><small>Save the show (⌘S) to push it</small>';
 const cloud=lt?`<strong>v${lt.version}</strong><small>From ${esc(lt.from)} · ${esc(when(lt.createdAt))}</small>`:st.link?'<strong>Not found</strong><small>Push to put it there</small>':'<strong>Not linked</strong><small>Sync from cloud to pick a show</small>';
 dialog('Firebase cloud',`<p class="hint">${esc(st.account??'')} · ${esc(st.projectId??'')}${st.emulator?' (emulator)':''} · on ${esc(st.computer??'')}. Nothing is sent or taken in until you press a button.</p>
  <div class="fb-cards"><div class="fb-card"><span class="fb-side">This Mac</span>${here}</div><div class="fb-card"><span class="fb-side">Cloud</span>${cloud}</div></div>
  <p class="fb-state ${cls}"><strong>${esc(label)}</strong> · ${esc(title.replace(/ · click.*$/,''))}</p>${st.error?fbNote('warn',esc(st.error)):''}
  <div class="dialog-actions"><button class="ghost-button" id="fbSyncSettings">Settings…</button><button class="chip-button" id="fbSyncVersions" ${st.link?'':'disabled'}>Versions…</button><button class="chip-button" id="fbSyncPush" ${st.file?'':'disabled'}><span data-icon="cloud"></span>Push this version</button><button class="primary" id="fbSyncPull">Sync from cloud…</button></div>`);
 $('#fbSyncSettings').onclick=firebaseSettings;$('#fbSyncVersions').onclick=firebaseVersions;$('#fbSyncPush').onclick=()=>fbPush();
 $('#fbSyncPull').onclick=()=>st.link?fbReview():firebaseShows();
}
// The version a pull would take in, with what it does here, and Take vN. The pull carries expect: if the cloud moved on
// in the meantime, nothing is changed and the operator sees the newer one.
async function fbReview(showId){
 dialog('Sync from cloud','<p class="hint">Reading the version in the cloud…</p>');
 let st;try{st=await command('firebase.status',{incoming:true,...(showId?{showId}:{})})}catch{return}
 if(!$('#dialog').open||$('#dialogTitle').textContent!=='Sync from cloud')return;
 const x=st.incoming;
 if(!x){dialog('Sync from cloud',`${fbNote('warn',esc(st.incomingError??'There is nothing in the cloud to take in.'))}<div class="dialog-actions"><button class="primary" id="fbBack">Back</button></div>`);return $('#fbBack').onclick=firebaseSync}
 const h=x.here,from=esc(x.from);
 const what={open:`Opens it on this Mac as “${esc(x.showName)}”: it is saved into the shows folder and linked, so later syncs follow it${h.file?`. “${esc(h.file)}” is closed${h.unsaved?' (it has unsaved changes: you will be asked)':''}`:''}.`,
  replace:`Replaces “${esc(h.file)}” on this Mac${h.version?`, now v${h.version},`:''} with v${x.version}.`,
  merge:`“${esc(h.file)}” changed on this Mac too, so the two are merged item by item: ${x.merge?.theirs??0} change${x.merge?.theirs===1?'':'s'} from ${from}, ${x.merge?.mine??0} kept from this Mac${x.merge?.conflicts?`, <strong>${x.merge.conflicts} to choose</strong>`:''}. Push afterwards to send the result.`,
  nothing:`This Mac already has v${x.version}. There is nothing newer to take in.${h.changedHere?' The changes made here are not in the cloud yet: push to send them.':''}`}[x.action]??'';
 dialog(x.action==='nothing'?'Already in step':`Take in “${x.showName}” v${x.version}`,`<div class="fb-card wide"><span class="fb-side">In the cloud</span><strong>v${x.version} · ${esc(x.showName)}</strong><small>Pushed from ${from} · ${esc(when(x.createdAt))}</small><small>${esc(fbCounts(x.counts))}${x.media?` · ${x.media} media file${x.media===1?'':'s'}${x.megabytes?`, ${x.megabytes} MB`:''}`:''}</small></div>
  <div class="fb-card wide"><span class="fb-side">This Mac</span><strong>${h.file?`“${esc(h.file)}”`:'No show file open'}</strong><small>${h.linked?(h.version?`Has v${h.version}${h.syncedAt?`, synced ${esc(when(h.syncedAt))}`:''}`:'Linked'):'Has never taken in this show'}${h.changedHere?' · changed here since':''}</small></div>
  <p>${what}</p>${x.armed&&x.action!=='nothing'?fbNote('warn','Output is armed: the new look would go live. You will be asked first.'):''}${x.locked&&x.action!=='nothing'?fbNote('warn','The performance lock is on: you will be asked to unlock it.'):''}
  ${x.action==='nothing'?'':'<p class="hint">This Mac\'s network settings stay. A copy of the current show is kept in Settings → Show versions.</p>'}
  <div class="dialog-actions"><button class="ghost-button" id="fbBack">Back</button>${x.action==='nothing'?`${h.changedHere?'<button class="chip-button" id="fbReviewPush"><span data-icon="cloud"></span>Push this version</button>':''}<button class="primary" id="fbReviewClose">Done</button>`:`<button class="primary" id="fbTake"><span data-icon="cloud"></span>Take v${x.version}</button>`}</div>`);
 $('#fbBack').onclick=()=>firebaseSync();if($('#fbReviewClose'))$('#fbReviewClose').onclick=()=>$('#dialog').close();if($('#fbReviewPush'))$('#fbReviewPush').onclick=()=>fbPush();
 if($('#fbTake'))$('#fbTake').onclick=e=>{const b=e.currentTarget;b.disabled=true;setText(b,`Taking v${x.version}…`);
  command('firebase.pull',{showId:x.showId,expect:x.version}).then(fbAfterPull,err=>{if(err?.message&&/moved on/.test(err.message))return fbReview(showId);if($('#fbTake')){$('#fbTake').disabled=false;setText($('#fbTake'),`Take v${x.version}`)}})};
}
const fbPull=(args={})=>command('firebase.pull',args).then(fbAfterPull,()=>{});
const fbPush=()=>{if($('#dialog').open){const b=$('#dialogBody').querySelector('#fbSyncPush,#fbDonePush,#fbReviewPush,#fbPush');if(b){b.disabled=true;setText(b,'Pushing…')}}
 return command('firebase.push').then(r=>{if(!r)return;if(r.did==='nothing'){toast(`Already in the cloud as v${r.version}.`);return setTimeout(()=>fbDone('Already in step',`The cloud already has this show as v${r.version}. Nothing to push.`),0)}
  const text=`Pushed v${r.version}. The cloud now has v${r.version} of “${runtime.showFile?.name??'the show'}”${r.uploaded?`, ${r.uploaded} media file${r.uploaded===1?'':'s'} uploaded`:''}.${r.missing?.length?` ${r.missing.length} media file${r.missing.length===1?' is':'s are'} missing on this Mac.`:''}${r.tidyError?` Old versions were not tidied: ${r.tidyError}`:''}`;
  toast(text);setTimeout(()=>fbDone('Pushed',text,{ok:!r.missing?.length&&!r.tidyError}),0)},()=>{if($('#dialog').open)$('#dialogBody').querySelectorAll('button:disabled').forEach(b=>{if(/Pushing/.test(b.textContent)){b.disabled=false;setText(b,'Push this version')}})});};
async function firebaseVersions(){
 let st;try{st=await command('firebase.versions')}catch{return}
 const counts=c=>[c.cues!=null?`${c.cues} cues`:'',c.fixtures!=null?`${c.fixtures} fixtures`:'',c.media?`${c.media} media`:''].filter(Boolean).join(' · ');
 dialog('Versions in the cloud',`<p class="hint">The cloud keeps the newest ${st.keep}. Restoring replaces this Mac's show with that version (a copy of the current one stays in Show versions); push afterwards to make it the newest everywhere. Nothing in the cloud is rewritten.</p><div class="pool-list file-list">${st.versions.map(v=>`<div class="pool-row file-row"><span class="pill-icon" data-icon="cloud"></span><span class="file-main"><strong>v${v.version}${v.current?' <em>current</em>':''}${v.here?' <em>this Mac</em>':''}</strong><small>${esc(v.from)} · ${esc(counts(v.counts))}${v.megabytes?` · ${v.megabytes} MB media`:''}</small></span><small>${esc(when(v.createdAt))}</small><button class="chip-button" data-fb-restore="${v.version}">Restore</button></div>`).join('')||'<p class="hint">No versions yet.</p>'}</div>`);
 $$('[data-fb-restore]').forEach(b=>b.onclick=()=>{const n=+b.dataset.fbRestore;confirmDialog(`Restore v${n}?`,'This Mac\'s show is replaced by that version. Its own network settings stay; the current show is kept in Settings → Show versions.','Restore',()=>fbPull({version:n}))});
}
async function firebaseShows(){
 let st;try{st=await command('firebase.status',{shows:true})}catch{return}
 dialog('Open a show from the cloud',`<div class="pool-list file-list">${(st.shows??[]).map(s=>`<button class="pool-row file-row" data-fb-open="${esc(s.showId)}"><span class="pill-icon" data-icon="cloud"></span><span class="file-main"><strong>${esc(s.showName)} v${s.version}${s.linkedTo?` <em>${esc(s.linkedTo)} here</em>`:''}</strong><small>Pushed on ${esc(s.from)}</small></span><small>${esc(when(s.createdAt))}</small></button>`).join('')||'<p class="hint">No StageLight shows in the cloud yet. Push one from the other computer first.</p>'}</div><p class="hint">Opening saves it into this Mac's shows folder under its name and links it, so later pulls and pushes follow it. This Mac's network settings stay.</p>`);
 $$('[data-fb-open]').forEach(b=>b.onclick=()=>fbReview(b.dataset.fbOpen));
}
async function drawFirebase(){
 const el=$('#firebaseBody');if(!el)return;let st;try{st=await command('firebase.status')}catch{return}
 const [label]=FB_TEXT[st.state]??[''],keyForm=`<textarea id="fbConfig" rows="4" placeholder="Paste the web app config (const firebaseConfig = {…})" spellcheck="false"></textarea><details class="cloud-changes"><summary>Development</summary><div class="cloud-row"><input id="fbEmulator" placeholder="Firebase emulator host, e.g. 127.0.0.1" value="${esc(st.emulator?`${st.emulator.host}:${st.emulator.authPort}:${st.emulator.storagePort}`:'')}" spellcheck="false"></div></details><div class="cloud-row"><button class="chip-button" id="fbConfigSave">Save keys</button></div>`;
 el.innerHTML=st.state==='not-set-up'?`<p class="hint">Push this show to your Firebase project as a new version, and pull it on the other computer (build Mac and show PC). The cloud keeps the newest ${st.keep} versions to go back to. The same Firebase project as LiveStage works: StageLight keeps to its own folder. <a href="/help/firebase-sync.html" target="_blank">How to set it up</a>.</p>${keyForm}`
  :!st.signedIn?`<p class="hint">Project ${esc(st.projectId)}${st.emulator?' (local emulator)':''}. Sign in with the show's account. The password is not stored on this Mac.</p><div class="cloud-row"><input id="fbEmail" type="email" placeholder="Email" autocomplete="username" value="${esc(st.account??'')}"><input id="fbPassword" type="password" placeholder="Password" autocomplete="current-password"><button class="primary" id="fbLogin">Sign in</button></div><details class="cloud-changes"><summary>Change the keys</summary>${keyForm}<div class="cloud-row"><button class="ghost-button danger" id="fbForget">Forget keys on this Mac</button></div></details>`
  :`<p><strong>${esc(st.account??'Signed in')}</strong> · ${esc(st.projectId)}${st.emulator?' <em>emulator</em>':''} <span class="hint">on ${esc(st.computer)}</span> <button class="chip-button" id="fbLogout">Sign out</button></p>
   <p class="hint">${st.file?`Open show “${esc(st.file)}”: <strong>${esc(label)}</strong>${st.version?` · this Mac has v${st.version}`:''}${st.latest?` · cloud v${st.latest.version} from ${esc(st.latest.from)}, ${esc(when(st.latest.createdAt))}`:''}`:'Save the show to a file (⌘S) to push it.'}</p>
   ${st.error?`<p class="warning">${icon('warning')}${esc(st.error)}</p>`:''}
   <div class="cloud-row"><button class="primary" id="fbPush" ${st.file?'':'disabled'}><span data-icon="cloud"></span>Push this version</button><button class="chip-button" id="fbPull" ${st.link?'':'disabled'}>Pull from cloud</button><button class="chip-button" id="fbVersions" ${st.link?'':'disabled'}>Versions…</button><button class="chip-button" id="fbOpen">Open a show from the cloud…</button></div>
   <p class="hint">Pushing is safe at any time, during a show too. Pulling replaces or merges the show here, so with output armed it asks first. Nothing is pulled by itself. This Mac's network settings never travel.</p>`;
 fillIcons(el);
 const saveKeys=()=>{const cfg=$('#fbConfig')?.value.trim(),emu=$('#fbEmulator')?.value.trim()??'';const args={emulator:emu,...(cfg?{config:cfg}:{})};if(!cfg&&st.state==='not-set-up')return toast('Paste the web app config first.');quiet(command('firebase.configure',args).then(drawFirebase))};
 if($('#fbConfigSave'))$('#fbConfigSave').onclick=saveKeys;
 if($('#fbLogin'))$('#fbLogin').onclick=()=>{const email=$('#fbEmail').value.trim(),password=$('#fbPassword').value;if(!email||!password)return toast('Enter the show account\'s email and password.');quiet(command('firebase.login',{email,password}).then(()=>{toast('Signed in to Firebase.');drawFirebase()}))};
 if($('#fbForget'))$('#fbForget').onclick=()=>confirmDialog('Forget the Firebase keys?','This Mac signs out and forgets the project. Versions stay in the cloud.','Forget',()=>command('firebase.configure',{forget:true}).then(firebaseSettings));
 if($('#fbLogout'))$('#fbLogout').onclick=()=>confirmDialog('Sign out of Firebase?','Versions stay in the cloud. Sign in again to push or pull.','Sign out',()=>command('firebase.logout').then(firebaseSettings));
 if($('#fbPush'))$('#fbPush').onclick=fbPush;
 if($('#fbPull'))$('#fbPull').onclick=()=>fbReview();
 if($('#fbVersions'))$('#fbVersions').onclick=firebaseVersions;
 if($('#fbOpen'))$('#fbOpen').onclick=firebaseShows;
}
// Shown over the stage while lights are being driven but output is off, so "the rig does nothing" is never a mystery.
let outputHintDismissed=false;
function paintOutputHint(r){
 const el=$('#outputHint');if(!el)return;const o=r.output;if(o.armed&&!o.failing)outputHintDismissed=false;
 // Output stays armed through send failures and keeps reopening its socket: while that lasts the bar says packets are not
 // getting out, with the reason (desk-ux.js outputBar). It cannot be dismissed and goes away once packets flow again.
 const bar=outputBar(o,!!r.playback||(r.frames??[]).some(f=>f.intensity>.01),outputHintDismissed),key=[bar.failing,bar.title,bar.detail].join('|');
 if(el.dataset.key!==key){el.dataset.key=key;el.classList.toggle('failing',bar.failing);setText(el.querySelector('strong'),bar.title);setText(el.querySelector('small'),bar.detail);$('#outputHintArm').hidden=bar.failing;$('#outputHintClose').hidden=!bar.dismissible}
 document.body.classList.toggle('output-failing',bar.failing);setText($('#outputButton span'),bar.pill);
 if(el.hidden!==!bar.show)el.hidden=!bar.show;
}

// Playback preferences live in the show (settings.set), so agents and every desk share them.
// Desk keys (show.masters.desk via masters.save {desk}): click a key, press the new one. Esc cancels, Delete removes it.
// A key that a master or another desk key already has is refused with its owner named.
let deskLearning=null;
const DESK_ORDER=['clear','highlight','blackout','tap','stop'];
function deskKeysSection(){const d=show.masters?.desk??{};return `<section class="prop"><h3><span data-icon="key"></span>Desk keys</h3><p class="hint">Click a key, then press the new one. Esc cancels, Delete removes it. Master keys are changed on each master.</p><div class="desk-keys">${DESK_ORDER.map(k=>`<div class="desk-key"><span>${DESK_NAMES[k]}</span><button class="chip-button ${deskLearning===k?'accent':''}" data-desk-key="${k}">${deskLearning===k?'Press a key…':d[k]?`<kbd>${esc(keyLabel(d[k]))}</kbd>`:'No key'}</button></div>`).join('')}</div></section>`}
function saveDesk(desk){quiet(command('masters.save',{desk}).then(()=>{deskLearning=null;settingsDialog()}))}
function learnDeskKey(e){
 if(['Shift','Control','Alt'].includes(e.key))return;const name=deskLearning,desk={...(show.masters?.desk??{})};
 if(e.key==='Escape'){deskLearning=null;return settingsDialog()}
 if(e.key==='Delete'||e.key==='Backspace'){delete desk[name];return saveDesk(desk)}
 const why=reservedReason(e);if(why){toast(why+'.','error');return}
 const k=keyOf(e),m=slots().find(x=>x.key===k),other=Object.keys(desk).find(x=>x!==name&&desk[x]===k);
 if(m||other){toast(`${keyLabel(k)} is ${m?`master ${slotIndex(m.id)+1}'s key`:`the ${DESK_NAMES[other]} key`}. Pick another, or change that one first.`,'error');return}
 desk[name]=k;saveDesk(desk);
}
function settingsDialog(){
 const row=(key,title,hint)=>`<section class="prop"><h3><span data-icon="${key==='clearFade'?'release':key==='manualFade'?'sliders':'blind'}"></span>${title}</h3><p class="hint">${hint}</p><div class="seg-row"><div class="segmented">${[[0,'Instant'],[1,'1 s'],[2,'2 s'],[3,'3 s'],[5,'5 s']].map(([v,l])=>`<button data-setting="${key}" data-value="${v}" class="${(show.playback[key]??0)===v?'active':''}">${l}</button>`).join('')}</div><label class="num"><input data-setting-number="${key}" type="number" min="0" max="30" step=".5" value="${show.playback[key]??0}">s</label></div></section>`;
 const hold=`<section class="prop"><h3><span data-icon="lock"></span>When the engine stops</h3><label class="check-row"><label class="switch small"><input type="checkbox" id="holdOnStop" ${show.playback.holdOnStop!==false?'checked':''}><span></span></label> Keep the lights at their last look</label><p class="hint">${show.playback.holdOnStop!==false?'On: quitting, updating or restarting the engine stops sending without blacking out, like a crash. Turning output off still blacks out.':'Off: stopping the engine closes shutters and sends zero intensity first, so the rig goes dark.'} Closing the window never stops the engine.</p></section>`;
 dialog('Settings',outputSection()+remoteSection()+stageNetSection()+hold+row('clearFade','Clear','How long Clear (C) takes to fade manual changes back to the running cue. Instant is a hard cut.')+row('blindFade','Blind','How long clearing blind changes, and Apply live, take to fade. Instant is a hard cut.')+row('manualFade','Manual changes fade over','When you set a level, colour, palette or position by hand, the lights fade to it over this time. Instant snaps straight there (the default).')+deskKeysSection()+'<p class="hint">Saved in the show, so it travels with exports and agents see it (lights_settings_set).</p>'+`<section class="prop" id="pluginsSection"><h3><span data-icon="plug"></span>Plugins</h3><p class="hint">Devices that are not on DMX, such as TP-Link Kasa smart plugs for fans and practicals, patched as switch fixtures.</p><div id="pluginsSummary" class="hint"></div><button class="chip-button" id="openPlugins"><span data-icon="plug"></span>Open Plugins…</button></section><section class="prop" id="modulesSection"><h3><span data-icon="midi"></span>Modules</h3><p class="hint">A module that is off is not loaded at all: no background process, no ports, no audio.</p><div id="modulesBody"><p class="hint">Loading…</p></div></section><section class="prop" id="cloudSection"><h3><span data-icon="cloud"></span>Dropbox sync</h3><div id="cloudBody"><p class="hint">Loading…</p></div></section><section class="prop" id="firebaseSection"><h3><span data-icon="cloud"></span>Firebase cloud</h3><div id="firebaseBody"><p class="hint">Loading…</p></div></section><section class="prop"><h3><span data-icon="restore"></span>Show versions</h3><p class="hint">Saved by themselves: at most every five minutes of edits, before an import or restore, and when the show is locked.</p><div class="pool-list versions" id="versionList"><p class="hint">Loading…</p></div></section>`);
 const save=async(key,value)=>{if(!Number.isFinite(value)||value<0||value>30)return toast('Use 0 to 30 seconds.');try{await command('settings.set',{[key]:value});settingsDialog()}catch{}};
 wireOutputSection();drawModules();$('#openPlugins').onclick=()=>openPluginsPage({back:settingsDialog});quiet(command('plugin.list').then(l=>{const on=l.plugins.filter(p=>p.enabled);if($('#pluginsSummary'))$('#pluginsSummary').textContent=on.length?'On: '+on.map(p=>`${p.name}${p.status?.signedIn?' (signed in)':''} · ${p.devices} device${p.devices===1?'':'s'}, ${p.patched} patched`).join(' · '):'No plugin is on.'}));drawCloud();drawFirebase();drawVersions();drawRemote();clearInterval(remoteTimer);remoteTimer=setInterval(()=>{if($('#dialog').open&&$('#remoteBody'))drawRemote(false);else clearInterval(remoteTimer)},3000);drawStageNet();clearInterval(stageNetTimer);stageNetTimer=setInterval(()=>{if($('#dialog').open&&$('#stageNetBody'))drawStageNet();else clearInterval(stageNetTimer)},3000);$('#holdOnStop').onchange=async e=>{try{await command('settings.set',{holdOnStop:e.target.checked});settingsDialog()}catch{}};
 $$('[data-setting]').forEach(b=>b.onclick=()=>save(b.dataset.setting,+b.dataset.value));
 $$('[data-desk-key]').forEach(b=>b.onclick=()=>{deskLearning=deskLearning===b.dataset.deskKey?null:b.dataset.deskKey;settingsDialog()});
 $$('[data-setting-number]').forEach(el=>el.onchange=()=>save(el.dataset.settingNumber,Math.round(+el.value*10)/10));
}
// Patch sheet (like a Hog fixture window), read from patch.report — the same readback agents get.
let patchTimer,patchOpen=new Set();
const FAMILY_COLOR={colorado:'#a78bfa',pendant4:'#94a3b8',fogjett:'#cbd5e1',cloud9:'#cbd5e1',reveE3:'#fde68a',tetra3:'#fb923c',tetra12:'#fb923c',tetraBar:'#f97316',tetraBarZone:'#f97316',megahex6:'#f0abfc',megahex11:'#f0abfc',tetrabar12:'#86efac',alsbar9:'#67e8f9',megapar3:'#fca5a5',jcyw11:'#fdba74',q120:'#f2c27c',rogue:'#7fd3dc',mh7:'#ee8fc8',beam7r:'#9cc7ff',beam200:'#c084fc',unknown:'#5f7387'};
const PATCH_STATE={output:['Output','ok'],ready:['Ready','ok'],unrouted:['No route','warn'],unverified:['Unverified','muted'],disabled:['Disabled','muted']};
async function patchSheet(){
 dialog('Patch',`<div id="patchNet" class="patch-net"></div><div id="patchUniverses" class="universe-cards"></div><div id="patchIssues"></div><div class="patch-tools"><input id="patchSearch" type="text" placeholder="Search ID, name or type" aria-label="Search patch"><label class="check"><input id="patchAll" type="checkbox">Show disabled & unverified</label></div><div id="patchBody" class="patch-body"></div><p class="hint" id="patchNote"></p>`);
 $('#dialog').classList.add('wide');$('#patchSearch').oninput=drawPatch;$('#patchAll').onchange=drawPatch;
 await drawPatch();patchTimer=setInterval(()=>{if($('#dialog').open&&$('#patchBody'))drawPatch();else clearInterval(patchTimer)},1000);
}
async function drawPatch(){
 let r;try{r=await command('patch.report')}catch{return}if(!$('#patchBody'))return;
 const n=r.network;$('#patchNet').innerHTML=`<span>${icon('plug')}Mac <b>${esc(n.source)}</b></span><span class="arrow">${icon('right')}</span><span>Hog <b>${esc(n.target)}</b> · Art-Net UDP ${n.port}</span><span class="net-state ${n.armed?'live':''}">${n.armed?'Sending':'Output off'} · ${n.packets.toLocaleString()} packets</span>${n.lastError?`<span class="warn">${esc(n.lastError)}</span>`:''}`;
 $('#patchUniverses').innerHTML=r.universes.map(u=>`<div class="universe-card ${u.artnet===null?'unrouted':''}"><div class="uc-head"><strong>Hog ${u.hog}</strong><span>${u.artnet===null?'No Art-Net route':'→ Art-Net '+u.artnet}</span></div><div class="uc-bar">${u.ranges.map(x=>{const f=r.fixtures.find(f=>f.id===x.id);return `<i title="${esc(x.id)} · ${x.from}–${x.to}" style="left:${(x.from-1)/512*100}%;width:${Math.max(.4,(x.to-x.from+1)/512*100)}%;background:${FAMILY_COLOR[f?.profile]??'#5f7387'};opacity:${x.enabled?1:.35}"></i>`}).join('')}</div><small>${u.enabled} fixtures · ${u.channelsUsed} / 512 ch</small></div>`).join('');
 $('#patchIssues').innerHTML=r.issues.length?`<details class="more"><summary>${icon('warning')}${r.issues.length} routing note${r.issues.length===1?'':'s'}</summary><ul>${r.issues.map(i=>`<li>${esc(i)}</li>`).join('')}</ul></details>`:'';
 const q=$('#patchSearch').value.trim().toLowerCase(),all=$('#patchAll').checked,body=$('#patchBody'),top=body.scrollTop;
 const list=r.fixtures.filter(f=>(all||(f.enabled&&f.verified))&&(!q||[f.id,f.name,f.profileName].some(x=>x.toLowerCase().includes(q))));
 const fams=Object.keys(FAMILY).map(p=>[p,list.filter(f=>f.profile===p)]).filter(([,l])=>l.length);
 body.innerHTML=fams.map(([p,l])=>`<section class="patch-family"><h3><i style="background:${FAMILY_COLOR[p]}"></i>${esc(FAMILY[p])}<small>${esc(l[0].profileName)}${l[0].channels?` · ${l[0].channels} ch`:''}</small><span>${l.length}</span></h3><div class="patch-head"><span>ID</span><span>Name</span><span>Patch</span><span>Route</span><span>Status</span><span>Level</span><span></span></div>${l.map(f=>{const [label,cls]=PATCH_STATE[f.state];const open=patchOpen.has(f.id);return `<div class="patch-row ${open?'open':''}" data-patch-row="${esc(f.id)}"><span class="pid">${esc(f.id)}</span><span class="pname">${esc(f.name)}</span><span class="paddr">${f.end?`U${f.universe} · ${f.address}–${f.end}`:'Unpatched'}</span><span class="proute">${f.artnet===null?'—':'Art-Net '+f.artnet}</span><span class="pstate ${cls}">${label}</span><span class="plevel"><i style="width:${Math.round(f.intensity*100)}%"></i><b>${Math.round(f.intensity*100)}%</b></span><button class="round-button small" data-patch-edit="${esc(f.id)}" title="Edit in Build" aria-label="Edit ${esc(f.id)}">${icon('edit')}</button></div>${open?`<div class="dmx-bytes">${f.dmx?f.dmx.map((v,i)=>`<span><small>${f.address+i}</small><b>${v}</b></span>`).join(''):'<p class="hint">No DMX is built for this fixture ('+esc(label.toLowerCase())+').</p>'}</div>`:''}`}).join('')}</section>`).join('')||'<p class="hint">No fixtures match.</p>';
 body.scrollTop=top;setText($('#patchNote'),r.note);
 $$('[data-patch-row]').forEach(row=>row.onclick=e=>{if(e.target.closest('[data-patch-edit]'))return;const id=row.dataset.patchRow;patchOpen.has(id)?patchOpen.delete(id):patchOpen.add(id);drawPatch()});
 $$('[data-patch-edit]').forEach(b=>b.onclick=()=>{const id=b.dataset.patchEdit;$('#dialog').close();if(mode!=='build')setMode('build');progTab='patch';applySelection([id]);quiet(command('selection.set',{ids:[id]}));side='program';drawSide()});
}
// ── Other apps: what a cue sends when it GOes ──
const SEND_LABEL={look:'Look summary (colour temperature, level)',cue:'Cue announcement',preset:'Preset in that app',osc:'Custom OSC message'};
function entrySendsHTML(e){
 const targets=show.targets??[],sends=e.send??[];
 return `<label class="field-label">When this cue GOes, send</label><div class="send-list">${sends.map((x,i)=>{const t=targets.find(t=>t.id===x.target);return `<div class="pool-row"><span class="pill-icon">${icon('network')}</span><strong>${esc(t?.name??x.target)}</strong><small>${x.message==='osc'?esc(x.address+' '+(x.args??[]).join(' ')):x.message==='preset'?esc(`Preset ${x.preset}${x.fade!==undefined?` · ${x.fade} s`:''}`):SEND_LABEL[x.message]}</small><button class="round-button small danger" data-del-send="${i}" aria-label="Remove">${icon('close')}</button></div>`}).join('')||'<p class="hint">Nothing yet.</p>'}</div>
 ${targets.length?`<div class="send-add"><select id="sendTarget">${targets.map(t=>`<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select><select id="sendMessage">${Object.entries(SEND_LABEL).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select><button class="chip-button" id="addSend">${icon('plus')}Add</button></div><div id="sendCustom" class="send-add" hidden><input id="sendAddress" type="text" placeholder="/camera/preset"><input id="sendArgs" type="text" placeholder="args, comma separated"></div><div id="sendPreset" class="send-add" hidden><input id="sendPresetId" type="text" list="sendPresetList" placeholder="Preset id in that app"><datalist id="sendPresetList"></datalist><input id="sendPresetFade" type="number" min="0" max="600" step="0.1" placeholder="Fade s" title="Optional: seconds that app takes to recall it"><button class="ghost-button small" id="sendPresetRefresh" title="Ask that app for its preset list">Refresh</button></div>`:'<p class="hint">Add a target (camera app, LiveStage…) in ☰ → Network & triggers.</p>'}`;
}
// Look Link (docs/LOOK-LINK.md): zone roles, target modes, and one zone's figures in words.
const ZONE_ROLES=()=>schema?.commands?.['zone.save']?.schema.properties.zone.properties.role.enum??['face','front','back','top','side','effect','audience','other'];
const ROLE_LABEL={face:'Face / key',front:'Front',back:'Back / rim',top:'Top',side:'Side',effect:'Effects',audience:'Audience',other:'Other'};
const LOOK_MODE={off:'Only cue sends',cue:'Every GO',change:'GO + live changes'};
const zoneLine=z=>z.lit&&z.kelvin!==null?`${z.kelvin} K · Duv ${z.duv>=0?'+':''}${z.duv.toFixed(4)} · ${Math.round(z.level*100)}%${z.white?' · white':' · coloured'}${z.colorUnknown?` · ${z.colorUnknown} unknown wheel`:''}`:'dark';
// Network & triggers: listener, address reference, named triggers, zones, targets and the live message log (network.status).
let netTimer;
const TRIGGER_ACTIONS={'page.go':'GO a page / cue','page.back':'Back','cue.stop':'Stop (fade out)','override.release':'Clear changes','blackout.set':'Blackout','master.set':'Master level','ledwall.set':'LED wall','cue.play':'Play a library cue','masters.trigger':'Press a master (hot cue)'};
function triggerSummary(t){const a=t.args??{},pg=show.pages.find(p=>p.id===a.id);switch(t.command){
 case 'page.go':return `GO ${pg?.name??a.id}${a.entry?' · cue '+(pg?pg.cues.findIndex(e=>e.id===a.entry)+1:a.entry):' · next'}`;case 'blackout.set':return a.enabled?'Blackout on':'Blackout off';case 'master.set':return `Master ${Math.round(a.value*100)}%`;
 case 'ledwall.set':return 'LED wall · '+(mediaList().find(m=>m.id===a.media)?.name??a.media);case 'cue.play':return 'Play '+(show.cues.find(c=>c.id===a.id)?.name??a.id);case 'masters.trigger':{const i=show.masters.slots.findIndex(m=>m.id===a.slot),m=show.masters.slots[i];return `Press master ${i>=0?i+1:a.slot}${m?.cue?' · '+(show.cues.find(c=>c.id===m.cue)?.name??m.cue):''}${m?` (${m.action??'flash'})`:''}`}default:return TRIGGER_ACTIONS[t.command]??t.command}}
async function networkSheet(){
 dialog('Network & triggers',`<div id="netStatus" class="patch-net"></div>
 <section class="prop"><h3><span data-icon="network"></span>Allow other apps to trigger</h3><p class="hint">Other apps (LiveStage) send OSC over UDP to this port to GO cues and fire triggers. Pick <em>Other computers</em> and any computer on this network can send with this Mac's IP, plus the code if you set one in Settings → Other computers. Triggers can never arm output or change the patch. <a href="/help/triggers.html" target="_blank">How to set it up</a></p><div class="seg-row"><div class="segmented"><button data-bind="loopback">${icon('target')}This Mac only</button><button data-bind="lan">${icon('network')}Other computers</button></div><label class="num">Port <input id="netPort" type="number" min="1024" max="65535"></label><button class="chip-button" id="netSave">${icon('save')}Save port</button></div>
 <details class="more"><summary>${icon('list')}Addresses StageLight understands</summary><div id="netAddresses" class="addr-list"></div></details></section>
 <section class="prop"><h3><span data-icon="spark"></span>Named triggers</h3><p class="hint">Another app sends <code>/stagelight/trigger "name"</code>; StageLight decides what it does. Change the action here without touching the other app.</p><div id="netTriggers" class="pool-list"></div>
  <div class="trigger-form"><input id="trigName" type="text" placeholder="Trigger name, e.g. chorus"><select id="trigCommand">${Object.entries(TRIGGER_ACTIONS).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select><span id="trigArgs"></span><button class="chip-button accent" id="trigAdd">${icon('plus')}Add trigger</button></div></section>
 <section class="prop"><h3><span data-icon="sun"></span>Look Link zones</h3><p class="hint">Camera and lighting apps get the colour temperature, tint (Duv) and level of each zone you send them. A <em>face</em> zone is what cameras white-balance to. Colour is nominal (what fixtures are told to make), not metered. <a href="/help/triggers.html#look-link" target="_blank">Look Link</a></p><div id="netZones" class="pool-list"></div>
  <div class="trigger-form"><input id="zoneName" type="text" placeholder="Zone name, e.g. Backlights"><select id="zoneRole">${ZONE_ROLES().map(r=>`<option value="${r}">${ROLE_LABEL[r]??r}</option>`).join('')}</select><input id="zoneFixtures" type="text" placeholder="Fixture IDs, comma separated (optional)"><button class="chip-button accent" id="zoneSave">${icon('plus')}Add zone</button><button class="ghost-button small" id="zoneCancel" hidden>Cancel</button></div>
  <div class="zone-groups">${show.groups.map(g=>`<button class="pill" data-zgroup="${esc(g.id)}" title="${g.fixtures.length} fixtures">${esc(g.name)}</button>`).join('')}</div></section>
 <section class="prop"><h3><span data-icon="right"></span>Send to</h3><p class="hint">Targets receive what cues send (look summaries for camera white balance, announcements, custom OSC). <em>Announce</em> tells a target about every GO.</p><div id="netTargets" class="pool-list"></div>
  <div class="trigger-form"><select id="tgtPick" title="Fill in an app found on the show network (StageNet)" hidden><option value="">Pick an app on the show network…</option></select><input id="tgtName" type="text" placeholder="Name, e.g. Camera control"><div class="segmented small"><button data-tkind="osc" class="active">OSC</button><button data-tkind="http">HTTP</button></div><input id="tgtHost" type="text" placeholder="IP, e.g. 127.0.0.1"><input id="tgtPort" type="number" placeholder="Port"><input id="tgtUrl" type="text" placeholder="http://… (JSON POST)" hidden><label class="check"><input id="tgtAnnounce" type="checkbox">Announce</label><button class="chip-button accent" id="tgtAdd">${icon('plus')}Add target</button></div><div id="tgtLookEdit"></div></section>
 <details class="more" open><summary>${icon('list')}Recent messages</summary><div class="net-log"><div><h4 class="fx-cat">In</h4><div id="netIn"></div></div><div><h4 class="fx-cat">Out</h4><div id="netOut"></div></div></div></details>`);
 $('#dialog').classList.add('wide');let kind='osc';
 const drawArgs=()=>{const c=$('#trigCommand').value,pages=show.pages.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  $('#trigArgs').innerHTML=c==='page.go'?`<select id="trigPage">${pages}</select><select id="trigEntry"></select>`:c==='blackout.set'?'<select id="trigOn"><option value="1">On</option><option value="0">Off</option></select>':c==='master.set'?'<input id="trigLevel" type="number" min="0" max="100" value="100" style="width:80px">':c==='ledwall.set'?`<select id="trigMedia"><option value="off">Off</option>${mediaList().map(m=>`<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select>`:c==='cue.play'?`<select id="trigCue">${show.cues.map(x=>`<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select>`:c==='masters.trigger'?`<select id="trigSlot">${show.masters.slots.map((m,i)=>m.cue?`<option value="${esc(m.id)}">${i+1} · ${esc(show.cues.find(x=>x.id===m.cue)?.name??m.cue)} (${esc(m.action??'flash')})</option>`:'').join('')}</select>`:'';
  if($('#trigPage')){const fill=()=>{const p=show.pages.find(p=>p.id===$('#trigPage').value);$('#trigEntry').innerHTML='<option value="">Next cue</option>'+(p?.cues??[]).map((e,i)=>`<option value="${esc(e.id)}">${i+1} · ${esc(entryName(e))}</option>`).join('')};$('#trigPage').onchange=fill;fill()}};
 $('#trigCommand').onchange=drawArgs;drawArgs();
 // Zones: groups (toggle pills) plus explicit fixture IDs. Edit loads a zone into the form.
 let zoneEdit=null;const zoneGroups=new Set();
 const zoneForm=z=>{zoneEdit=z?.id??null;zoneGroups.clear();for(const g of z?.groups??[])zoneGroups.add(g);$('#zoneName').value=z?.name??'';$('#zoneRole').value=z?.role??'face';$('#zoneFixtures').value=(z?.fixtures??[]).join(', ');
  $$('[data-zgroup]').forEach(b=>b.classList.toggle('active',zoneGroups.has(b.dataset.zgroup)));$('#zoneSave').innerHTML=icon(z?'save':'plus')+(z?'Save zone':'Add zone');$('#zoneCancel').hidden=!z};
 $$('[data-zgroup]').forEach(b=>b.onclick=()=>{const g=b.dataset.zgroup;zoneGroups.has(g)?zoneGroups.delete(g):zoneGroups.add(g);b.classList.toggle('active',zoneGroups.has(g))});
 $('#zoneCancel').onclick=()=>zoneForm(null);
 $('#zoneSave').onclick=async()=>{const name=$('#zoneName').value.trim();if(!name)return toast('Name the zone first.');const fixtures=$('#zoneFixtures').value.split(/[\s,]+/).map(s=>s.trim()).filter(Boolean);if(!zoneGroups.size&&!fixtures.length)return toast('Pick groups below or type fixture IDs.');
  let id=zoneEdit??(name.toLowerCase().replace(/[^a-z0-9_-]+/g,'-').replace(/^-|-$/g,'').slice(0,64)||uid('zone'));if(!zoneEdit&&(show.zones??[]).some(z=>z.id===id))id=uid('zone');
  const zone={id,name,role:$('#zoneRole').value,...(zoneGroups.size?{groups:show.groups.filter(g=>zoneGroups.has(g.id)).map(g=>g.id)}:{}),...(fixtures.length?{fixtures:[...new Set(fixtures)]}:{})};
  try{await command('zone.save',{zone});zoneForm(null);drawNet()}catch{}};
 // Per-target Look Link settings: mode, zones (none = every zone), per-fixture detail, heartbeat; preview = look.report.
 const lookEditor=id=>{const t=show.targets.find(t=>t.id===id);if(!t)return $('#tgtLookEdit').innerHTML='';const l=t.look??{},zones=show.zones??[],pick=new Set(l.zones??[]);let lmode=l.mode??'off';
  $('#tgtLookEdit').innerHTML=`<div class="look-edit"><h4 class="fx-cat">${esc(t.name)} · look</h4><div class="seg-row"><div class="segmented small">${Object.entries(LOOK_MODE).map(([k,v])=>`<button data-lmode="${k}" class="${lmode===k?'active':''}">${v}</button>`).join('')}</div></div>
   <p class="hint">Zones it gets (none picked = every zone):</p><div class="zone-groups">${zones.map(z=>`<button class="pill ${pick.has(z.id)?'active':''}" data-lzone="${esc(z.id)}">${esc(z.name)} · ${esc(z.role)}</button>`).join('')||'<span class="hint">No zones yet — add them above.</span>'}</div>
   <div class="trigger-form"><label class="check"><input id="lookMembers" type="checkbox" ${l.members?'checked':''}>Per-fixture detail</label><label class="num">Heartbeat <input id="lookHeartbeat" type="number" min="0" max="3600" value="${l.heartbeat??0}"> s</label><button class="chip-button accent" id="lookSave">${icon('save')}Save</button><button class="ghost-button small" id="lookPreview">Preview</button><button class="ghost-button small" id="lookSendNow">Send now</button><button class="ghost-button small" id="lookClose">Close</button></div><pre id="lookReport" class="look-report" hidden></pre></div>`;
  $$('[data-lmode]').forEach(b=>b.onclick=()=>{lmode=b.dataset.lmode;$$('[data-lmode]').forEach(x=>x.classList.toggle('active',x===b))});
  $$('[data-lzone]').forEach(b=>b.onclick=()=>{const z=b.dataset.lzone;pick.has(z)?pick.delete(z):pick.add(z);b.classList.toggle('active',pick.has(z))});
  $('#lookClose').onclick=()=>$('#tgtLookEdit').innerHTML='';
  $('#lookSendNow').onclick=()=>quiet(command('look.send',{target:t.id}).then(()=>toast('Look sent to '+t.name+'.')));
  $('#lookSave').onclick=async()=>{let hb=Math.max(0,Math.min(3600,+$('#lookHeartbeat').value||0));if(hb>0&&hb<1)hb=1;const look={mode:lmode,...(pick.size?{zones:zones.filter(z=>pick.has(z.id)).map(z=>z.id)}:{}),...($('#lookMembers').checked?{members:true}:{}),...(hb?{heartbeat:hb}:{})};
   try{await command('target.save',{target:{...structuredClone(t),look}});toast('Look settings saved for '+t.name+'.');drawNet()}catch{}};
  $('#lookPreview').onclick=async()=>{try{const r=await command('look.report',{target:t.id}),m=r.message,pct=v=>Math.round(v*100)+'%';
   $('#lookReport').textContent=[`${m.reason} · ${m.state} · output ${m.output.armed?'armed':'preview only'}${m.output.blackout?' · BLACKOUT':''} · master ${pct(m.output.master)}`,`overall: ${m.kelvin??'—'} K · ${pct(m.level)} · ${m.lit}/${m.fixtures} lit · ${m.color}`,...m.zones.map(z=>`${z.name} (${z.role}): ${zoneLine(z)}`),'',...r.osc.map(o=>`${o.address} ${o.types} ${o.args.join(' ')}`)].join('\n');$('#lookReport').hidden=false}catch{}};
 };
 $('#trigAdd').onclick=async()=>{const name=$('#trigName').value.trim();if(!name)return toast('Name the trigger first.');const c=$('#trigCommand').value;
  const args=c==='page.go'?{id:$('#trigPage').value,...($('#trigEntry').value?{entry:$('#trigEntry').value}:{})}:c==='blackout.set'?{enabled:$('#trigOn').value==='1'}:c==='master.set'?{value:Math.max(0,Math.min(100,+$('#trigLevel').value))/100}:c==='ledwall.set'?{media:$('#trigMedia').value}:c==='cue.play'?{id:$('#trigCue').value}:c==='masters.trigger'?{slot:$('#trigSlot').value,down:true}:{};
  try{await command('trigger.save',{trigger:{id:name.toLowerCase().replace(/[^a-z0-9_-]+/g,'-').replace(/^-|-$/g,'').slice(0,64)||uid('trigger'),name,command:c,args}});$('#trigName').value='';drawNet()}catch{}};
 $$('[data-tkind]').forEach(b=>b.onclick=()=>{kind=b.dataset.tkind;$$('[data-tkind]').forEach(x=>x.classList.toggle('active',x===b));$('#tgtHost').hidden=$('#tgtPort').hidden=kind!=='osc';$('#tgtUrl').hidden=kind!=='http'});
 // Pick from the show network (StageNet, network.peers) instead of typing an IP: fills name, host and OSC port (or the HTTP base).
 command('network.peers').then(r=>{const sel=$('#tgtPick');if(!sel||!r.peers.length)return;const peers=r.peers.filter(p=>p.ports.osc||p.ports.http);if(!peers.length)return;
  sel.innerHTML='<option value="">Pick an app on the show network…</option>'+peers.map(p=>`<option value="${esc(p.id)}">${esc(p.label)} · ${esc(p.name)} · ${esc(p.ip)}</option>`).join('');sel.hidden=false;
  sel.onchange=()=>{const p=peers.find(x=>x.id===sel.value);if(!p)return;if(!$('#tgtName').value.trim())$('#tgtName').value=`${p.label} · ${p.name}`;
   $('#tgtHost').value=p.ip;if(p.ports.osc)$('#tgtPort').value=p.ports.osc;if(p.ports.http&&!$('#tgtUrl').value.trim())$('#tgtUrl').value=`http://${p.ip}:${p.ports.http}/`}}).catch(()=>{});
 $('#tgtAdd').onclick=async()=>{const name=$('#tgtName').value.trim();if(!name)return toast('Name the target first.');const target={id:uid('target'),name,kind,announce:$('#tgtAnnounce').checked,...(kind==='osc'?{host:$('#tgtHost').value.trim(),port:+$('#tgtPort').value}:{url:$('#tgtUrl').value.trim()})};
  try{await command('target.save',{target});$('#tgtName').value='';drawNet()}catch{}};
 $$('[data-bind]').forEach(b=>b.onclick=async()=>{try{await command('network.configure',{bind:b.dataset.bind});toast(b.dataset.bind==='lan'?'Other computers on this network can now connect.':'Only this Mac can send triggers now.');drawNet(true)}catch{}});
 $('#netSave').onclick=async()=>{const port=+$('#netPort').value||1461;try{await command('network.configure',{port});toast('Listener updated.');drawNet(true)}catch{}};
 await drawNet(true);netTimer=setInterval(()=>{if($('#dialog').open&&$('#netIn'))drawNet();else clearInterval(netTimer)},1000);
 async function drawNet(first=false){
  let r;try{r=await command('network.status')}catch{return}if(!$('#netIn'))return;const l=r.listener;
  $('#netStatus').innerHTML=`<span class="${l.listening?'ok-text':'warn'}">${icon(l.listening?'check':'warning')}${l.listening?'Listening':'Not listening'} on <b>${esc(l.address)}:${l.port}</b></span><span>${l.bind==='lan'?'Other computers on this network'+(l.code?' · code needed':''):'This Mac only'}</span><span class="net-state">${r.count.in} in · ${r.count.out} out${r.count.rejected?` · ${r.count.rejected} rejected`:''}</span>${l.error?`<span class="warn">${esc(l.error)}</span>`:''}`;
  if(first){$$('[data-bind]').forEach(x=>x.classList.toggle('active',x.dataset.bind===(l.bind??'loopback')));$('#netPort').value=l.port;
   $('#netAddresses').innerHTML=r.addresses.map(a=>`<div class="addr"><code>${esc(a.address)}</code><span>${esc(a.args)}</span><small>${esc(a.does)}</small></div>`).join('')}
  $('#netTriggers').innerHTML=r.triggers.map(t=>`<div class="pool-row"><span class="pill-icon">${icon('spark')}</span><strong>${esc(t.name)}</strong><small>${esc(triggerSummary(t))}</small><button class="round-button small" data-fire="${esc(t.id)}" title="Fire now">${icon('play')}</button><button class="round-button small danger" data-del-trigger="${esc(t.id)}" title="Delete">${icon('trash')}</button></div>`).join('')||'<p class="hint">No named triggers yet.</p>';
  let live=null;if(r.zones.length){try{live=(await command('look.report',{})).message.zones}catch{}}if(!$('#netZones'))return;
  $('#netZones').innerHTML=r.zones.map(z=>{const m=live?.find(x=>x.id===z.id),gs=(z.groups??[]).map(g=>show.groups.find(x=>x.id===g)?.name??g);return `<div class="pool-row"><span class="pill-icon">${icon('sun')}</span><strong>${esc(z.name)}</strong><small>${esc(ROLE_LABEL[z.role]??z.role)} · ${z.members.length} fixtures${gs.length?' · '+esc(gs.join(', ')):''}${m?' · '+esc(zoneLine(m)):''}</small><button class="round-button small" data-edit-zone="${esc(z.id)}" title="Edit">${icon('edit')}</button><button class="round-button small danger" data-del-zone="${esc(z.id)}" title="Delete">${icon('trash')}</button></div>`}).join('')||'<p class="hint">No zones yet. Pick groups (or type fixture IDs), give the zone a role and add it.</p>';
  $$('[data-edit-zone]').forEach(b=>b.onclick=()=>zoneForm(show.zones.find(z=>z.id===b.dataset.editZone)));$$('[data-del-zone]').forEach(b=>b.onclick=()=>quiet(command('zone.delete',{id:b.dataset.delZone}).then(()=>{if(zoneEdit===b.dataset.delZone)zoneForm(null);drawNet()})));
  $('#netTargets').innerHTML=r.targets.map(t=>`<div class="pool-row"><span class="pill-icon">${icon('network')}</span><strong>${esc(t.name)}</strong><small>${t.kind==='osc'?`OSC ${esc(t.host)}:${t.port}`:esc(t.url)}${t.announce?' · announces every GO':''}${t.look?.mode&&t.look.mode!=='off'?' · look '+esc(LOOK_MODE[t.look.mode]):''}${r.presets[t.id]?.presets.length?` · ${r.presets[t.id].presets.length} presets`:''}</small><button class="ghost-button small" data-look-target="${esc(t.id)}">Look</button><button class="ghost-button small" data-ping="${esc(t.id)}">Ping</button><button class="ghost-button small" data-sendlook="${esc(t.id)}">Send look</button><button class="round-button small danger" data-del-target="${esc(t.id)}" title="Delete">${icon('trash')}</button></div>`).join('')||'<p class="hint">No targets yet.</p>';
  // Outbound rows carry the app's answer: its HTTP reply summary and any later /stagelight/feedback.
  const said=x=>[x.reply?.summary||x.reply?.status?`↩ ${x.reply.status??(x.reply.ok===false?'not ok':'ok')}${x.reply.summary?' · '+x.reply.summary:''}`:'',x.feedback?`↩ ${x.feedback.status}${x.feedback.summary?' · '+x.feedback.summary:''}`:''].filter(Boolean).join(' · ');
  const row=x=>`<div class="net-row ${x.ok===false||String(x.result).startsWith('failed')||x.reply?.ok===false||x.feedback?.status==='failed'?'bad':''}"><span>${esc(x.at.slice(11,19))}</span><code>${esc(x.address??x.summary)}</code><small>${esc(x.from??x.target)}${x.ms!==undefined?` · ${x.ms} ms`:''} · ${esc(x.result??'')}${said(x)?' · '+esc(said(x)):''}</small></div>`;
  $('#netIn').innerHTML=r.inbound.slice(0,12).map(row).join('')||'<p class="hint">Nothing received yet. Try: /stagelight/ping</p>';$('#netOut').innerHTML=r.outbound.slice(0,12).map(row).join('')||'<p class="hint">Nothing sent yet.</p>';
  $$('[data-fire]').forEach(b=>b.onclick=()=>quiet(command('trigger.fire',{id:b.dataset.fire})));$$('[data-del-trigger]').forEach(b=>b.onclick=()=>quiet(command('trigger.delete',{id:b.dataset.delTrigger}).then(()=>drawNet())));
  $$('[data-ping]').forEach(b=>b.onclick=()=>quiet(command('target.test',{id:b.dataset.ping,message:'ping'})));$$('[data-sendlook]').forEach(b=>b.onclick=()=>quiet(command('target.test',{id:b.dataset.sendlook,message:'look'})));
  $$('[data-del-target]').forEach(b=>b.onclick=()=>quiet(command('target.delete',{id:b.dataset.delTarget}).then(()=>{lookEditor(null);drawNet()})));
  $$('[data-look-target]').forEach(b=>b.onclick=()=>lookEditor(b.dataset.lookTarget));
 }
}
// ── App updates (desktop app only): the app checks GitHub; installing is always the operator's call ──
// The app (src-tauri/src/updater.rs) refuses to install while output is armed and restarts the engine on the new code.
const shell=window.__TAURI_INTERNALS__;let update=null,updateBusy=false;
// In the desktop app a link that opens a new window (guides, key pages) does nothing on its own: the engine opens it
// in the default browser (help.open). In a browser the link works as usual.
if(shell)document.addEventListener('click',e=>{const a=e.target.closest?.('a[target="_blank"]');if(!a||e.defaultPrevented||!schema?.commands?.['help.open'])return;e.preventDefault();command('help.open',{url:a.href}).catch(()=>{})},true);
async function checkUpdate(quiet=true){
 if(!shell)return null;
 try{update=await shell.invoke('update_check')}catch(e){if(!quiet)throw e;return null}
 const v=update.version;$('#menuButton').classList.toggle('has-update',!!v);setText($('#updateLabel'),v?`Update to version ${v}…`:'Check for updates…');return update;
}
function updatesDialog(){
 dialog('App updates','<div id="updateBody"><p class="hint">Checking GitHub for a newer version…</p></div>');
 const draw=(err)=>{if(!$('#updateBody'))return;const u=update,armed=runtime.output.armed;
  if(err&&!u){$('#updateBody').innerHTML=`<p class="warning">${icon('warning')}${esc(err)}</p><div class="dialog-actions"><button id="updateRecheck" class="ghost-button">Check again</button></div>`}
  else if(!u.version)$('#updateBody').innerHTML=`<p>StageLight <strong>${esc(u.current)}</strong> is the latest version.</p><div class="dialog-actions"><button id="updateRecheck" class="ghost-button">Check again</button></div>`;
  else $('#updateBody').innerHTML=`<dl class="diagnostic"><dt>This app</dt><dd>${esc(u.current)}</dd><dt>New version</dt><dd><strong>${esc(u.version)}</strong></dd></dl>${u.notes?`<pre class="update-notes">${esc(u.notes)}</pre>`:''}
   <p class="hint">Installing stops the lighting engine, installs and reopens StageLight. It comes back with output off. Update on a rehearsal day, not right before a show.</p>
   ${u.dev?'<p class="warning">This is a development build: update it from git.</p>':armed?`<p class="warning">${icon('warning')}Physical output is armed. Disarm it to install the update.</p>`:''}${err?`<p class="warning">${icon('warning')}${esc(err)}</p>`:''}
   <div class="dialog-actions"><span id="updateProgress" class="hint"></span><button id="updateInstall" class="primary" ${u.dev||armed||updateBusy?'disabled':''}>Install ${esc(u.version)} and restart</button></div>`;
  fillIcons($('#updateBody'));
  if($('#updateRecheck'))$('#updateRecheck').onclick=()=>{$('#updateBody').innerHTML='<p class="hint">Checking…</p>';checkUpdate(false).then(()=>draw()).catch(e=>draw(e))};
  if($('#updateInstall'))$('#updateInstall').onclick=install;
 };
 async function install(){
  updateBusy=true;$('#updateInstall').disabled=true;const timer=setInterval(async()=>{try{const p=await shell.invoke('update_progress');setText($('#updateProgress'),p.total?`Downloading ${Math.round(p.done/1e6)} of ${Math.round(p.total/1e6)} MB`:p.done?`Downloading ${Math.round(p.done/1e6)} MB`:'Starting download…')}catch{}},300);
  try{await shell.invoke('update_install')}catch(e){clearInterval(timer);updateBusy=false;draw(String(e))}
 }
 checkUpdate(false).then(()=>draw()).catch(e=>draw(String(e)));
}
// With cues, masters or manual changes running, the first choice arms with that look as it is (output.arm keepLook): after a
// restart or a network fault the rig gets the same look back in one press, with no stop-and-replay gap (2026-11-01).
function armDialog(){if(runtime.output.armed)return confirmDialog('Turn output off?','The rig blacks out and stops receiving anything from this desk until you arm again. For a quick dark stage keep output on and use Blackout (B) instead.','Turn output off',()=>command('output.disarm').then(()=>toast('Output off. The rig is dark.')));
 const r=runtime,names=(r.running??[]).map(x=>x.name),manual=Object.keys(r.overrides??{}).length+(r.fx?.length??0),busy=names.length||manual;
 const what=busy?`<p class="warning">${icon('warning')}<span>What the preview shows goes out as it is: ${names.length?`<strong>${names.map(esc).join(', ')}</strong>`:'no cue'}${manual?` · ${manual} manual change${manual===1?'':'s'}`:''}${r.scene?` · scene <strong>${esc(r.scene.name)}</strong>`:''}.</span></p>`:`<p class="warning">${icon('warning')}${r.scene?`Scene <strong>${esc(r.scene.name)}</strong> goes out to the rig as soon as you arm.`:'Arming does not play a cue. You choose the next live action.'}</p>`;
 dialog('Enable physical output?',`<p>This sends Art-Net to <strong>${esc(show.settings.target)}</strong>. Verify the Hog handover.</p>${what}<div class="dialog-actions"><button id="armCancel" class="ghost-button">Stay in preview</button>${busy?'<button id="armStop" class="ghost-button">Stop everything, then arm</button>':''}<button id="armOutput" class="primary danger">${busy?'Arm with this look':'Arm physical output'}</button></div>`);
 $('#armCancel').onclick=()=>$('#dialog').close();
 if($('#armStop'))$('#armStop').onclick=async()=>{await command('cue.stop',{fade:0});await command('override.release',{fade:0});await new Promise(r=>setTimeout(r,80));await command('output.arm',{confirmation:'ENABLE_PHYSICAL_OUTPUT'});$('#dialog').close();toast(runtime.scene?`Output armed · scene ${runtime.scene.name} is live.`:'Output armed. Choose a cue to GO live.')};
 $('#armOutput').onclick=async()=>{await command('output.arm',{confirmation:'ENABLE_PHYSICAL_OUTPUT',...(busy?{keepLook:true}:{})});$('#dialog').close();toast(busy?'Output armed with the look that was showing.':runtime.scene?`Output armed · scene ${runtime.scene.name} is live.`:'Output armed. Choose a cue to GO live.')}}

// ── 10 Hz paint: readback only, no structural redraws ──
function paint(r){
 if(!r)return;paintOutputHint(r);paintOutputState();paintRunning(r);
 runtime=r;controllerViewer.paint(r);if(simpleOn())quick.paint(r);paintAgentStatus(r);assistant?.paint(r);paintMasters(r);paintLibrary(r);paintHolds(r);paintFailures(r);paintUndo(r);if(show){paintScene(r);paintTempo(r);paintLock(r);paintTakeover(r);paintResume(r);paintHealth(r);paintHits(r);paintShowFile(r);paintCloud(r);paintFirebase(r)}
 if(show&&r.selection&&r.selection.revision>selectionRevision){const first=!selectionRevision;selectionRevision=r.selection.revision;if(!first||r.selection.ids.length)applySelection(r.selection.ids,r.selection.group)}if(!engineReady){engineReady=true;$('#engineStatus').innerHTML='<i></i>Engine ready'}document.body.classList.toggle('live',r.output.armed);
 setText($('.preview-label'),stage?.mode==='reference'?'Reference render · not live lighting':r.output.armed?'Live view · output on':'Live view · output off');drawPreviewBanner(r);
 stage?.setLedPlaying(!r.output.armed);
 const p=page(),stack=r.stack,onPage=stack&&p&&stack.page===p.id;
 // Now / next
 const pb=r.playback;setText($('#nowName'),pb?(stack?entryName(show.pages.find(x=>x.id===stack.page)?.cues.find(e=>e.id===stack.entry))??pb.name:pb.name):'—');
 setText($('#nowTime'),pb&&!r.transition?cueTime(pb):'');setText($('#playState'),pb?(r.transition?`Fading ${(r.transition.duration*(1-r.transition.progress)).toFixed(1)}s`:pb.paused?'Paused':r.output.armed?'Live':'Now playing'):r.output.armed?'Live · idle':'Ready');
 $('#progressBar').style.width=pb?Math.min(100,pb.elapsed/pb.duration*100)+'%':'0';$('#fadeBar').style.width=r.transition?r.transition.progress*100+'%':'0';$('#fadeBar').hidden=!r.transition;
 if(onPage&&standby===stack.entry)standby=null;
 const flowPage=onPage&&!standby&&stack.next?.page?show.pages.find(x=>x.id===stack.next.page):null;
 const nextId=standby??(onPage?stack.next?.entry:p?.cues[0]?.id),next=(flowPage??p)?.cues.find(e=>e.id===nextId);
 setText($('#nextName'),next?entryName(next):onPage?'End of list':'—');
 const autoNext=onPage&&!standby&&stack.follow;setText($('#nextMeta'),next?(standby?'Standing by · ':'')+(flowPage?`Next page · ${flowPage.name} · `:'')+(autoNext?`Auto in ${Math.ceil(stack.follow.remaining)}s`:(onPage&&!standby&&stack.entry?'Manual · waits for GO · ':'')+(next.fade>0?`Fade ${next.fade}s`:'Cut')):'');$('#nextMeta').classList.toggle('auto',!!(next&&autoNext));
 if(simpleOn())paintSimpleHero(r,p,stack,onPage,next,autoNext);
 $('#goButton').disabled=!next;$('#backButton').disabled=!(stack&&stack.index>0);
 const blindGo=!!r.blind?.enabled;if($('#goButton').classList.contains('blind-go')!==blindGo){$('#goButton').classList.toggle('blind-go',blindGo);$('#goButton').lastChild.textContent=blindGo?'PREVIEW':'GO';$('#goButton').title=blindGo?'Blind: GO previews the next cue, not live. Shift+Space or Send to live plays it.':''}
 // Cue list live / standby / done marks
 const key=[p?.id,stack?.entry,nextId,rev].join('|');
 if(key!==liveKey){liveKey=key;const liveIndex=onPage?stack.index:-1;$$('[data-entry-row]').forEach((row,i)=>{const id=row.dataset.entryRow;row.classList.toggle('live',onPage&&id===stack.entry);row.classList.toggle('standby',id===nextId);row.classList.toggle('done',liveIndex>=0&&i<liveIndex);setText(row.querySelector('.cue-state'),onPage&&id===stack.entry?'LIVE':id===nextId?'NEXT':'')})}
 const liveRow=onPage&&$(`[data-entry-row="${CSS.escape(stack.entry)}"] .cue-progress i`);if(liveRow&&pb)liveRow.style.width=Math.min(100,pb.elapsed/pb.duration*100)+'%';
 if(pagesRunKey!==(stack?.page??'')){pagesRunKey=stack?.page??'';$$('[data-page]').forEach(b=>b.classList.toggle('running',stack?.page===b.dataset.page));const sg=show?.pages.find(x=>x.id===stack?.page)?.group;$$('[data-pgroup]').forEach(b=>b.classList.toggle('running',b.dataset.pgroup===sg))}
 // Overrides & master
 const overrides=new Set([...Object.keys(progOverrides(r)),...(r.blind?.enabled?[]:r.fx.flatMap(x=>x.fixtures))]).size;$('#saveButton').disabled=!overrides;$('#saveButton').classList.toggle('active',overrides>0);$('#blindButton').classList.toggle('active',!!r.blind?.enabled);const prefs=show?.playback??{clearFade:3,blindFade:2},fadeText=s=>s?`over ${s} s`:'instantly';const clearTitle=(r.blind?.enabled?`Clear${$('#releaseButton').dataset.key??''}: the blind changes ${fadeText(prefs.blindFade)}`:`Clear${$('#releaseButton').dataset.key??''}: fade manual changes back to the running cue ${fadeText(prefs.clearFade)}`);if($('#releaseButton').title!==clearTitle)$('#releaseButton').title=clearTitle;setText($('#overrideCount'),String(overrides));$('#releaseButton').disabled=!overrides;$('#releaseButton').classList.toggle('active',overrides>0);
 if(document.activeElement!==$('#master'))$('#master').value=Math.round(r.master*100);setText($('#masterValue'),Math.round(r.master*100)+'%');
 $('#blackout').classList.toggle('active',r.blackout);setText($('#blackout span:last-child'),r.blackout?'Blackout on':'Blackout');
 // Chips show the blind buffer while blind (what the operator is editing), else the live frames.
 const chipFrames=new Map((r.blind?.enabled&&r.previewFrames?r.previewFrames:r.frames).map(f=>[f.id,f])),chipOverrides=progOverrides(r);
 for(const el of $$('[data-fixture]')){const f=chipFrames.get(el.dataset.fixture);if(!f)continue;const fx=fixture(f.id);paintDot(el,el.querySelector('i'),hexOf(outputRGB(fx?.profile,f.color,f.white,fx,f)),f.intensity,9,!!chipOverrides[f.id]);if(fx?.profile==='switch'){const st=switchState(f.id,r).cls;if(el.dataset.sw!==st){el.dataset.sw=st;el.title=`${fx.name} · ${switchState(f.id,r).text}`}}}
 paintSwitches(r);
 stage?.update(viewSource==='preview'&&r.previewFrames?r.previewFrames:r.frames,r.at);wallView=syncWall(wallView,stage,r,$('#viewport'),command);if(document.body.classList.contains('grid-view'))paintGroupGrid(viewSource==='preview'&&r.previewFrames?r.previewFrames:r.frames);
 $$('[data-preview-entry]').forEach(b=>b.classList.toggle('active',!!r.preview&&r.preview.page===p?.id&&r.preview.entry===b.dataset.previewEntry));
 const state=progFrames(r).find(f=>f.id===selected[0]);
 if(state)for(const el of $$('[data-attr]')){if(document.activeElement===el||performance.now()-(+el.dataset.editedAt||0)<180)continue;const k=el.dataset.attr,f=fixture(selected[0]),wheel=k.startsWith('colorWheel')&&f&&WHEEL.includes(f.profile)?fixtureWheel(f,state):null,v=progOverrides(r)[selected[0]]?.[k]??(k==='intensity'?(r.master?state.intensity/r.master:0):wheel?(k==='colorWheel'?wheel.value:wheel.secondary):state[k]);if(typeof v!=='number')continue;el.value=v*(['pan','tilt'].includes(k)?255:1);setText($(`[data-read="${k}"]`),attrRead(k,v))}
 const pending=selected.filter(id=>r.lampCommands?.[id]&&!r.lampCommands[id].held),held=selected.filter(id=>r.lampCommands?.[id]?.held);$$('[data-lamp]').forEach(b=>b.disabled=!r.output.armed||pending.length>0);if($('#lampStatus'))setText($('#lampStatus'),pending.length?`Sending ${r.lampCommands[pending[0]].action} · ${Math.ceil(r.lampCommands[pending[0]].remaining)}s`:held.length?`Holding ${r.lampCommands[held[0]].action} on ${held.length===1?held[0]:held.length+' heads'} until the next lamp command`:r.output.armed?'Applies to selected MH7s':'Arm output to control lamps');
 syncPopout();
 if(show&&r.revision!==rev)quiet(refresh());
}

let engineReady=false,pagesRunKey=null,undoKey=null,wallView=null;
function paintUndo(r){const label=r.showUndo?.label??'';if(label===undoKey)return;undoKey=label;const b=$('[data-menu=undo]');if(!b)return;const u=undoText(label);b.disabled=!u;setText($('#undoLabel'),u?u.menu:'Undo last show edit');b.title=u?(u.redo?`Puts back: ${u.words}.`:`Puts the show back as it was before: ${u.words}. Press again to redo.`):'Nothing to undo yet'}
// runtime.effectErrors (a code effect failed; its fixtures keep the look underneath) and runtime.engineError (a frame could
// not be built; the engine keeps the last good one): each new failure is toasted once as an error and lands in Messages.
const seenFailures=new Set();
function paintFailures(r){
 for(const e of r.effectErrors??[]){const k=`fx|${e.effect}|${e.message}|${e.line??''}`;if(seenFailures.has(k))continue;seenFailures.add(k);toast(`Effect “${e.effect}” failed${e.line?` at line ${e.line}`:''}: ${e.message}. Its fixtures keep the look underneath.`,'error')}
 const x=r.engineError;if(x){const k=`engine|${x.message}`;if(!seenFailures.has(k)){seenFailures.add(k);toast(`The engine could not build a frame: ${x.message}. It keeps the last good look and lets go of what is failing.`,'error')}}
}
// Kills and parks override everything else, so while any is on a chip in the top bar says so; click it to bring them back.
let holdKey='';
function paintHolds(r){
 const kills=r.kills??[],parked=r.parked??[],key=JSON.stringify(kills)+'|'+parked.length;if(key===holdKey)return;holdKey=key;paintKills();
 const b=$('#holdChip'),parts=[kills.length?`${kills.length} killed`:'',parked.length?`${parked.length} parked`:''].filter(Boolean);b.hidden=!parts.length;if(!parts.length)return;
 b.classList.toggle('kill',kills.length>0);b.innerHTML=`${icon(kills.length?'close':'lock')}<span>${parts.join(' · ')}</span>`;
 b.title=[...kills.map(k=>'Killed: '+(k.group?k.name:`master ${k.master} · ${k.name}`)),parked.length?`Parked: ${parked.length} fixture${parked.length===1?'':'s'} hold their look`:''].filter(Boolean).join('\n')+'\nClick to bring them back';
}
$('#holdChip').onclick=e=>{e.stopPropagation();const r=runtime,kills=r?.kills??[],parked=r?.parked??[],item=(act,ic,label,i='')=>`<button role="menuitem" data-ctx="${act}" data-i="${i}"><span data-icon="${ic}"></span>${label}</button>`;
 $('#ctxMenu').innerHTML='<div class="ctx-title">Held over every cue</div>'+kills.map((k,i)=>item('unkill','restore',`Bring back ${esc(k.group?k.name:`master ${k.master} · ${k.name}`)}`,i)).join('')+(kills.length>1?item('unkillAll','restore','Bring back everything killed'):'')+(parked.length?(kills.length?'<hr>':'')+item('unpark','unlock',`Unpark ${parked.length} fixture${parked.length===1?'':'s'}`):'');
 const rect=$('#holdChip').getBoundingClientRect();showCtxMenu(rect.left,rect.bottom+6);
 $$('#ctxMenu [data-ctx]').forEach(x=>x.onclick=()=>{closeMenu();const k=kills[+x.dataset.i];({unkill:()=>quiet(command('kill.set',k.group?{group:k.group,killed:false}:{slot:k.slot,killed:false})),unkillAll:()=>quiet(command('kill.clear',{})),unpark:()=>quiet(command('park.set',{ids:parked,parked:false}).then(()=>toast('Unparked: those fixtures follow the cues again.')))})[x.dataset.ctx]()})};
// ── Wiring ──
$$('.mode-switch [data-mode]').forEach(b=>b.onclick=()=>setMode(b.dataset.mode));
$$('#viewSwitch [data-simple]').forEach(b=>b.onclick=()=>setSimple(b.dataset.simple==='1'));
$('#mastersFold').onclick=()=>{mastersOpen=!mastersOpen;store.set('simpleMasters',mastersOpen?'1':'0');applyPane()};
$('#newPage').onclick=newPage;
$('#blindButton').onclick=()=>setBlind(!runtime.blind?.enabled);
$('#goButton').onclick=()=>go(standby);
$('#backButton').onclick=()=>quiet(command('page.back',{}));
$('#stopButton').onclick=()=>{standby=null;quiet(command('cue.stop',{fade:1.5}))};
$('#saveButton').onclick=saveDialog;
$('#agentChip').onclick=agentHelp;
// Under the stage: the fixture buttons or the masters, per viewer (remembered on this Mac); clicking the lit one hides the
// pane. Clicking empty space selects none.
$$('[data-pane]').forEach(b=>b.onclick=()=>setPane(paneShown()===b.dataset.pane?'none':b.dataset.pane));
$('#bankPrev').onclick=()=>pageBank(-1);$('#bankNext').onclick=()=>pageBank(1);$('#masterBank').addEventListener('scroll',paintBank,{passive:true});new ResizeObserver(()=>paintBank()).observe($('#masterBank'));
$('#libBack').onclick=()=>{libPeek=false;if(runtime?.preview)stopPreview();applyStageView()};
$$('[data-rail]').forEach(b=>b.onclick=()=>{railTab=b.dataset.rail;store.set('railTab',railTab);drawPages()});
// Side panels: drag the inner edge (pages 150–360 px, right panel 300–640 px), double-click it to reset, or use its button
// to hide and show the panel. Widths are a per-viewer convenience in browser storage, not in the show.
const PANELS={rail:{min:150,max:360,prop:'--rail-w',name:'pages panel'},side:{min:300,max:640,prop:'--side-w',name:'right panel'}};
function applyPanels(){
 const ws=$('.workspace');for(const [k,p] of Object.entries(PANELS)){const w=+store.get(k+'Width',0),hidden=store.get(k+'Collapsed','no')==='yes',b=$(`[data-collapse="${k}"]`);
  ws.classList.toggle(k+'-collapsed',hidden);if(hidden)ws.style.setProperty(p.prop,'0px');else if(w)ws.style.setProperty(p.prop,w+'px');else ws.style.removeProperty(p.prop);
  b.innerHTML=icon(hidden===(k==='rail')?'collapseRight':'collapseLeft');b.setAttribute('aria-label',(hidden?'Show the ':'Hide the ')+p.name);b.title=b.getAttribute('aria-label')}
}
for(const h of $$('[data-resize]')){const k=h.dataset.resize,p=PANELS[k];
 h.onpointerdown=e=>{if(e.button!==0||e.target.closest('button'))return;e.preventDefault();h.setPointerCapture(e.pointerId);document.body.classList.add('resizing');const ws=$('.workspace').getBoundingClientRect();
  h.onpointermove=ev=>{store.set(k+'Collapsed','no');store.set(k+'Width',Math.round(Math.max(p.min,Math.min(p.max,k==='rail'?ev.clientX-ws.left:ws.right-ev.clientX))));applyPanels()};
  h.onpointerup=h.onpointercancel=()=>{h.onpointermove=null;document.body.classList.remove('resizing')}};
 h.ondblclick=e=>{if(e.target.closest('button'))return;store.set(k+'Width','');store.set(k+'Collapsed','no');applyPanels()};
}
$$('[data-collapse]').forEach(b=>b.onclick=()=>{const k=b.dataset.collapse;store.set(k+'Collapsed',store.get(k+'Collapsed','no')==='yes'?'no':'yes');applyPanels()});
applyPanels();
const clearIfEmpty=e=>{if(e.target===e.currentTarget&&(selected.length||group)){applySelection([]);quiet(command('selection.set',{ids:[]}))}};
for(const el of [$('.fixture-strip'),$('#fixtureChips'),$('#groupGrid'),$('#viewport')])if(el)el.addEventListener('click',clearIfEmpty);
// Find (docs/FIND-MODE.md): Highlight one fixture at a time from the selection (2+), else the chosen group, else the rig.
const findStart=()=>quiet(command('find.start',selected.length<2&&runtime?.selection?.group&&runtime.selection.group!=='all'?{group:runtime.selection.group}:{}));
const findStep=direction=>quiet(command('find.step',{direction}));
$('#findButton').onclick=()=>runtime?.find?.active?quiet(command('find.stop')):findStart();
$('#findNext').onclick=()=>findStep('next');$('#findBack').onclick=()=>findStep('back');$('#findClose').onclick=()=>quiet(command('find.stop'));
$('#highlightButton').onclick=()=>quiet(command('highlight.set',{enabled:!runtime?.highlight}));
$('#releaseButton').onclick=()=>quiet(command('override.release',{}).then(()=>drawSide()));
$('#blackout').onclick=()=>quiet(command('blackout.set',{enabled:!runtime.blackout}));
// Let go of the grand master and it gives focus back, so the keys work and APC40/MCP changes show on it again.
$('#master').onchange=e=>e.target.blur();
$('#master').oninput=e=>{const v=+e.target.value/100;setText($('#masterValue'),Math.round(v*100)+'%');liveMaster([],{value:v})};
$('#haze').oninput=e=>{if(stage)stage.haze=+e.target.value/100};
// Visualizer fixtures: hidden groups are not drawn at all (visualizer.hide), so big rigs stay fast. Output is unaffected.
function layersDialog(){const v=show.visualizer??{hiddenGroups:[],hiddenFixtures:[]},hidden=hiddenFixtureIds(show);
 dialog('Visualizer fixtures',`<p class="hint">Unticked groups are not drawn in the 3D view at all, which keeps it fast. Their lights, cues and output are unaffected. ${hidden.size} of ${show.fixtures.length} fixtures hidden.</p><div class="pool-list">${show.groups.map(g=>`<label class="pool-row"><input type="checkbox" data-layer="${esc(g.id)}" ${v.hiddenGroups.includes(g.id)?'':'checked'}><strong>${esc(g.name)}</strong><small>${g.fixtures.length}</small></label>`).join('')}</div>${v.hiddenFixtures.length?`<button class="ghost-button" id="layersShowFixtures">Show ${v.hiddenFixtures.length} individually hidden</button>`:''}`);
 $$('[data-layer]').forEach(c=>c.onchange=async()=>{await quiet(command('visualizer.hide',{groups:[c.dataset.layer],hidden:!c.checked}));layersDialog()});
 if($('#layersShowFixtures'))$('#layersShowFixtures').onclick=async()=>{await quiet(command('visualizer.hide',{fixtures:v.hiddenFixtures,hidden:false}));layersDialog()};
}
$('#visLayers').onclick=layersDialog;
$$('[data-view]').forEach(b=>b.onclick=()=>{if(!stage)return;stage.setView(b.dataset.view);$$('[data-view]').forEach(x=>x.classList.toggle('active',x===b));paint(runtime)});
$('#ledButton').onclick=()=>{ledOpen=!ledOpen;drawLedTray()};
$('#tapButton').onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();quiet(command('tempo.tap',{}))};
// Right-click the tap button for half / double / back to each cue's tempo (the ½ ×2 buttons hide on laptop widths).
$('#tapButton').oncontextmenu=e=>{e.preventDefault();const live=!!runtime?.tempo?.bpm,item=(t,ic,label,dis=false)=>`<button role="menuitem" data-ctx="${t}" ${dis?'disabled':''}><span data-icon="${ic}"></span>${label}</button>`;$('#ctxMenu').innerHTML='<div class="ctx-title">Tempo</div>'+item('half','speed','Half time ½')+item('double','speed','Double time ×2')+item('reset','restore','Back to each cue’s own tempo',!live);showCtxMenu(e.clientX,e.clientY);$$('#ctxMenu [data-ctx]').forEach(b=>b.onclick=()=>{closeMenu();const t=b.dataset.ctx;quiet(command(t==='reset'?'tempo.set':'tempo.scale',t==='reset'?{}:{factor:t==='half'?.5:2}))})};
$$('[data-tempo]').forEach(b=>b.onclick=()=>quiet(command(b.dataset.tempo==='reset'?'tempo.set':'tempo.scale',b.dataset.tempo==='reset'?{}:{factor:b.dataset.tempo==='half'?.5:2})));
$('#groupPills').addEventListener('wheel',e=>{const el=e.currentTarget;if(Math.abs(e.deltaY)>Math.abs(e.deltaX)&&el.scrollWidth>el.clientWidth){el.scrollLeft+=e.deltaY;e.preventDefault()}},{passive:false});
$('#pillToggle').onclick=()=>{drawerOpen=!drawerOpen;store.set('pillDrawer',drawerOpen?'open':'closed');applyDrawer()};
$('#cloudButton').onclick=()=>cloudSync();$('#firebaseButton').onclick=()=>firebaseSync();$('#cloudHintGo').onclick=()=>cloudSync();$('#cloudHintClose').onclick=()=>{const c=runtime?.cloud;cloudHintDismissed=(c?.newer?.modified??'')+c?.state;$('#cloudHint').hidden=true};
$('#outputButton').onclick=armDialog;$('#outputHintArm').onclick=armDialog;$('#outputHintClose').onclick=()=>{outputHintDismissed=true;$('#outputHint').hidden=true};
$('#menuButton').onclick=e=>{e.stopPropagation();const open=$('#menu').hidden;$('#menu').hidden=!open;$('#menuButton').setAttribute('aria-expanded',String(open))};
document.addEventListener('click',e=>{if(!e.target.closest('#ctxMenu'))closeMenu();if(!$('#masterPop').hidden&&!e.target.closest('#masterPop,[data-master-edit]'))closeMasterPop();if(learning&&!e.target.closest('[data-master-key],#mpKey')){learning=null;drawMasters()}if(!$('#menu').hidden&&!e.target.closest('.menu-wrap')){$('#menu').hidden=true;$('#menuButton').setAttribute('aria-expanded','false')}});
$$('[data-menu]').forEach(b=>b.onclick=()=>{$('#menu').hidden=true;({preshow:preshowDialog,agent:agentHelp,connection,settings:settingsDialog,patch:patchSheet,network:networkSheet,plugins:openPluginsPage,export:()=>window.open('/api/show'),import:importDialog,save:saveShow,saveAs:saveAsDialog,open:openDialog,help:helpDialog,update:updatesDialog,messages:messagesDialog,shortcuts:shortcutSheet,undo:showUndo})[b.dataset.menu]()});
$('#closeDialog').onclick=()=>$('#dialog').close();// A closed dialog gives focus back: a text field left focused inside it would otherwise swallow every desk key.
$('#dialog').addEventListener('close',()=>{deskLearning=null;if($('#dialog').contains(document.activeElement))document.activeElement.blur()});$('#dialog').onclick=e=>{if(e.target===$('#dialog'))$('#dialog').close()};
// Keys: Space GO, Backspace back, Esc cancels, ← → page the masters, digits + Enter go to a cue by number, ? lists every
// key. Clear, Highlight, Blackout, Tap and every master key come from show.masters (desk shortcuts default to C, Shift+H,
// B, T). A held master key flashes until it is let go. Keys are ignored only while typing in a text field or while a
// dialog is open: a slider or checkbox that still has focus does not swallow them. Holding a key never repeats an action.
let gotoText='',gotoTimer=null;
function setGoto(t){gotoText=t;clearTimeout(gotoTimer);const el=$('#gotoHud');if(el){el.hidden=!t;if(t){const p=page(),e=entryByNumber(p,t);const fx=fixture(t);el.innerHTML=`<small>Go to cue</small><strong>${esc(t)}</strong><span>${e?esc(entryName(e)):p?'No cue '+esc(t)+' on '+esc(p.name):'No page chosen'}</span><kbd>Enter</kbd>${fx?`<span>Fixture ${esc(fx.name)}</span><kbd>⇧ Enter</kbd>`:''}`}}if(t)gotoTimer=setTimeout(()=>setGoto(''),5000)}
// Digits then Shift+Enter select that fixture by its number (operator 2026-12-14), like typing it on a Hog.
function selectByNumber(){const n=gotoText;setGoto('');if(!fixture(n))return toast(`There is no fixture ${n}.`,'error');applySelection([n],group);quiet(command('selection.set',{ids:[n]}));drawGroupGrid()}
function runGoto(){const e=entryByNumber(page(),gotoText),n=gotoText;setGoto('');if(e)go(e.id);else toast(`There is no cue ${n} on this page.`,'error')}
document.addEventListener('keydown',e=>{
 // macOS stops sending keyup for other keys while ⌘ is down, so a flash held into a ⌘ shortcut would stick.
 if(e.key==='Meta'){releaseAllMasters();return}
 // Focus left on a field inside a closed dialog (browsers do not always hand it back) must not swallow the desk keys.
 if(!$('#dialog').open){deskLearning=null;if($('#dialog').contains(document.activeElement))document.activeElement.blur()}
 if(controllerViewer.open())return;
 if(learning){e.preventDefault();learnKey(e);return}
 if(deskLearning){e.preventDefault();learnDeskKey(e);return}
 if(e.metaKey&&!e.altKey&&!e.ctrlKey&&(e.code==='KeyS'||e.code==='KeyO')){e.preventDefault();if($('#dialog').open||!show)return;if(e.code==='KeyO')openDialog();else if(e.shiftKey)saveAsDialog();else saveShow();return}
 if(isTyping(document.activeElement)||$('#dialog').open||document.activeElement.id==='joystick')return;
 if(e.metaKey&&!e.altKey&&!e.ctrlKey&&e.code==='KeyZ'){e.preventDefault();if(!e.repeat)(e.shiftKey?showUndo:programmerUndo)();return}
 const onRange=document.activeElement?.type==='range';
 if(runtime?.find?.active&&!onRange&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){e.preventDefault();findStep(e.key==='ArrowLeft'?'back':'next');return}
 if(e.key==='Escape'&&gotoText){setGoto('');return}
 if(e.key==='Escape'&&runtime?.find?.active&&$('#masterPop').hidden){quiet(command('find.stop'));return}
 if(e.key==='Escape'){if(!$('#masterPop').hidden)closeMasterPop();else if(!$('#ctxMenu').hidden){closeMenu()}else if(runtime?.preview){stopPreview()}else if(aligning){cancelAlignment();drawSide()}else if(!$('#menu').hidden)$('#menu').hidden=true;else if(ledOpen){ledOpen=false;drawLedTray()}else if(selected.length){applySelection([]);quiet(command('selection.set',{ids:[]}))}return}
 if(e.key==='Enter'&&gotoText){e.preventDefault();if(e.shiftKey)selectByNumber();else runGoto();return}
 if(e.code==='Space'){e.preventDefault();if(e.repeat)return;if(e.shiftKey&&runtime?.blind?.enabled)goLive();else $('#goButton').click()}
 else if(e.key==='Backspace'){e.preventDefault();if(gotoText)setGoto(gotoText.slice(0,-1));else if(!e.repeat)$('#backButton').click()}
 else if((e.key==='ArrowLeft'||e.key==='ArrowRight')&&!onRange&&paneShown()==='masters'){e.preventDefault();pageBank(e.key==='ArrowLeft'?-1:1)}
 else{const k=keyOf(e),desk=show?.masters?.desk;if(!k||!desk)return;
  if(k===desk.clear||k===desk.highlight||k===desk.blackout){e.preventDefault();if(!e.repeat)$(k===desk.clear?'#releaseButton':k===desk.highlight?'#highlightButton':'#blackout').click()}
  else if(k===desk.tap){e.preventDefault();if(!e.repeat)quiet(command('tempo.tap',{}))}
  else if(desk.tap&&k==='shift+'+desk.tap&&!slots().some(x=>x.key===k)){e.preventDefault();quiet(command('tempo.set',{}).then(()=>toast('Back to each cue\'s own tempo.')))}
  else if(desk.stop&&k===desk.stop){e.preventDefault();if(!e.repeat)$('#stopButton').click()}
  else{const m=slots().find(x=>x.key===k);
   if(!m){
    // Shift + a master's key switches its sound trigger, unless that combination is bound to something itself.
    const base=k.startsWith('shift+')&&slots().find(x=>x.key===k.slice(6)&&x.sound);if(base){e.preventDefault();if(!e.repeat)toggleSound(base.id);return}
    if(/^\d$/.test(k)){e.preventDefault();if(!e.repeat)setGoto((gotoText+k).slice(-4));return}
    if(e.key==='?'){e.preventDefault();shortcutSheet()}
    return}
   e.preventDefault();if(e.repeat)return;
   if(!m.cue)return toast(`${keyLabel(k)} is master ${slotIndex(m.id)+1}, which has no cue yet. Click it to choose one.`);heldKeys.set(e.code,m.id);pressMaster(m.id)}}
});
// The shortcut sheet (? or ☰ → Keyboard shortcuts): every key, the masters' included, read from the show.
function shortcutSheet(){
 const rows=shortcutRows(show?.masters,keyLabel,m=>slotName(m)),groups=[...new Set(rows.map(r=>r.group))];
 dialog('Keyboard shortcuts',`<div class="shortcut-sheet">${groups.map(g=>`<section><h3>${esc(g)}</h3>${rows.filter(r=>r.group===g).map(r=>`<div class="sc-row"><span class="sc-keys">${r.keys.map(k=>k==='…'?'<i>…</i>':`<kbd>${esc(k)}</kbd>`).join('')}</span><span>${esc(r.action)}</span></div>`).join('')}</section>`).join('')}</div><p class="hint">Change a master's key by clicking the key on its slot. Keys are ignored while you type in a field or a dialog is open.</p>`);$('#dialog').classList.add('wide');
}
// Tooltips name the key that does the same thing (desk keys can be changed, so they are read from the show).
function paintShortcutTitles(){
 const d=show?.masters?.desk??{},k=x=>x?` (${keyLabel(x)})`:'';
 $('#highlightButton').title=`Highlight${k(d.highlight)}: selected fixtures go full, open white, open beam`;
 $('#blackout').title=`Blackout${k(d.blackout)}: every light off, positions held. Press again to bring them back`;
 $('#releaseButton').dataset.key=k(d.clear);
}
// The message log: every toast this session (errors in red) and the engine's own recent events.
function messagesDialog(){
 seenErrors=messages.errors();paintMessages();const rows=messages.list(),logs=(runtime?.logs??[]).slice(0,40),t=at=>new Date(at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'});
 dialog('Messages',`<p class="hint">${rows.length?'What the desk told you this session, newest first. Errors are red.':'Nothing yet. Every message the desk shows lands here, so one that flashed by can still be read.'}</p>${rows.length?`<div class="msg-list">${rows.map(r=>`<div class="msg-row ${r.kind}"><time>${t(r.at)}</time><span>${esc(r.text)}${r.count>1?` <b>×${r.count}</b>`:''}</span></div>`).join('')}</div>`:''}${logs.length?`<details class="more"><summary>${icon('list')}Engine events</summary><pre class="msg-pre">${logs.map(l=>esc(String(l.at).slice(11,19)+' '+l.message)).join('\n')}</pre></details>`:''}${rows.length?'<div class="dialog-actions"><button class="ghost-button" id="msgClear">Clear the list</button></div>':''}`);
 if($('#msgClear'))$('#msgClear').onclick=()=>{messages.clear();paintMessages();messagesDialog()};
}
document.addEventListener('keyup',e=>{const id=heldKeys.get(e.code);if(id){heldKeys.delete(e.code);releaseMaster(id)}});
addEventListener('blur',releaseAllMasters);document.addEventListener('visibilitychange',()=>{if(document.hidden)releaseAllMasters()});
async function start(){
 fillIcons();document.body.dataset.mode=mode;$$('.mode-switch [data-mode]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.mode===mode)));
 try{({token,build,desk:deskBuild}=await fetch('/api/session').then(r=>r.json()));schema=await fetch('/api/schema').then(r=>r.json());await refresh();
  assistant=mountAssistant({command,esc,icon,fillIcons,toast,store});
  stage=new Stage($('#viewport'),show.fixtures,selectFixture);stage.select(selected);syncLedWall();stage.update(runtime.frames);applyStageView();
  $$('[data-stage-view]').forEach(b=>b.onclick=()=>{if(b.dataset.stageView==='stage'&&visOut()){visWin.focus();return toast('The visualizer is in its own window. Use the dock button to bring it back.')}stageView=b.dataset.stageView;store.set('stageView',stageView);applyStageView()});
  $('#popoutButton').onclick=popOutVisualizer;
  // Desktop app: look for a newer release a few seconds after start and every six hours. Nothing installs by itself.
  if(shell){$('[data-menu=update]').hidden=false;setTimeout(()=>checkUpdate(),5000);setInterval(()=>checkUpdate(),6*3600e3)}
  let streamed=null;const events=new EventSource('/api/events?delta=1');events.onopen=async()=>{try{const s=await fetch('/api/session').then(r=>r.json());if(s.build&&s.build!==build)return location.reload();token=s.token;selectionRevision=0;await refresh()}catch(e){toast('Engine reconnect failed: '+e.message)}};events.onmessage=e=>{try{streamed=mergeRuntime(streamed,JSON.parse(e.data));paint(streamed)}catch(err){console.error('Desk frame failed',err)}};events.onerror=()=>{controllerViewer.paint({});engineReady=false;$('#engineStatus').innerHTML='<i class="off"></i>Engine offline'};
 }catch(e){engineReady=false;$('#engineStatus').innerHTML='<i class="off"></i>Engine offline';
  // Started before the engine was up: try again until it answers (the 3D stage is only made once).
  if(!stage){toast('Waiting for the engine… '+e.message,'error');setTimeout(start,3000)}else toast('Could not connect to the engine: '+e.message,'error')}
}
start();
