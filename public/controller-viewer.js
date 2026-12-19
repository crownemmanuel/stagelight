import {labelDeviceKnobs} from './controller-labels.js';
// Keep the toolbar view independent of the temporary hardware override.
export function createControllerViewer({command,esc,getShow}){
 const win=document.createElement('dialog');
 win.id='controllerMap';win.setAttribute('aria-label','Controller assignments');
 win.innerHTML=`<div class="cm-head"><button data-cm-view="apc">APC40 mkII</button><button data-cm-view="joystick">Joystick</button>
  <span></span><button data-cm-layer>Shift</button><button data-cm-close aria-label="Close">×</button></div>
  <div class="cm-body"></div><div class="cm-info"></div>
  <div class="cm-foot">— Unassigned <span>Hold Bank for APC40 · Shift + Bank for joystick</span></div>`;
 document.body.append(win);
 const body=win.querySelector('.cm-body'),info=win.querySelector('.cm-info'),layer=win.querySelector('[data-cm-layer]');
 let pinned=false,tab='apc',held=null,dismissed=false,shift=false,key='',data,request=0;
 const device=()=>held||tab;
 const binding=c=>!held&&shift&&c.shift||c.normal;
 const close=()=>{
  if(held){dismissed=true;held=null}else pinned=false;
  sync();
 };
 win.oncancel=e=>{e.preventDefault();close()};
 win.querySelector('[data-cm-close]').onclick=close;
 document.querySelector('#controllerView').onclick=()=>{pinned=true;sync()};
 layer.onclick=()=>{shift=!shift;draw()};
 for(const b of win.querySelectorAll('[data-cm-view]'))b.onclick=()=>{tab=b.dataset.cmView;draw()};
 function sync(){
  if(!held&&!pinned){win.close();request++;data=null;return}
  if(!win.open)win.showModal();
  draw();
  if(!data)read();
 }
 async function read(){
  const seq=++request;
  try{
   const result=await command('modules.status',{viewer:true},{timeout:4000});
   if(seq!==request)return;
   if(!result.viewer)throw Error('Controller maps require an updated engine.');
   // Also support a desk reload while an older engine is still running.
   labelDeviceKnobs(getShow?.(),result.viewer.apc);
   data=result;draw();
  }catch(e){if(seq===request)body.textContent=e.message}
 }
 function inspect(el){
  const c=data?.viewer[device()].find(x=>x.id===el.dataset.control);
  if(!c)return;
  const a=binding(c);
  info.textContent=[c.label,a.text,a.detail,c.shift?'Shift · '+c.shift.text:''].filter(Boolean).join('   /   ');
 }
 for(const event of ['focusin','pointerover','click'])body.addEventListener(event,e=>{
  const el=e.target.closest('[data-control]');if(el)inspect(el);
 });
 function draw(){
  const apc=device()==='apc';
  for(const b of win.querySelectorAll('[data-cm-view]')){
   b.disabled=!!held;b.setAttribute('aria-pressed',String(b.dataset.cmView===device()));
  }
  layer.hidden=!apc||!!held;layer.setAttribute('aria-pressed',String(shift));
  const status=win.querySelector('.cm-head span');
  info.textContent='Point to a control or select it to see its assignment.';
  if(!data){body.textContent='Reading assignments…';status.textContent='';return}
  const v=data.viewer,mod=apc?data.midi:data.joystick;
  const online=apc?mod.controller:mod.connected?.length;
  status.textContent=(apc?v.pads+' · Bank '+(v.bank+1):'Extreme 3D Pro')+' · '+(!mod.enabled?'Off':online?'Connected':'Disconnected');
  function keycap(c,style=''){
   const a=binding(c),color=/^#[0-9a-f]{6}$/i.test(a.color)?a.color:'#73e6d4';
   const name=[c.label,a.text,a.detail].filter(Boolean).join(' · ');
   return `<button data-control="${c.id}" class="cm-key ${c.kind||'joy'} ${a.empty?'empty':''} ${c.shift?'alternate':''}" style="${style};--ink:${color}" aria-label="${esc(name)}" title="${esc(name)}">
    <i></i><b>${apc?c.id.startsWith('pad-')?c.id.slice(4):'':/^\d/.test(c.id)?c.id:c.label}</b><span>${a.empty?'—':esc(a.text)}</span></button>`;
  }
  if(apc){
   body.innerHTML='<div class="cm-board">'+v.apc.map(c=>keycap(c,`left:${c.x/1.12}%;top:${c.y/.74}%;width:${c.w/1.12}%;height:${c.h/.74}%`)).join('')+'</div>';
  }else{
   const cap=id=>keycap(v.joystick.find(c=>c.id===String(id)));
   body.innerHTML=`<div class="cm-stick">
    <div class="cm-grip"><div>${cap(5)}${cap(3)}</div>${cap('hat')}<div>${cap(6)}${cap(4)}</div></div>
    <div class="cm-shaft">${cap('stick')}${cap('twist')}</div>
    <div class="cm-trigger">Trigger${cap(1)}</div><div class="cm-thumb">Thumb${cap(2)}</div>
    <div class="cm-base"><div>${[8,10,12,7,9,11].map(cap).join('')}</div>${cap('dial')}</div>
   </div>`;
  }
 }
 return {open:()=>win.open,paint(r){
  const peek=r.controller?.viewer??null;
  if(!peek)dismissed=false;
  const next=dismissed?null:peek;
  if(!pinned&&!held&&!next)return;
  const stamp=[r.revision,r.controller?.bank,r.joystick?.name].join('/');
  const changed=key!==stamp;key=stamp;
  if(held!==next){held=next;if(changed)data=null;sync()}
  else if(changed&&win.open)read();
 }};
}
