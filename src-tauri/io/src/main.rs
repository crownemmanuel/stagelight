// stagelight-io: StageLight's native helper for the sound and MIDI modules (docs/MIDI-AND-SOUND.md). The engine starts
// it only while a module is on and speaks newline-delimited JSON over stdin/stdout:
//   in:  devices · audio.open {device, triggers:[{id, channel, band, threshold, gapMs, mode?, attackMs?, releaseMs?}]} · audio.close · audio.meter {on}
//        midi.virtual {name|null} · midi.open {id, input, output} · midi.close {id} · midi.send {port, bytes} · quit
//   out: devices {audio:[{name, inputs}], midiIn, midiOut} · audio {ok, device, channels, rate | error} · hit {id, level}
//        level {levels:{id: dBFS}} (follow-mode triggers, ~30 Hz)
//        meter {input: dBFS, levels:{id: dBFS}, channels?: [dBFS per input channel, only while audio.meter is on]}
//        (~15 Hz while an input is open) · midi {port, bytes} · error {message}
// Stream Deck: streamdeck.open/close/keys/brightness in, streamdeck / streamdeck.key out (src/streamdeck.rs).
// Audio runs in CoreAudio's callback; hits are sent the moment they are detected.
mod detect;
mod streamdeck;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use detect::{Band, Detector};
use midir::{Ignore, MidiInput, MidiInputConnection, MidiOutput, MidiOutputConnection};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::sync::mpsc::{channel, Sender};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

struct Shared { detectors: Vec<Detector>, meter: bool, since_meter: usize, since_level: usize, rate: f32, input: f32, peaks: Vec<f32> }

// alive goes false when CoreAudio reports an error on the stream (the device went away under it). A dead stream is never
// reused: asked to open the same device again, the helper opens it fresh (2026-11-01: Dante came back, triggers stayed deaf).
struct Audio { device: String, stream: cpal::Stream, shared: Arc<Mutex<Shared>>, channels: usize, alive: Arc<AtomicBool> }

fn send(tx: &Sender<String>, v: Value) { let _ = tx.send(v.to_string()); }

// "System default input" follows the Mac's Sound settings (the laptop mic, or whatever is chosen there).
const DEFAULT_INPUT: &str = "System default input";

fn devices() -> Value {
    let host = cpal::default_host();
    let default = host.default_input_device().and_then(|d| { let name = d.name().ok()?; let inputs = d.supported_input_configs().ok()?.map(|c| c.channels()).max().unwrap_or(0); Some(json!({"name": DEFAULT_INPUT, "inputs": inputs, "device": name})) });
    let mut audio: Vec<Value> = default.into_iter().collect();
    audio.extend(host.input_devices().map(|list| list.filter_map(|d| {
        let name = d.name().ok()?;
        let inputs = d.supported_input_configs().ok()?.map(|c| c.channels()).max().unwrap_or(0);
        if inputs == 0 { return None; }
        Some(json!({"name": name, "inputs": inputs}))
    }).collect::<Vec<_>>()).unwrap_or_default());
    let ins = MidiInput::new("StageLight scan").map(|m| m.ports().iter().filter_map(|p| m.port_name(p).ok()).collect::<Vec<_>>()).unwrap_or_default();
    let outs = MidiOutput::new("StageLight scan").map(|m| m.ports().iter().filter_map(|p| m.port_name(p).ok()).collect::<Vec<_>>()).unwrap_or_default();
    json!({"ev": "devices", "audio": audio, "midiIn": ins, "midiOut": outs})
}

fn detectors(triggers: &Value, rate: f32) -> Vec<Detector> {
    triggers.as_array().map(|list| list.iter().filter_map(|t| {
        let id = t["id"].as_str()?;
        let channel = t["channel"].as_u64()? as usize;
        let d = Detector::new(id, channel, Band::parse(t["band"].as_str().unwrap_or("kick")), t["threshold"].as_f64().unwrap_or(-30.0) as f32, t["gapMs"].as_u64().unwrap_or(90) as u32, rate);
        Some(if t["mode"].as_str() == Some("follow") { d.follow(t["attackMs"].as_f64().unwrap_or(30.0) as f32, t["releaseMs"].as_f64().unwrap_or(300.0) as f32) } else { d })
    }).collect()).unwrap_or_default()
}

