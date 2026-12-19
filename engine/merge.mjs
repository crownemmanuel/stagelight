// Three-way merge of two shows (docs/CLOUD-SYNC.md): base is the version both computers last agreed on (the last sync),
// mine is this Mac's show, theirs the one in the cloud. Lists of items with an id (fixtures, groups, cues, pages, scenes,
// palettes, positions, presets, triggers, master slots…) merge item by item; settings blocks merge field by field.
// A change on one side is taken; the same change on both sides is taken once; different changes to the same item or
// field are a conflict the operator settles with "mine" or "theirs". Nothing is ever merged inside a plain list
// (a cue's look, a group's fixtures): such a list is one value.
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const byId=a=>Array.isArray(a)&&a.length>0&&a.every(x=>plain(x)&&(typeof x.id==='string'||typeof x.id==='number'));
const idList=(...xs)=>xs.some(x=>x!==undefined)&&xs.every(x=>x===undefined||(Array.isArray(x)&&(x.length===0||byId(x))))&&xs.some(byId);
export function same(a,b){
 if(a===b)return true;if(typeof a!==typeof b||a===null||b===null||typeof a!=='object')return false;
 if(Array.isArray(a)!==Array.isArray(b))return false;
 if(Array.isArray(a))return a.length===b.length&&a.every((x,i)=>same(x,b[i]));
 const ka=Object.keys(a).filter(k=>a[k]!==undefined),kb=Object.keys(b).filter(k=>b[k]!==undefined);
 return ka.length===kb.length&&ka.every(k=>same(a[k],b[k]));
}
const KIND={fixtures:'Fixture',groups:'Group',cues:'Cue',pages:'Page',pageGroups:'Page group',scenes:'Scene',palettes:'Palette',points:'Position',presets:'Effect',effects:'Effect',beamPresets:'Beam look',triggers:'Trigger',targets:'Target',zones:'Zone',media:'Media',slots:'Master',controllers:'Controller',limits:'Limit',audioInputs:'Input name'};
const TOP={playback:'Playback settings',stage:'Stage',visualizer:'Visualizer',ledWall:'LED wall',masters:'Masters',name:'Show name',parked:'Parked fixtures',modules:'Modules'};
// "Cue “Verse 1” · duration": readable labels for the change list and the conflict picker.
function label(path,items){
 const parts=[];for(let i=0;i<path.length;i++){const p=path[i],item=items[i];
  if(item){const n=item.name??item.label;parts.push(`${KIND[path[i-1]]??'Item'} “${n&&n!==item.id?n:item.id}”${n&&n!==item.id?` (${item.id})`:''}`)}
  else if(!(i+1<path.length&&items[i+1]))parts.push(i===0?TOP[p]??p:p)}
 return parts.join(' · ');
}
const value=v=>v===undefined?'removed':Array.isArray(v)?`${v.length} entr${v.length===1?'y':'ies'}`:plain(v)?'changed':typeof v==='string'?`“${v.slice(0,60)}”`:String(v);
// What differs, in a few words: "duration 12, look 3 entries" for an item, the value itself for a setting.
const describe=(v,other)=>{if(!plain(v)||!plain(other))return value(v);const keys=[...new Set([...Object.keys(v),...Object.keys(other)])].filter(k=>!same(v[k],other[k]));
 return keys.length?keys.slice(0,3).map(k=>`${k} ${value(v[k])}`).join(', ')+(keys.length>3?` +${keys.length-3} more`:''):'changed'};
// resolve: {key: 'mine'|'theirs'} for conflicts already settled, all: 'mine'|'theirs' for every conflict. skip: top-level
// keys that are this Mac's own (show.settings: network, adapter) and always kept from mine.
export function mergeShows(base,mine,theirs,{resolve={},all=null,skip=['settings']}={}){
 const conflicts=[],changes={mine:[],theirs:[]};
 const note=(side,path,items,b,v)=>{if(changes[side].length<200)changes[side].push(label(path,items)+(v===undefined?' removed':b===undefined?' added':''))};
 const walk=(b,l,r,path,items)=>{
  if(same(l,r))return l;
  if(same(l,b)){note('theirs',path,items,b,r);return r}
  if(same(r,b)){note('mine',path,items,b,l);return l}
  if(plain(l)&&plain(r)){const out={},keys=[...new Set([...Object.keys(l),...Object.keys(r),...Object.keys(plain(b)?b:{})])];
   for(const k of keys){if(path.length===0&&skip.includes(k)){if(l[k]!==undefined)out[k]=l[k];continue}const v=walk(plain(b)?b[k]:undefined,l[k],r[k],[...path,k],[...items,null]);if(v!==undefined)out[k]=v}return out}
  if(idList(b,l,r)){const bm=new Map((b??[]).map(x=>[String(x.id),x])),lm=new Map((l??[]).map(x=>[String(x.id),x])),rm=new Map((r??[]).map(x=>[String(x.id),x]));
   const merged=new Map();for(const id of new Set([...lm.keys(),...rm.keys(),...bm.keys()])){const li=lm.get(id),ri=rm.get(id),bi=bm.get(id),item=li??ri??bi;
    const v=decide(bi,li,ri,[...path,id],[...items,item]);if(v!==undefined)merged.set(id,v)}
   // Mine's order, with items only theirs has slotted in after the item that comes before them in theirs.
   const order=[...(l??[]).map(x=>String(x.id))].filter(id=>merged.has(id));
   (r??[]).forEach((x,i)=>{const id=String(x.id);if(!merged.has(id)||order.includes(id))return;let at=0;for(let j=i-1;j>=0;j--){const k=order.indexOf(String(r[j].id));if(k>=0){at=k+1;break}}order.splice(at,0,id)});
   return order.map(id=>merged.get(id))}
  return conflict(b,l,r,path,items);
 };
 // An item (a cue, group, page, master slot…) is one unit: changed differently on both sides, the operator keeps one
 // whole version. Mixing fields of two versions of a cue could make a cue neither computer had (and one that is not valid).
 const decide=(b,l,r,path,items)=>{
  if(same(l,r))return l;
  if(same(l,b)){note('theirs',path,items,b,r);return r}
  if(same(r,b)){note('mine',path,items,b,l);return l}
  return conflict(b,l,r,path,items);
 };
 const conflict=(b,l,r,path,items)=>{
  const key=path.join('/'),pick=resolve[key]??all;
  if(pick==='mine'||pick==='theirs'){note(pick,path,items,b,pick==='mine'?l:r);return pick==='mine'?l:r}
  conflicts.push({key,label:label(path,items),mine:describe(l,r),theirs:describe(r,l)});return l;
 };
 const merged=walk(base??{},mine,theirs,[],[]);
 return {merged,conflicts,changes};
}
