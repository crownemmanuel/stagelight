// The Salvation desk's six device knobs. Match the saved target, never infer a
// palette or a fixture from the knob's position. Explicit show labels win.
export function labelDeviceKnobs(show,controls){
 if(show?.name!=='Salvation')return;
 const map=show.controllers?.find(c=>c.id==='apc40mk2')?.map;
 for(const c of controls){
  if(!/^device-[123478]$/.test(c.id))continue;
  const a=map?.[c.id];
  if(!a||a.label||c.normal.empty)continue;
  let text;
  if(a.do==='fixture.intensity'&&a.ids?.length===1){
   if(a.ids[0]==='3101')text='Spot Left';
   if(a.ids[0]==='3102')text='Spot Right';
  }
  if(a.do==='palette.intensity'){
   const zone=a.group==='altar-front-lights'?'Front':a.group==='face-lights'?'Face':null;
   if(zone&&['hog-cto','hog-ctb'].includes(a.palette))text=zone+' '+a.palette.slice(4).toUpperCase();
  }
  if(text&&text!==c.normal.text)c.normal={...c.normal,text,detail:[c.normal.text,c.normal.detail].filter(Boolean).join(' · ')};
 }
}
