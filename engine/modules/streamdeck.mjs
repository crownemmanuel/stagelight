// Elgato Stream Deck module (docs/STREAM-DECK.md): the native helper owns the deck over USB HID and draws its keys; this
// maps the show's quick cues onto it with nothing to set up. Key N (left to right, top to bottom) is the quick cue on pad
// N, the same numbering as the APC40 pads and the Simple view's tiles. A press goes through quick.trigger like every other
// way of firing one (flash: on while held; toggle: a press). Keys show the quick cue's name in its colour, dim when off,
// full when on, with a white frame while a flash is held. Nothing runs per engine tick: keys are worked out after a
// command or a cue ending (Modules.changed) and sent only when one of them changed.
import {quickColor} from '../../public/pad-colors.js';
export const DEFAULT_BRIGHTNESS=70;
export class StreamDeck{
 constructor(engine,io){
  this.engine=engine;this.io=io;this.deck=null;this.unsupported=null;this.sent=null;this.down=new Map();this.presses=0;this.lastKey=null;this.queue=Promise.resolve();
  this.offs=[
   io.on('streamdeck',m=>this.device(m)),
   io.on('streamdeck.key',m=>this.key(m)),
   // A restarted helper starts with the deck closed: its device list is the cue to open it again.
   io.on('devices',()=>{if(!this.opened)this.configure()}),
   io.on('stopped',()=>{this.opened=false;if(this.deck)this.engine.log('Stream Deck lost with the helper; it reconnects when the helper is back');this.letGo();this.deck=null;this.sent=null}),
  ];
  this.configure();
 }
 cfg(){return this.engine.show.settings.modules?.streamdeck??{}}
 brightness(){const b=this.cfg().brightness;return Number.isInteger(b)?b:DEFAULT_BRIGHTNESS}
 configure(){this.opened=!!this.io.child;this.io.send({op:'streamdeck.open',brightness:this.brightness()});this.changed(true)}
 device(m){
  if(m.unsupported){const u={product:Number(m.product)||0,name:String(m.name??'Elgato device').slice(0,80)};if(this.unsupported?.product!==u.product)this.engine.log(`Stream Deck: ${u.name} (product 0x${u.product.toString(16).padStart(4,'0')}) is not a supported model`);this.unsupported=u;return}
  if(m.connected){const keys=Math.max(0,Math.min(64,Number(m.keys)||0));this.deck={model:String(m.model??'Stream Deck').slice(0,60),serial:String(m.serial??'').slice(0,60),cols:Number(m.cols)||0,rows:Number(m.rows)||0,keys};this.unsupported=null;this.sent=null;this.engine.log(`Stream Deck connected · ${this.deck.model} (${keys} keys)`);this.changed(true)}
  else{if(this.deck)this.engine.log(`Stream Deck disconnected · ${this.deck.model}`);this.letGo();this.deck=null;this.sent=null}
 }
 quickAt(pad){return (this.engine.show.quickCues??[]).find(q=>q.pad===pad)}
 // A press or let-go of key k (0-based) fires the quick cue on pad k+1. Let-go is sent for every key that was pressed,
 // so a flash lets go even if its quick cue was changed in between (quick.trigger ignores a let-go it did not start).
 key(m){
  const k=Number(m.key);if(!Number.isInteger(k)||k<0||k>=64)return;const down=!!m.down,pad=k+1;
  if(down){const q=this.quickAt(pad);this.presses++;this.lastKey={key:k,pad,quick:q?.id??null,at:new Date().toISOString()};if(!q)return;this.down.set(k,q.id);this.fire(q.id,true)}
  else{const id=this.down.get(k);this.down.delete(k);if(id)this.fire(id,false)}
 }
 fire(id,down){const e=this.engine;this.queue=this.queue.then(()=>e.command('quick.trigger',{id,down},{lean:true})).catch(err=>e.log('Stream Deck: '+err.message))}
 // The deck went away or the module is turning off: every key still held is let go, so no flash stays on.
 letGo(){for(const id of this.down.values())this.fire(id,false);this.down.clear()}
 // What every key shows now, also read back in modules.status (with no deck: the first 15 pads).
 keys(count=this.deck?.keys??15){
  const e=this.engine,q=e.quickRuntime(),on=new Set(q?.on),held=new Set(q?.held),out=[];
  for(let k=0;k<count;k++){const x=this.quickAt(k+1);if(!x){out.push({key:k,state:'empty'});continue}
   out.push({key:k,pad:k+1,quick:x.id,label:x.name??e.show.cues.find(c=>c.id===x.cue)?.name??x.cue,color:quickColor(x),action:x.action,state:held.has(x.id)||this.down.get(k)===x.id&&x.action==='flash'?'held':on.has(x.id)?'on':'off'})}
  return out;
 }
 changed(force=false){
  if(!this.deck)return;let keys;try{keys=this.keys()}catch(err){this.engine.log('Stream Deck keys: '+err.message);return}
  const wire=keys.map(k=>k.state==='empty'?{key:k.key,state:'empty'}:{key:k.key,label:k.label,color:k.color,state:k.state}),sig=JSON.stringify(wire);
  if(!force&&sig===this.sent)return;this.sent=sig;this.io.send({op:'streamdeck.keys',keys:wire});
 }
 quickCount(){return (this.engine.show.quickCues??[]).length}
 summary(){const keys=this.keys(),count=this.deck?.keys??0;return {brightness:this.brightness(),connected:this.deck?{...this.deck}:null,unsupported:this.unsupported,keys:keys.filter(k=>k.state!=='empty').map(({key,pad,quick,label,action,state})=>({key,pad,quick,label,action,state})),offDeck:this.deck?(this.engine.show.quickCues??[]).filter(q=>q.pad>count).map(q=>q.id):[],presses:this.presses,lastKey:this.lastKey}}
 live(){return this.deck?{model:this.deck.model,keys:this.deck.keys}:null}
 checks(){return [{id:'streamdeck',label:'Stream Deck',state:this.deck?'pass':'warn',detail:this.deck?`${this.deck.model} · ${Math.min(this.quickCount(),this.deck.keys)} quick cues on keys`:this.unsupported?`${this.unsupported.name} is not a supported model`:'No Stream Deck connected'}]}
 close(){this.letGo();for(const off of this.offs)off();this.io.send({op:'streamdeck.close'});this.deck=null;this.sent=null}
}
