// Plugins page (docs/PLUGINS.md), opened from ☰ → Plugins or Settings → Plugins. Turn a plugin on, sign it in, see every
// device it reaches with its real state, and patch devices as switch fixtures into a group. Everything goes through the
// same commands agents use (plugin.enable / login / logout / devices / patch / switch), so the page only shows what the
// engine reports: a device's On / Off is what the device itself last said, never what was asked.
const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
const CLOUD={ok:'connected','connecting':'connecting…','signed-out':'signed out',unreachable:'cannot reach the internet',error:'error'};
const REACH={local:'On this network','local+cloud':'On this network + cloud',cloud:'Through the cloud','cloud-offline':'Offline in the cloud',unreachable:'Not reachable','not found':'Not found','plugin off':'Plugin off'};
const slug=t=>t.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,40)||'switches';

export async function openPlugins(ctx){
 const {dialog,command,toast,esc,icon,fillIcons,getShow,back}=ctx;const picked=new Set();let timer=null,signing=null,lastKey='';const typed={};
 dialog('Plugins',`<p class="hint">Plugins add devices that are not on DMX, such as smart plugs for fans and practicals. Patched devices become switch fixtures: put them in groups, switch them from the programmer, and save them in cues like any light. They follow the show while output is on.</p><div id="pluginsBody"><p class="hint">Loading…</p></div>${back?'<div class="dialog-actions"><button class="ghost-button" id="pluginsBack">Back to Settings</button></div>':''}`);
 if(back)$('#pluginsBack').onclick=back;
 const typing=()=>{const a=document.activeElement;return a&&$('#pluginsBody')?.contains(a)&&/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)};
 const dot=d=>d.online===false?'offline':d.on===true?'on':d.on===false?'off':'unknown';
 const stateText=d=>d.online===false?'Offline':d.on===true?'On':d.on===false?'Off':'Unknown';
 function deviceRow(d,groups){
  const patched=!!d.fixture,s=dot(d);
  return `<div class="plugin-device ${patched?'patched':''}">${patched?'<span class="pd-check"></span>':`<label class="pd-check"><input type="checkbox" data-pick="${esc(d.id)}" ${picked.has(d.id)?'checked':''} aria-label="Pick ${esc(d.name)}"></label>`}
   <span class="sw-dot ${s}" title="${stateText(d)}"></span><div class="pd-name"><strong>${esc(d.name)}</strong><small>${esc([d.kindName??d.kind,d.model,d.strip?'on '+d.strip.name:null,REACH[d.reach]??d.reach].filter(Boolean).join(' · '))}${d.error?` · <span class="warn">${esc(d.error)}</span>`:''}</small></div>
   <span class="pd-state ${s}">${stateText(d)}</span>
   ${patched?`<span class="pd-fixture" title="Switch fixture">${icon('patch')}${esc(d.fixture)}${d.groups?.length?' · '+esc(d.groups.map(g=>groups.find(x=>x.id===g)?.name??g).join(', ')):''}</span><span class="pd-actions"><button class="chip-button" data-sw-on="${esc(d.fixture)}">On</button><button class="chip-button" data-sw-off="${esc(d.fixture)}">Off</button></span>`:'<span class="pd-fixture muted">Not patched</span><span class="pd-actions"></span>'}</div>`;
 }
 function accountHTML(p){
  const a=p.account,s=p.status??{};if(!a)return '';
  if(s.signedIn)return `<div class="plugin-account"><span>${icon('cloud')}${esc(a.title)}: signed in as <strong>${esc(s.account??'')}</strong> · cloud ${esc(CLOUD[s.cloud?.state]??s.cloud?.state??'')}</span><button class="ghost-button" data-logout="${esc(p.id)}">Sign out</button></div>${s.cloud?.error?`<p class="warning">${icon('warning')}${esc(s.cloud.error)}</p>`:''}`;
  return `<form class="plugin-login" data-login="${esc(p.id)}"><strong>${icon('cloud')}${esc(a.title)}</strong>${a.note?`<small>${esc(a.note)}</small>`:''}<div class="login-fields">${a.fields.map(f=>`<label class="mini"><span>${esc(f.label)}</span><input data-field="${esc(f.key)}" ${f.secret?'':`value="${esc(typed[p.id+'.'+f.key]??'')}"`} type="${f.type==='password'?'password':f.type==='email'?'email':'text'}" autocomplete="${f.type==='password'?'current-password':f.type==='email'?'username':'off'}" ${f.required?'required':''}></label>`).join('')}<button class="primary" type="submit" ${signing===p.id?'disabled':''}>${signing===p.id?'Signing in…':'Sign in'}</button></div>${s.cloud?.error?`<p class="warning">${icon('warning')}${esc(s.cloud.error)}</p>`:''}</form>`;
 }
 function pluginHTML(p,devices,groups){
  const s=p.status??{},mine=devices.filter(d=>d.plugin===p.id),free=mine.filter(d=>!d.fixture),plain=groups.filter(g=>!g.children?.length);
  const head=`<div class="module-row"><label class="switch"><input type="checkbox" data-plugin-enable="${esc(p.id)}" ${p.enabled?'checked':''}><span></span></label><div><strong>${icon('plug')}${esc(p.name)}</strong> <small>v${esc(p.version)}${p.builtIn?'':' · your plugin'}</small><small>${esc(p.description)}</small></div></div>`;
  if(!p.enabled)return `<section class="plugin-card">${head}${p.patched?`<p class="hint">${p.patched} switch fixture${p.patched===1?' uses':'es use'} it in this show.</p>`:''}</section>`;
  if(p.error||!p.running)return `<section class="plugin-card">${head}<p class="warning">${icon('warning')}${esc(p.error??'Starting…')}</p></section>`;
  const local=s.local?`<span class="badge ${s.local.state==='listening'?'ok':'warn'}">${icon('network')}${s.local.state==='listening'?`On this network · ${s.local.devices} found`:esc(s.local.error??'Local network unavailable')}</span>`:'';
  return `<section class="plugin-card">${head}<div class="plugin-status">${local}<span class="badge">${mine.length} device${mine.length===1?'':'s'} · ${p.patched} patched</span><button class="round-button small" data-refresh title="Look for devices again now" aria-label="Refresh devices" data-icon="restore"></button></div>${accountHTML(p)}
   <div class="plugin-devices">${mine.length?mine.map(d=>deviceRow(d,groups)).join(''):`<p class="hint">No devices found yet. ${s.signedIn===false&&p.account?'Sign in to list the devices in your account, or ':''}check that they are powered and on the same network as this computer.</p>`}</div>
   ${free.length?`<div class="plugin-patch"><button class="ghost-button" data-pick-all="${esc(p.id)}">Pick all unpatched</button><label class="mini"><span>Into group</span><select id="patchGroup"><option value="">No group</option>${plain.map(g=>`<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('')}<option value="__new">New group…</option></select></label><input id="patchGroupName" type="text" maxlength="60" placeholder="New group name, e.g. Fans" hidden><label class="check-row"><input type="checkbox" id="patchHold"> Keep on through blackout (fans)</label><button class="primary" data-patch="${esc(p.id)}">${icon('plus')}Patch ${picked.size?picked.size+' ':''}picked</button></div>`:''}</section>`;
 }
 async function draw(refresh=false){
  const el=$('#pluginsBody');if(!el)return;let data;try{data=await command('plugin.devices',{refresh})}catch{return}if(!$('#pluginsBody'))return;
  // Only rebuild when what the engine reports changed, so a click or a half-made pick is never thrown away by a poll.
  const key=JSON.stringify(data)+'|'+signing+'|'+picked.size+'|'+(getShow()?.groups??[]).map(g=>g.id+g.name).join();if(key===lastKey&&!refresh)return;lastKey=key;
  const show=getShow(),groups=show?.groups??[];const keepGroup=$('#patchGroup')?.value,keepName=$('#patchGroupName')?.value,keepHold=$('#patchHold')?.checked;
  for(const id of [...picked])if(!data.devices.some(d=>d.id===id&&!d.fixture))picked.delete(id);
  el.innerHTML=data.plugins.length?data.plugins.map(p=>pluginHTML(p,data.devices,groups)).join(''):'<p class="hint">No plugins are installed.</p>';
  fillIcons(el);if(keepGroup!==undefined&&$('#patchGroup')){$('#patchGroup').value=keepGroup;$('#patchGroupName').hidden=keepGroup!=='__new';$('#patchGroupName').value=keepName??'';$('#patchHold').checked=!!keepHold}
  wire(data);
 }
 function wire(data){
  $$('[data-plugin-enable]').forEach(c=>c.onchange=async()=>{try{await command('plugin.enable',{id:c.dataset.pluginEnable,enabled:c.checked});if(c.checked)setTimeout(()=>draw(),1200)}catch{}draw()});
  $$('[data-login]').forEach(f=>f.onsubmit=async e=>{e.preventDefault();const id=f.dataset.login,fields=Object.fromEntries([...f.querySelectorAll('[data-field]')].map(i=>[i.dataset.field,i.value]));for(const i of f.querySelectorAll('[data-field]:not([type=password])'))typed[id+'.'+i.dataset.field]=i.value;signing=id;draw();try{await command('plugin.login',{id,fields});toast('Signed in. Devices in the account are listed below.')}catch{}finally{signing=null;draw()}});
  $$('[data-logout]').forEach(b=>b.onclick=async()=>{try{await command('plugin.logout',{id:b.dataset.logout})}catch{}draw()});
  $$('[data-refresh]').forEach(b=>b.onclick=()=>{b.disabled=true;draw(true)});
  $$('[data-pick]').forEach(c=>c.onchange=()=>{c.checked?picked.add(c.dataset.pick):picked.delete(c.dataset.pick);const b=$('[data-patch]');if(b)b.lastChild.textContent=`Patch ${picked.size?picked.size+' ':''}picked`});
  $$('[data-pick-all]').forEach(b=>b.onclick=()=>{for(const d of data.devices)if(d.plugin===b.dataset.pickAll&&!d.fixture)picked.add(d.id);draw()});
  if($('#patchGroup'))$('#patchGroup').onchange=e=>{$('#patchGroupName').hidden=e.target.value!=='__new';if(e.target.value==='__new')$('#patchGroupName').focus()};
  $$('[data-patch]').forEach(b=>b.onclick=async()=>{
   if(!picked.size)return toast('Tick the devices to patch first.');const show=getShow(),sel=$('#patchGroup').value,hold=$('#patchHold').checked;let group,groupName;
   if(sel==='__new'){groupName=$('#patchGroupName').value.trim();if(!groupName)return toast('Name the new group first.');group=slug(groupName);let n=2;const base=group;while(show.groups.some(g=>g.id===group))group=`${base}-${n++}`}else if(sel)group=sel;
   try{const r=await command('plugin.patch',{plugin:b.dataset.patch,devices:[...picked].map(device=>({device,...(hold?{onBlackout:'hold'}:{})})),...(group?{group,...(groupName?{groupName}:{})}:{})});picked.clear();$('#patchGroup').value='';$('#patchGroupName').value='';$('#patchHold').checked=false;
    toast(`Patched ${r.created.fixtures.length} switch${r.created.fixtures.length===1?'':'es'} (${r.created.fixtures.join(', ')})${group?` into ${groupName??show.groups.find(g=>g.id===group)?.name??group}`:''}.`)}catch{}draw()});
  const sw=async(id,on,b)=>{b.disabled=true;try{const r=await command('plugin.switch',{ids:[id],on});const x=r.results[0];if(!x.confirmed)toast(`${x.name}: ${x.error??'did not confirm'}`,'error')}catch{}draw()};
  $$('[data-sw-on]').forEach(b=>b.onclick=()=>sw(b.dataset.swOn,true,b));$$('[data-sw-off]').forEach(b=>b.onclick=()=>sw(b.dataset.swOff,false,b));
 }
 await draw();
 // Live while the page is open: the state reported by each device, every 2.5 s, never over a field being typed in.
 timer=setInterval(()=>{if(!$('#dialog').open||!$('#pluginsBody')){clearInterval(timer);return}if(!typing()&&!signing)draw()},2500);
}