// Feed one interleaved block to every detector; send hits now and meter levels every 50 ms while metering.
fn process(shared: &Arc<Mutex<Shared>>, tx: &Sender<String>, data: &[f32], channels: usize) {
    let Ok(mut s) = shared.try_lock() else { return };
    let frames = data.len() / channels.max(1);
    // The loudest sample on any channel, for the input meter that shows audio is arriving.
    let block_peak = data.iter().fold(0f32, |m, x| m.max(x.abs()));
    if block_peak > s.input { s.input = block_peak; }
    // While the panel meters, every channel's peak too, so the operator can see which inputs carry audio.
    if s.meter {
        if s.peaks.len() != channels { s.peaks = vec![0.0; channels]; }
        for f in 0..frames { for c in 0..channels { let v = data[f * channels + c].abs(); if v > s.peaks[c] { s.peaks[c] = v; } } }
    }
    for d in s.detectors.iter_mut() {
        let ch = d.channel - 1;
        if ch >= channels { continue; }
        for f in 0..frames {
            if d.process(data[f * channels + ch]) { send(tx, json!({"ev": "hit", "id": d.id, "level": (d.level_db() * 10.0).round() / 10.0})); }
        }
    }
    // Follow-mode levels go out about 30 times a second, like the engine's own frames.
    s.since_level += frames;
    if s.since_level as f32 >= s.rate / 30.0 {
        s.since_level = 0;
        let levels: serde_json::Map<String, Value> = s.detectors.iter().filter(|d| d.follows()).map(|d| (d.id.clone(), json!((d.follow_db() * 10.0).round() / 10.0))).collect();
        if !levels.is_empty() { send(tx, json!({"ev": "level", "levels": levels})); }
    }
    s.since_meter += frames;
    // Meter: the whole input always (about 15 times a second while the input is open), each trigger too.
    if s.since_meter as f32 >= s.rate / 15.0 {
        s.since_meter = 0;
        let input = ((20.0 * (s.input + 1e-9).log10()).max(-90.0) * 10.0).round() / 10.0;
        s.input = 0.0;
        let levels: serde_json::Map<String, Value> = s.detectors.iter_mut().map(|d| (d.id.clone(), json!((d.take_peak_db() * 10.0).round() / 10.0))).collect();
        if s.meter && !s.peaks.is_empty() {
            let chans: Vec<Value> = s.peaks.iter().map(|p| json!(((20.0 * (p + 1e-9).log10()).max(-90.0) * 10.0).round() / 10.0)).collect();
            for p in s.peaks.iter_mut() { *p = 0.0; }
            send(tx, json!({"ev": "meter", "input": input, "levels": levels, "channels": chans}));
        } else {
            send(tx, json!({"ev": "meter", "input": input, "levels": levels}));
        }
    }
}

fn build<T>(device: &cpal::Device, config: &cpal::StreamConfig, shared: Arc<Mutex<Shared>>, tx: Sender<String>, alive: Arc<AtomicBool>) -> Result<cpal::Stream, String>
where T: cpal::SizedSample, f32: cpal::FromSample<T> {
    let channels = config.channels as usize;
    let mut buf: Vec<f32> = Vec::new();
    let err_tx = tx.clone();
    device.build_input_stream(config, move |data: &[T], _: &cpal::InputCallbackInfo| {
        buf.clear();
        buf.extend(data.iter().map(|s| <f32 as cpal::FromSample<T>>::from_sample_(*s)));
        process(&shared, &tx, &buf, channels);
    }, move |e| { alive.store(false, Ordering::Relaxed); send(&err_tx, json!({"ev": "error", "message": format!("Audio input: {e}")})) }, None).map_err(|e| e.to_string())
}

