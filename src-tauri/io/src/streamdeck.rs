// Elgato Stream Deck over USB HID (hidapi, shared open on macOS), for the Stream Deck module (docs/STREAM-DECK.md).
// The HID protocol and the model list are LiveStage's working driver (livestage/src-tauri/src/streamdeck.rs); unlike
// LiveStage, the helper also draws the keys, so the deck works whether or not a desk window is open. The engine says
// what each key shows ({key, label, color, state}) and the helper draws it in the deck's own format and sends only the
// keys whose picture changed.
//   in:  streamdeck.open {brightness?} · streamdeck.close · streamdeck.keys {keys:[{key, label, color, state}]}
//        streamdeck.brightness {percent}
//   out: streamdeck {connected:true, model, product, serial, cols, rows, keys} · streamdeck {connected:false}
//        streamdeck {unsupported:true, product, name} · streamdeck.key {key, down}
// Nothing runs until the first streamdeck.open. While open with no deck, the only cost is one HID listing every 2 s on
// the deck thread. streamdeck.close lets go of the deck (blanked) and the thread waits; it is never stopped, because
// dropping HidApi and making a new one on another thread crashes inside IOKit on macOS.
use ab_glyph::{Font, FontVec, PxScale, ScaleFont};
use hidapi::{HidApi, HidDevice};
use serde_json::{json, Value};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::time::Duration;

const ELGATO: u16 = 0x0fd9;

#[derive(Clone, Copy, PartialEq)]
enum Gen {
    /// The first Stream Deck (2017): BMP images in two 8191-byte reports, keys numbered right to left.
    V1,
    /// Every later model listed (Original v2, MK.2, XL): JPEG images in 1024-byte reports.
    V2,
}

