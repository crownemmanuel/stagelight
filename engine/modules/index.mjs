// Optional modules (docs/MIDI-AND-SOUND.md). The engine imports this file only while sound or MIDI is on. It starts the
// native helper and the modules that are on, and closes all of them when they are turned off, so a show that uses
// neither pays nothing: no process, no ports, no audio and no work in the engine tick.
// v is '' on the first load and '?v=N' after modules.reload, so Node imports the module files on disk again and a fix
// to sound, MIDI or the helper link takes effect without restarting the engine (docs/PRODUCTION-READINESS.md).
export class Modules{
 constructor(engine,v=''){this.engine=engine;this.v=v;this.io=null;this.sound=null;this.midi=null;this.joystick=null;this.streamdeck=null;this.seen={}}
 async apply(cfg){
  const e=this.engine;if(!this.io){const {Helper}=await import('./io.mjs'+this.v);this.io=new Helper(e);this.io.start()}
  if(cfg.sound?.enabled&&!this.sound){const {Sound}=await import('./sound.mjs'+this.v);this.sound=new Sound(e,this.io);e.log('Sound module on')}
  // Switching sound off lets go of any cue a follow trigger is holding up, as silence would (a shutdown does not).
  else if(!cfg.sound?.enabled&&this.sound){this.sound.dropFollow();this.sound.close();this.sound=null;e.log('Sound module off')}
  if(cfg.midi?.enabled&&!this.midi){const {Midi}=await import('./midi.mjs'+this.v);this.midi=new Midi(e,this.io);e.log('MIDI module on')}
  else if(!cfg.midi?.enabled&&this.midi){this.midi.close();this.midi=null;e.log('MIDI module off')}
  if(cfg.joystick?.enabled&&!this.joystick){const {Joystick}=await import('./joystick.mjs'+this.v);this.joystick=new Joystick(e,this.io);e.log('Joystick module on')}
  else if(!cfg.joystick?.enabled&&this.joystick){this.joystick.close();this.joystick=null;e.log('Joystick module off')}
  if(cfg.streamdeck?.enabled&&!this.streamdeck){const {StreamDeck}=await import('./streamdeck.mjs'+this.v);this.streamdeck=new StreamDeck(e,this.io);this.seen.streamdeck=JSON.stringify(cfg.streamdeck);e.log('Stream Deck module on')}
  else if(!cfg.streamdeck?.enabled&&this.streamdeck){this.streamdeck.close();this.streamdeck=null;e.log('Stream Deck module off')}
  // Set up again only the module whose settings changed (or that just came on): a joystick speed button must never
  // re-run the sound set-up, which lets go of follow cues.
  const fresh=k=>{const j=JSON.stringify(cfg[k]??null),changed=this.seen[k]!==j;this.seen[k]=j;return changed};
  if(fresh('sound'))this.sound?.configure();if(fresh('midi'))this.midi?.configure();if(fresh('streamdeck'))this.streamdeck?.configure();
 }
 changed(force=false){this.midi?.changed(force);this.streamdeck?.changed(force)}
 // Extra runtime fields, only while something needs them: the controller's fader bank and last input while one is connected.
 // runtime.sound: the input level and hit counts whenever an input is open (the desk's meter and hit blinks).
 live(){const out={};const s=this.sound;if(s?.opened?.ok)out.sound={input:s.input,meter:s.levels,hits:s.hits,device:s.opened.device,...(s.channels?{channels:s.channels}:{})};const c=this.midi?.live();if(c)out.controller=c;const j=this.joystick?.live();if(j)out.joystick=j;const d=this.streamdeck?.live();if(d)out.streamdeck=d;return out}
 // Problems worth a banner on the desk right now (runtime.health): the helper down, the sound input lost or silent.
 health(){return [...(this.io&&!this.io.child?[{id:'helper',level:'error',message:this.io.error??'The sound and MIDI helper is not running'}]:[]),...(this.sound?.health?.()??[])]}
 checks(){return [...(this.io?.checks()??[]),...(this.sound?.checks()??[]),...(this.midi?.checks()??[]),...(this.joystick?.checks()??[]),...(this.streamdeck?.checks()??[])]}
 // Also the path when every module is switched off: sound turned off in the show settings then lets go of follow cues
 // as in apply(). At an engine shutdown sound is still on in the settings, so the last look is left as it is.
 async close(){if(this.sound&&!this.engine.show.settings.modules?.sound?.enabled)this.sound.dropFollow();this.sound?.close();this.midi?.close();this.joystick?.close();this.streamdeck?.close();this.sound=this.midi=this.joystick=this.streamdeck=null;this.seen={};await this.io?.close();this.io=null}
}