fn open_audio(name: &str, triggers: &Value, tx: &Sender<String>) -> Result<Audio, String> {
    let host = cpal::default_host();
    let device = if name == DEFAULT_INPUT { host.default_input_device().ok_or("This Mac has no input device")? }
        else { host.input_devices().map_err(|e| e.to_string())?.find(|d| d.name().map(|n| n == name).unwrap_or(false)).ok_or(format!("“{name}” is not connected"))? };
    // Every channel the device has, at 48 kHz when it can (Dante Virtual Soundcard runs at the network's rate).
    let range = device.supported_input_configs().map_err(|e| e.to_string())?.max_by_key(|c| c.channels()).ok_or("The device has no inputs")?;
    let rate = if range.min_sample_rate().0 <= 48000 && range.max_sample_rate().0 >= 48000 { cpal::SampleRate(48000) } else { range.max_sample_rate() };
    let supported = range.with_sample_rate(rate);
    let format = supported.sample_format();
    let mut config: cpal::StreamConfig = supported.into();
    config.buffer_size = cpal::BufferSize::Fixed(128);
    let shared = Arc::new(Mutex::new(Shared { detectors: detectors(triggers, rate.0 as f32), meter: false, since_meter: 0, since_level: 0, rate: rate.0 as f32, input: 0.0, peaks: Vec::new() }));
    let alive = Arc::new(AtomicBool::new(true));
    let make = |config: &cpal::StreamConfig| match format {
        cpal::SampleFormat::F32 => build::<f32>(&device, config, shared.clone(), tx.clone(), alive.clone()),
        cpal::SampleFormat::I16 => build::<i16>(&device, config, shared.clone(), tx.clone(), alive.clone()),
        cpal::SampleFormat::I32 => build::<i32>(&device, config, shared.clone(), tx.clone(), alive.clone()),
        cpal::SampleFormat::U16 => build::<u16>(&device, config, shared.clone(), tx.clone(), alive.clone()),
        other => Err(format!("Unsupported sample format {other:?}")),
    };
    // Some devices refuse a fixed 128-frame buffer; fall back to the device's own size.
    let stream = make(&config).or_else(|_| { config.buffer_size = cpal::BufferSize::Default; make(&config) })?;
    stream.play().map_err(|e| e.to_string())?;
    Ok(Audio { device: name.to_string(), stream, shared, channels: config.channels as usize, alive })
}

fn find_port<T: midir::MidiIO>(io: &T, name: &str) -> Option<T::Port> { io.ports().into_iter().find(|p| io.port_name(p).map(|n| n == name).unwrap_or(false)) }

#[cfg(target_os = "macos")]
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" { fn CFRunLoopRun(); }

// CoreMIDI only learns of devices added or removed after launch through the run loop that was current when the
// process created its first MIDI client. Without one running, every scan keeps returning the launch-time list and a
// controller plugged in later never appears. So the first client is made on a thread that runs a run loop forever.
#[cfg(target_os = "macos")]
fn coremidi_run_loop() {
    let (ready, wait) = channel::<()>();
    std::thread::spawn(move || { let _client = MidiInput::new("StageLight notify"); let _ = ready.send(()); unsafe { CFRunLoopRun() } });
    let _ = wait.recv();
}