#[derive(Clone, Copy)]
struct Model { product: u16, name: &'static str, cols: u8, rows: u8, px: u16, kind: Gen }

// Only the models LiveStage's driver runs; any other Elgato device is reported as unsupported, never guessed at.
const MODELS: &[Model] = &[
    Model { product: 0x0060, name: "Stream Deck", cols: 5, rows: 3, px: 72, kind: Gen::V1 },
    Model { product: 0x006d, name: "Stream Deck (v2)", cols: 5, rows: 3, px: 72, kind: Gen::V2 },
    Model { product: 0x0080, name: "Stream Deck MK.2", cols: 5, rows: 3, px: 72, kind: Gen::V2 },
    Model { product: 0x00a5, name: "Stream Deck MK.2", cols: 5, rows: 3, px: 72, kind: Gen::V2 },
    Model { product: 0x006c, name: "Stream Deck XL", cols: 8, rows: 4, px: 96, kind: Gen::V2 },
    Model { product: 0x008f, name: "Stream Deck XL", cols: 8, rows: 4, px: 96, kind: Gen::V2 },
];

pub enum Cmd { Keys(Vec<Key>), Brightness(u8), Pause, Resume }

/// What one key shows. state: "empty" (black), "off" (dim colour), "on" (full colour), "held" (full colour, white frame).
#[derive(Clone, PartialEq)]
pub struct Key { key: u8, label: String, color: [u8; 3], state: String }

pub fn parse_keys(v: &Value) -> Vec<Key> {
    v.as_array().map(|list| list.iter().filter_map(|k| {
        let key = k["key"].as_u64().filter(|n| *n < 64)? as u8;
        let hex = k["color"].as_str().unwrap_or("#000000");
        let c = |i: usize| hex.get(i..i + 2).and_then(|s| u8::from_str_radix(s, 16).ok()).unwrap_or(0);
        Some(Key { key, label: k["label"].as_str().unwrap_or("").chars().take(60).collect(), color: [c(1), c(3), c(5)], state: k["state"].as_str().unwrap_or("empty").to_string() })
    }).collect()).unwrap_or_default()
}

fn send(tx: &Sender<String>, v: Value) { let _ = tx.send(v.to_string()); }

/// Start the deck thread. It answers Cmd::Resume / Pause for streamdeck.open / close.
pub fn start(tx: Sender<String>, brightness: u8) -> Sender<Cmd> {
    let (ctl, rx) = mpsc::channel();
    std::thread::Builder::new().name("stagelight-streamdeck".into()).spawn(move || run(tx, rx, brightness)).ok();
    ctl
}

struct Open { dev: HidDevice, model: Model, keys: Vec<bool>, drawn: Vec<Option<Key>> }

fn run(tx: Sender<String>, rx: Receiver<Cmd>, mut bright: u8) {
    let font = load_font();
    let mut api: Option<HidApi> = None;
    let mut open: Option<Open> = None;
    let mut wanted: Vec<Key> = Vec::new();
    let mut told: Option<u16> = None;
    let mut paused = false;
    loop {
        if paused {
            match rx.recv() {
                Ok(Cmd::Resume) => paused = false,
                Ok(Cmd::Keys(k)) => wanted = k,
                Ok(Cmd::Brightness(b)) => bright = b,
                Ok(Cmd::Pause) => {}
                Err(_) => return,
            }
            continue;
        }
        if open.is_none() {
            if api.is_none() { api = HidApi::new().ok(); } else if let Some(a) = api.as_mut() { let _ = a.refresh_devices(); }
            if let Some(a) = api.as_ref() {
                match find(a) {
                    Found::Deck(m, path, serial) => match a.open_path(&path) {
                        Ok(dev) => {
                            let o = Open { dev, model: m, keys: vec![false; (m.cols * m.rows) as usize], drawn: vec![None; (m.cols * m.rows) as usize] };
                            reset(&o);
                            set_brightness(&o, bright);
                            send(&tx, json!({"ev": "streamdeck", "connected": true, "model": m.name, "product": m.product, "serial": serial, "cols": m.cols, "rows": m.rows, "keys": m.cols * m.rows}));
                            told = None;
                            open = Some(o);
                        }
                        Err(e) => send(&tx, json!({"ev": "error", "message": format!("Stream Deck: could not open {}: {e}", m.name)})),
                    },
                    Found::Other(product, name) => if told != Some(product) { told = Some(product); send(&tx, json!({"ev": "streamdeck", "unsupported": true, "product": product, "name": name})); },
                    Found::None => told = None,
                }
            }
            if open.is_none() {
                // Wait 2 s before looking again, still answering the engine.
                for _ in 0..20 {
                    match rx.recv_timeout(Duration::from_millis(100)) {
                        Ok(Cmd::Pause) => { paused = true; break }
                        Ok(Cmd::Keys(k)) => wanted = k,
                        Ok(Cmd::Brightness(b)) => bright = b,
                        Ok(Cmd::Resume) | Err(mpsc::RecvTimeoutError::Timeout) => {}
                        Err(mpsc::RecvTimeoutError::Disconnected) => return,
                    }
                }
                continue;
            }
        }
        let o = open.as_mut().unwrap();
        let mut pause = false;
        loop {
            match rx.try_recv() {
                Ok(Cmd::Keys(k)) => wanted = k,
                Ok(Cmd::Brightness(b)) => { bright = b; set_brightness(o, b) }
                Ok(Cmd::Resume) => {}
                Ok(Cmd::Pause) => { pause = true; break }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => { reset(o); return }
            }
        }
        if pause {
            reset(o);
            open = None;
            paused = true;
            send(&tx, json!({"ev": "streamdeck", "connected": false}));
            continue;
        }
        // Draw what changed: keys the engine did not mention are blank.
        let mut lost = false;
        for k in 0..o.drawn.len() as u8 {
            let want = wanted.iter().find(|w| w.key == k).cloned().unwrap_or(Key { key: k, label: String::new(), color: [0, 0, 0], state: "empty".into() });
            if o.drawn[k as usize].as_ref() == Some(&want) { continue }
            let img = encode(&draw(&want, o.model.px as usize, font.as_ref()), o.model);
            if write_image(o, k, &img).is_err() { lost = true; break }
            o.drawn[k as usize] = Some(want);
        }
        if !lost { lost = read_keys(&tx, o).is_err(); }
        if lost {
            // Keys held when the deck went away are let go, so a flash never stays on.
            for (k, down) in o.keys.iter().enumerate() { if *down { send(&tx, json!({"ev": "streamdeck.key", "key": k, "down": false})); } }
            open = None;
            send(&tx, json!({"ev": "streamdeck", "connected": false}));
        }
    }
}

enum Found { Deck(Model, std::ffi::CString, String), Other(u16, String), None }

fn find(api: &HidApi) -> Found {
    let mut other = None;
    for d in api.device_list() {
        if d.vendor_id() != ELGATO { continue }
        if let Some(m) = MODELS.iter().find(|m| m.product == d.product_id()) { return Found::Deck(*m, d.path().to_owned(), d.serial_number().unwrap_or("").to_string()); }
        other = Some((d.product_id(), d.product_string().unwrap_or("Elgato device").to_string()));
    }
    match other { Some((p, n)) => Found::Other(p, n), None => Found::None }
}

fn feature(o: &Open, bytes: &[u8], len: usize) {
    let mut buf = vec![0u8; len];
    buf[..bytes.len()].copy_from_slice(bytes);
    let _ = o.dev.send_feature_report(&buf);
}

fn reset(o: &Open) {
    match o.model.kind { Gen::V1 => feature(o, &[0x0b, 0x63], 17), Gen::V2 => feature(o, &[0x03, 0x02], 32) }
}

fn set_brightness(o: &Open, percent: u8) {
    let p = percent.min(100);
    match o.model.kind { Gen::V1 => feature(o, &[0x05, 0x55, 0xaa, 0xd1, 0x01, p], 17), Gen::V2 => feature(o, &[0x03, 0x08, p], 32) }
}

/// The first deck numbers its keys right to left in each row; ours run left to right.
fn device_key(m: &Model, key: u8) -> u8 {
    match m.kind { Gen::V1 => { let col = key % m.cols; key - col + (m.cols - 1 - col) } Gen::V2 => key }
}

fn write_image(o: &Open, key: u8, img: &[u8]) -> Result<(), hidapi::HidError> {
    let m = o.model;
    if key >= m.cols * m.rows { return Ok(()) }
    let k = device_key(&m, key);
    match m.kind {
        Gen::V2 => {
            const LEN: usize = 1024;
            const HEAD: usize = 8;
            let (mut page, mut sent) = (0u16, 0usize);
            loop {
                let n = (img.len() - sent).min(LEN - HEAD);
                let last = sent + n >= img.len();
                let mut buf = [0u8; LEN];
                buf[..HEAD].copy_from_slice(&[0x02, 0x07, k, last as u8, (n & 0xff) as u8, (n >> 8) as u8, (page & 0xff) as u8, (page >> 8) as u8]);
                buf[HEAD..HEAD + n].copy_from_slice(&img[sent..sent + n]);
                o.dev.write(&buf)?;
                sent += n;
                page += 1;
                if last { break }
            }
        }
        Gen::V1 => {
            const LEN: usize = 8191;
            const HEAD: usize = 16;
            let half = img.len().div_ceil(2).max(1);
            let (mut page, mut sent) = (0usize, 0usize);
            while sent < img.len() || page == 0 {
                let n = (img.len() - sent).min(half);
                let last = sent + n >= img.len();
                let mut buf = vec![0u8; LEN];
                buf[..6].copy_from_slice(&[0x02, 0x01, (page + 1) as u8, 0, last as u8, k + 1]);
                buf[HEAD..HEAD + n].copy_from_slice(&img[sent..sent + n]);
                o.dev.write(&buf)?;
                sent += n;
                page += 1;
                if last { break }
            }
        }
    }
    Ok(())
}

fn read_keys(tx: &Sender<String>, o: &mut Open) -> Result<(), hidapi::HidError> {
    let m = o.model;
    let count = (m.cols * m.rows) as usize;
    let mut buf = [0u8; 512];
    let n = o.dev.read_timeout(&mut buf, 15)?;
    if n == 0 || buf[0] != 0x01 { return Ok(()) }
    let start = if m.kind == Gen::V1 { 1 } else { 4 };
    if n < start + count { return Ok(()) }
    for key in 0..count as u8 {
        let down = buf[start + device_key(&m, key) as usize] != 0;
        if o.keys[key as usize] != down {
            o.keys[key as usize] = down;
            send(tx, json!({"ev": "streamdeck.key", "key": key, "down": down}));
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- drawing a key

/// A bold system face from the Mac's own fonts (none bundled). Without one, keys still show their colour.
fn load_font() -> Option<FontVec> {
    for path in ["/System/Library/Fonts/HelveticaNeue.ttc", "/System/Library/Fonts/Helvetica.ttc", "/System/Library/Fonts/SFNS.ttf", "/Library/Fonts/Arial Unicode.ttf"] {
        let Ok(data) = std::fs::read(path) else { continue };
        let faces = ttf_parser::fonts_in_collection(&data).unwrap_or(1);
        let name = |i: u32| ttf_parser::Face::parse(&data, i).ok().and_then(|f| f.names().into_iter().find(|n| n.name_id == ttf_parser::name_id::FULL_NAME && n.is_unicode()).and_then(|n| n.to_string())).unwrap_or_default();
        let index = (0..faces).find(|i| { let n = name(*i); n.ends_with(" Bold") || n == "Helvetica Bold" }).unwrap_or(0);
        if let Ok(f) = FontVec::try_from_vec_and_index(data, index) { return Some(f) }
    }
    None
}

fn scale(c: [u8; 3], f: f32) -> [u8; 3] { [(c[0] as f32 * f) as u8, (c[1] as f32 * f) as u8, (c[2] as f32 * f) as u8] }

/// Split the label into at most three lines that fit, shrinking the text until they do.
fn lines(font: &FontVec, text: &str, width: f32, start: f32) -> (Vec<String>, f32) {
    let words: Vec<&str> = text.split_whitespace().collect();
    let measure = |s: &str, px: f32| { let f = font.as_scaled(PxScale::from(px)); s.chars().map(|c| f.h_advance(f.glyph_id(c))).sum::<f32>() };
    let mut px = start;
    loop {
        let mut out: Vec<String> = Vec::new();
        let mut cur = String::new();
        let mut fits = true;
        for w in &words {
            let next = if cur.is_empty() { w.to_string() } else { format!("{cur} {w}") };
            if measure(&next, px) <= width { cur = next; continue }
            if !cur.is_empty() { out.push(std::mem::take(&mut cur)); }
            cur = w.to_string();
            if measure(&cur, px) > width { fits = false; }
        }
        if !cur.is_empty() { out.push(cur); }
        if (fits && out.len() <= 3) || px <= 9.0 {
            if out.len() > 3 { out.truncate(3); out[2].push('…'); }
            return (out, px);
        }
        px -= 1.0;
    }
}

/// An upright RGB picture of the key, px × px.
fn draw(k: &Key, px: usize, font: Option<&FontVec>) -> Vec<u8> {
    let mut img = vec![0u8; px * px * 3];
    if k.state == "empty" { return img }
    let lit = k.state == "on" || k.state == "held";
    let bg = if lit { k.color } else { scale(k.color, 0.22) };
    for p in img.chunks_mut(3) { p.copy_from_slice(&bg); }
    let u = px as f32 / 72.0;
    // Held (a flash key while pressed): a white frame.
    if k.state == "held" {
        let t = (4.0 * u) as usize;
        for y in 0..px { for x in 0..px { if x < t || y < t || x >= px - t || y >= px - t { img[(y * px + x) * 3..][..3].copy_from_slice(&[255, 255, 255]); } } }
    }
    let Some(font) = font else { return img };
    // Dark text on a bright lit key, white otherwise.
    let lum = (0.3 * bg[0] as f32 + 0.59 * bg[1] as f32 + 0.11 * bg[2] as f32) / 255.0;
    let fg: [u8; 3] = if lum > 0.62 { [0, 0, 0] } else { [255, 255, 255] };
    let (rows, size) = lines(font, &k.label, px as f32 - 10.0 * u, 17.0 * u);
    let f = font.as_scaled(PxScale::from(size));
    let line = f.height() * 1.05;
    let top = (px as f32 - line * rows.len() as f32) / 2.0;
    for (i, text) in rows.iter().enumerate() {
        let w: f32 = text.chars().map(|c| f.h_advance(f.glyph_id(c))).sum();
        let mut x = (px as f32 - w) / 2.0;
        let base = top + i as f32 * line + f.ascent();
        for c in text.chars() {
            let id = f.glyph_id(c);
            let g = id.with_scale_and_position(PxScale::from(size), ab_glyph::point(x, base));
            x += f.h_advance(id);
            let Some(o) = font.outline_glyph(g) else { continue };
            let b = o.px_bounds();
            o.draw(|gx, gy, cov| {
                let (xx, yy) = (b.min.x as i32 + gx as i32, b.min.y as i32 + gy as i32);
                if xx < 0 || yy < 0 || xx >= px as i32 || yy >= px as i32 { return }
                let p = &mut img[(yy as usize * px + xx as usize) * 3..][..3];
                for j in 0..3 { p[j] = (p[j] as f32 * (1.0 - cov) + fg[j] as f32 * cov) as u8; }
            });
        }
    }
    img
}

/// Turned 180° (both listed generations want the picture flipped left-right and top-bottom), then JPEG or BMP.
fn encode(rgb: &[u8], m: Model) -> Vec<u8> {
    let px = m.px as usize;
    let mut turned = vec![0u8; rgb.len()];
    for i in 0..px * px { turned[(px * px - 1 - i) * 3..][..3].copy_from_slice(&rgb[i * 3..][..3]); }
    match m.kind {
        Gen::V2 => {
            let mut out = Vec::new();
            let _ = jpeg_encoder::Encoder::new(&mut out, 92).encode(&turned, px as u16, px as u16, jpeg_encoder::ColorType::Rgb);
            out
        }
        Gen::V1 => {
            // 24-bit BMP, bottom-up rows, BGR (as LiveStage's toBmp).
            let row = (px * 3).div_ceil(4) * 4;
            let mut out = vec![0u8; 54 + row * px];
            let put = |o: &mut Vec<u8>, at: usize, v: u32| o[at..at + 4].copy_from_slice(&v.to_le_bytes());
            out[0] = b'B'; out[1] = b'M';
            put(&mut out, 2, (54 + row * px) as u32); put(&mut out, 10, 54); put(&mut out, 14, 40);
            put(&mut out, 18, px as u32); put(&mut out, 22, px as u32);
            out[26] = 1; out[28] = 24;
            put(&mut out, 34, (row * px) as u32); put(&mut out, 38, 2835); put(&mut out, 42, 2835);
            for y in 0..px { for x in 0..px { let s = (y * px + x) * 3; let d = 54 + (px - 1 - y) * row + x * 3; out[d] = turned[s + 2]; out[d + 1] = turned[s + 1]; out[d + 2] = turned[s]; } }
            out
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn draws_and_encodes_every_model() {
        let font = load_font();
        let k = Key { key: 0, label: "Low fog on/off".into(), color: [255, 0, 0], state: "on".into() };
        for m in MODELS {
            let img = draw(&k, m.px as usize, font.as_ref());
            assert_eq!(img.len(), m.px as usize * m.px as usize * 3);
            let e = encode(&img, *m);
            if m.kind == Gen::V2 { assert_eq!(&e[..2], &[0xff, 0xd8]); } else { assert_eq!(&e[..2], b"BM"); }
        }
        // STREAMDECK_DUMP=<folder> writes an upright XL key in each state, to look at.
        if let Ok(dir) = std::env::var("STREAMDECK_DUMP") {
            assert!(font.is_some(), "no system font found");
            for st in ["off", "on", "held"] {
                let k = Key { state: st.into(), ..k.clone() };
                let mut out = Vec::new();
                jpeg_encoder::Encoder::new(&mut out, 92).encode(&draw(&k, 96, font.as_ref()), 96, 96, jpeg_encoder::ColorType::Rgb).unwrap();
                std::fs::write(format!("{dir}/key-{st}.jpg"), out).unwrap();
            }
        }
        assert_eq!(parse_keys(&json!([{"key": 1, "label": "A", "color": "#ff8000", "state": "off"}]))[0].color, [255, 128, 0]);
    }
}
