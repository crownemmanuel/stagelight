// Quick cues (docs/QUICK-CUES.md): the toggle tiles of the Simple show view, laid out like the APC40 clip grid (eight to a
// row, pad 1 top-left). Every press is quick.trigger, the command MCP, OSC triggers and the APC40 pads use too; editing is
// quick.save / quick.delete. Nothing here is saved in the browser: the tiles are read back from the show and runtime.
import {quickColor} from './pad-colors.js';
import {uid} from './ids.js';

const PAD_MODES=[['auto','Quick cues (while there are any)'],['quick','Quick cues'],['masters','Masters']];

export function createQuickCues({$,$$,esc,command,quiet,toast,dialog,confirmDialog,getShow,getRuntime,fillIcons}){
 let queue=Promise.resolve(),paintKey='';const pointers=new Map();
 const list=()=>getShow()?.quickCues??[];
 const cueName=id=>getShow()?.cues.find(c=>c.id===id)?.name??id;
 const nameOf=q=>q.name??cueName(q.cue);
 // Presses go out one after another, so a quick tap's let-go never overtakes its press.
 const send=(id,down)=>{queue=queue.then(()=>command('quick.trigger',{id,down},{timeout:3000})).catch(()=>{});return queue};
 const letGo=e=>{const id=pointers.get(e.pointerId);if(id===undefined)return;pointers.delete(e.pointerId);send(id,false)};
 addEventListener('pointerup',letGo,true);addEventListener('pointercancel',letGo,true);
 addEventListener('blur',()=>{for(const [p,id] of [...pointers]){pointers.delete(p);send(id,false)}});

 function padMode(){return getShow()?.controllers?.find(c=>c.id==='apc40mk2')?.pads??'auto'}
 function draw(){
  const el=$('#quickPanel'),show=getShow();if(!el||!show)return;
  const byPad=new Map(list().map(q=>[q.pad,q])),last=Math.max(0,...list().map(q=>q.pad)),rows=Math.min(5,Math.max(2,Math.ceil(last/8)+(last<40?1:0)));
  const tiles=Array.from({length:rows*8},(_,i)=>{const pad=i+1,q=byPad.get(pad);
   if(!q)return `<button class="qc-empty" data-quick-add="${pad}" title="Add a quick cue on pad ${pad}" aria-label="Add a quick cue on pad ${pad}">+</button>`;
   return `<button class="qc-tile${q.action==='flash'?' flash':''}" data-quick="${esc(q.id)}" style="--c:${esc(quickColor(q))}" title="${esc(nameOf(q))} · ${q.action==='flash'?'on while held':'tap on, tap off'} · right-click to edit"><strong>${esc(nameOf(q))}</strong><span class="qc-foot"><small>Pad ${pad}</small><b class="qc-state">${q.action==='flash'?'HOLD':'OFF'}</b></span></button>`});
  el.innerHTML=`<div class="qc-head"><h2>Quick cues</h2><span class="hint">Tap to switch on, tap again to switch off · ⚡ only while held · right-click a tile to change it</span>
   <label class="qc-pads" title="What the APC40's 40 clip pads fire. Each tile sits on the pad in the same place, in the same colour: dim when off, full when on."><span>APC40 pads</span><select id="qcPads">${PAD_MODES.map(([v,l])=>`<option value="${v}" ${padMode()===v?'selected':''}>${l}</option>`).join('')}</select></label></div>
   ${list().length?'':`<p class="qc-intro">Quick cues are things you switch on and off during a programmed show: fog, house lights, a special. Press + to put a library cue on a tile. Each tile is also the APC40 pad in the same place, lit in its colour.</p>`}
   <div class="qc-grid">${tiles.join('')}</div>`;
  fillIcons?.(el);paintKey='';bind(el);paint(getRuntime());
 }
 function bind(el){
  for(const b of el.querySelectorAll('[data-quick]')){const id=b.dataset.quick;
   b.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();pointers.set(e.pointerId,id);send(id,true)};
   b.onkeydown=e=>{if((e.key===' '||e.key==='Enter')&&!e.repeat){e.preventDefault();e.stopPropagation();send(id,true)}};
   b.onkeyup=e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();e.stopPropagation();send(id,false)}};
   b.oncontextmenu=e=>{e.preventDefault();edit(list().find(q=>q.id===id))}}
  for(const b of el.querySelectorAll('[data-quick-add]'))b.onclick=()=>edit(null,+b.dataset.quickAdd);
  const pads=el.querySelector('#qcPads');if(pads)pads.onchange=()=>quiet(command('controller.save',{id:'apc40mk2',pads:pads.value}).then(()=>toast(pads.value==='masters'?'The APC40 pads fire the masters again.':'The APC40 pads fire the quick cues.')));
 }
 function paint(r){
  if(!r)return;const q=r.quick??{on:[],held:[]},key=JSON.stringify(q)+'|'+list().length;if(key===paintKey)return;paintKey=key;
  const on=new Set(q.on),held=new Set(q.held);
  for(const b of $$('[data-quick]')){const id=b.dataset.quick,flash=b.classList.contains('flash'),lit=on.has(id);b.classList.toggle('on',lit);b.classList.toggle('held',held.has(id));b.setAttribute('aria-pressed',String(lit));
   const st=b.querySelector('.qc-state');if(st)st.textContent=flash?(lit?'ON':'HOLD'):lit?'ON':'OFF'}
 }
 // One dialog adds and changes a quick cue: which library cue, its name, toggle or flash, fade, pad and colour.
 function edit(q,pad){
  const show=getShow();if(!show)return;if(!show.cues.length)return toast('There are no cues in the library yet: record or build one first.');
  const cues=[...show.cues].sort((a,b)=>a.name.localeCompare(b.name)),auto=!q?.color,p=q?.pad??pad??1,color=q?quickColor(q):quickColor({pad:p});
  dialog(q?`Quick cue · ${nameOf(q)}`:`New quick cue · pad ${p}`,`<div class="qc-form">
   <label class="field-label">Cue</label><select id="qcCue">${cues.map(c=>`<option value="${esc(c.id)}" ${c.id===q?.cue?'selected':''}>${esc(c.name)}</option>`).join('')}</select>
   <label class="field-label">Name on the tile</label><input id="qcName" maxlength="40" value="${esc(q?.name??'')}" placeholder="The cue's name">
   <label class="field-label">When pressed</label><select id="qcAction"><option value="toggle" ${q?.action!=='flash'?'selected':''}>Toggle: tap on, tap again off</option><option value="flash" ${q?.action==='flash'?'selected':''}>Flash: on only while held</option></select>
   <div class="qc-form-row"><label><span class="field-label">Fade in and out (s)</span><input id="qcFade" type="number" min="0" max="60" step="0.5" value="${q?.fade??0}"></label><label><span class="field-label">Pad (1–40)</span><input id="qcPad" type="number" min="1" max="40" step="1" value="${p}"></label></div>
   <label class="field-label">Colour</label><div class="qc-form-row"><label class="check-row"><input type="checkbox" id="qcAuto" ${auto?'checked':''}> Automatic (spread out by pad)</label><input type="color" id="qcColor" value="${esc(color)}" ${auto?'disabled':''}></div>
   <p class="hint">The APC40 pad in the same place shows this colour: dim when off, full when on.</p>
   <div class="dialog-actions">${q?'<button class="ghost-button danger" id="qcDelete">Delete</button>':''}<button class="ghost-button" id="qcCancel">Cancel</button><button class="primary" id="qcSave">${q?'Save':'Add quick cue'}</button></div></div>`);
  const padInput=$('#qcPad'),autoBox=$('#qcAuto'),colorInput=$('#qcColor');
  autoBox.onchange=()=>{colorInput.disabled=autoBox.checked;if(autoBox.checked)colorInput.value=quickColor({pad:+padInput.value||1})};
  padInput.oninput=()=>{if(autoBox.checked)colorInput.value=quickColor({pad:Math.min(40,Math.max(1,+padInput.value||1))})};
  $('#qcCancel').onclick=()=>$('#dialog').close();
  if($('#qcDelete'))$('#qcDelete').onclick=()=>confirmDialog(`Delete “${nameOf(q)}”?`,'The tile goes; its cue stays in the library and keeps running if it is on.','Delete quick cue',()=>command('quick.delete',{id:q.id}));
  $('#qcSave').onclick=async()=>{
   const padN=Math.round(+padInput.value),fade=+$('#qcFade').value,name=$('#qcName').value.trim();
   if(!(padN>=1&&padN<=40))return toast('Pick a pad from 1 to 40.');if(!(fade>=0&&fade<=60))return toast('The fade is 0 to 60 seconds.');
   const next={id:q?.id??uid('quick'),cue:$('#qcCue').value,action:$('#qcAction').value,pad:padN,...(name?{name}:{}),...(fade?{fade}:{}),...(autoBox.checked?{}:{color:colorInput.value.toLowerCase()})};
   try{await command('quick.save',{quick:next});$('#dialog').close();toast(q?'Quick cue saved.':`“${name||cueName(next.cue)}” is on pad ${padN}.`)}catch{}
  };
 }
 return {draw,paint};
}