// USB joysticks and gamepads (gilrs: IOHIDManager on macOS), for the joystick module. The thread starts on the first
// joystick.open and lives as long as the helper; joystick.close only stops it sending. Axis moves are coalesced to at
// most one message per axis every 16 ms, and only when the value changed, so a resting stick sends nothing.
fn joystick_thread(tx: Sender<String>, on: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let mut g = match gilrs::Gilrs::new() { Ok(g) => g, Err(gilrs::Error::NotImplemented(g)) => g, Err(e) => { send(&tx, json!({"ev": "error", "message": format!("Joystick: {e}")})); return } };
        let info = |g: &gilrs::Gilrs, id: gilrs::GamepadId| { let p = g.gamepad(id); json!({"ev": "joystick", "connected": true, "id": usize::from(id), "name": p.name(), "vendor": p.vendor_id(), "product": p.product_id()}) };
        let mut was_on = false;
        let mut sent: HashMap<(usize, u32), f32> = HashMap::new();
        let mut latest: HashMap<(usize, u32), (String, f32)> = HashMap::new();
        loop {
            let now_on = on.load(Ordering::Relaxed);
            if now_on && !was_on { sent.clear(); for (id, _) in g.gamepads() { send(&tx, info(&g, id)); } }
            was_on = now_on;
            while let Some(gilrs::Event { id, event, .. }) = g.next_event() {
                if !now_on { continue }
                match event {
                    gilrs::EventType::Connected => send(&tx, info(&g, id)),
                    gilrs::EventType::Disconnected => send(&tx, json!({"ev": "joystick", "connected": false, "id": usize::from(id)})),
                    gilrs::EventType::AxisChanged(axis, value, code) => { latest.insert((usize::from(id), code.into_u32()), (format!("{axis:?}"), value)); }
                    gilrs::EventType::ButtonPressed(button, code) => send(&tx, json!({"ev": "button", "id": usize::from(id), "button": format!("{button:?}"), "code": code.into_u32(), "pressed": true})),
                    gilrs::EventType::ButtonReleased(button, code) => send(&tx, json!({"ev": "button", "id": usize::from(id), "button": format!("{button:?}"), "code": code.into_u32(), "pressed": false})),
                    _ => {}
                }
            }
            for ((id, code), (axis, value)) in latest.drain() {
                if sent.get(&(id, code)).map_or(true, |v| (v - value).abs() > 0.002) { sent.insert((id, code), value); send(&tx, json!({"ev": "axis", "id": id, "axis": axis, "code": code, "value": value})); }
            }
            std::thread::sleep(Duration::from_millis(16));
        }
    });
}

fn main() {
    #[cfg(target_os = "macos")]
    coremidi_run_loop();
    let (tx, rx) = channel::<String>();
    std::thread::spawn(move || { let out = std::io::stdout(); for line in rx { let mut o = out.lock(); let _ = writeln!(o, "{line}"); let _ = o.flush(); } });
    // Hot-plug: report the device list again whenever it changes (an APC40 plugged in, Dante starting).
    { let tx = tx.clone(); std::thread::spawn(move || { let mut last = devices().to_string(); loop { std::thread::sleep(Duration::from_secs(2)); let d = devices().to_string(); if d != last { let _ = tx.send(d.clone()); last = d; } } }); }

    let mut audio: Option<Audio> = None;
    let mut virtual_out: Option<MidiOutputConnection> = None;
    let mut inputs: HashMap<String, MidiInputConnection<()>> = HashMap::new();
    let mut outputs: HashMap<String, MidiOutputConnection> = HashMap::new();
    let joystick_on = Arc::new(AtomicBool::new(false));
    let mut joystick_started = false;
    let mut deck: Option<Sender<streamdeck::Cmd>> = None;
    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let Ok(m) = serde_json::from_str::<Value>(&line) else { continue };
        match m["op"].as_str().unwrap_or("") {
            "devices" => send(&tx, devices()),
            "audio.open" => {
                let name = m["device"].as_str().unwrap_or("");
                if let Some(a) = audio.as_ref().filter(|a| a.device == name && a.alive.load(Ordering::Relaxed)) {
                    let mut s = a.shared.lock().unwrap();
                    let rate = s.rate;
                    s.detectors = detectors(&m["triggers"], rate);
                    send(&tx, json!({"ev": "audio", "ok": true, "device": name, "channels": a.channels, "rate": rate}));
                } else {
                    audio = None;
                    match open_audio(name, &m["triggers"], &tx) {
                        Ok(a) => { let rate = a.shared.lock().unwrap().rate; send(&tx, json!({"ev": "audio", "ok": true, "device": name, "channels": a.channels, "rate": rate})); audio = Some(a); }
                        Err(e) => send(&tx, json!({"ev": "audio", "ok": false, "device": name, "error": e})),
                    }
                }
            }
            "audio.close" => { if let Some(a) = audio.take() { let _ = a.stream.pause(); } }
            "audio.meter" => { if let Some(a) = &audio { a.shared.lock().unwrap().meter = m["on"].as_bool().unwrap_or(false); } }
            "midi.virtual" => {
                virtual_out = None;
                if let Some(name) = m["name"].as_str() {
                    #[cfg(unix)]
                    {
                        use midir::os::unix::VirtualOutput;
                        match MidiOutput::new("StageLight").map_err(|e| e.to_string()).and_then(|o| o.create_virtual(name).map_err(|e| e.to_string())) {
                            Ok(c) => virtual_out = Some(c),
                            Err(e) => send(&tx, json!({"ev": "error", "message": format!("Virtual MIDI port: {e}")})),
                        }
                    }
                    #[cfg(not(unix))]
                    send(&tx, json!({"ev": "error", "message": format!("A virtual MIDI port “{name}” needs macOS")}));
                }
            }
            "midi.open" => {
                let id = m["id"].as_str().unwrap_or("controller").to_string();
                inputs.remove(&id); outputs.remove(&id);
                if let Some(name) = m["input"].as_str() {
                    if let Ok(mut mi) = MidiInput::new("StageLight") {
                        mi.ignore(Ignore::None);
                        if let Some(port) = find_port(&mi, name) {
                            let (tx2, id2) = (tx.clone(), id.clone());
                            match mi.connect(&port, "StageLight in", move |_, bytes, _| send(&tx2, json!({"ev": "midi", "port": id2, "bytes": bytes})), ()) {
                                Ok(c) => { inputs.insert(id.clone(), c); }
                                Err(e) => send(&tx, json!({"ev": "error", "message": format!("MIDI in {name}: {e}")})),
                            }
                        }
                    }
                }
                if let Some(name) = m["output"].as_str() {
                    if let Ok(mo) = MidiOutput::new("StageLight") {
                        if let Some(port) = find_port(&mo, name) {
                            match mo.connect(&port, "StageLight out") {
                                Ok(c) => { outputs.insert(id.clone(), c); }
                                Err(e) => send(&tx, json!({"ev": "error", "message": format!("MIDI out {name}: {e}")})),
                            }
                        }
                    }
                }
            }
            "midi.close" => { let id = m["id"].as_str().unwrap_or(""); inputs.remove(id); outputs.remove(id); }
            "midi.send" => {
                let bytes: Vec<u8> = m["bytes"].as_array().map(|a| a.iter().filter_map(|b| b.as_u64().map(|v| v as u8)).collect()).unwrap_or_default();
                let port = m["port"].as_str().unwrap_or("");
                let conn = if port == "virtual" { virtual_out.as_mut() } else { outputs.get_mut(port) };
                if let Some(c) = conn { let _ = c.send(&bytes); }
            }
            "joystick.open" => { joystick_on.store(true, Ordering::Relaxed); if !joystick_started { joystick_started = true; joystick_thread(tx.clone(), joystick_on.clone()); } }
            "joystick.close" => joystick_on.store(false, Ordering::Relaxed),
            "streamdeck.open" => {
                let b = m["brightness"].as_u64().map(|b| b.min(100) as u8);
                match &deck {
                    None => deck = Some(streamdeck::start(tx.clone(), b.unwrap_or(70))),
                    Some(d) => { let _ = d.send(streamdeck::Cmd::Resume); if let Some(b) = b { let _ = d.send(streamdeck::Cmd::Brightness(b)); } }
                }
            }
            "streamdeck.close" => { if let Some(d) = &deck { let _ = d.send(streamdeck::Cmd::Pause); } }
            "streamdeck.keys" => { if let Some(d) = &deck { let _ = d.send(streamdeck::Cmd::Keys(streamdeck::parse_keys(&m["keys"]))); } }
            "streamdeck.brightness" => { if let (Some(d), Some(p)) = (&deck, m["percent"].as_u64()) { let _ = d.send(streamdeck::Cmd::Brightness(p.min(100) as u8)); } }
            "quit" => break,
            _ => {}
        }
    }
}
