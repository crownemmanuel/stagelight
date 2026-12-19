# Stream Deck (2026-12-19)

An Elgato Stream Deck shows the show's quick cues on its keys by itself. Nothing has to be mapped.

- **Key N is the quick cue on pad N**, counting left to right, top to bottom, the same numbering as the APC40 pads and the Simple view's tiles (docs/QUICK-CUES.md). A 15-key deck shows pads 1–15 and an XL shows pads 1–32. Quick cues on later pads are not on the deck and are listed in `offDeck`.
- **A key shows** the quick cue's name in its colour (`quickColor` in `public/pad-colors.js`, as on the APC40). It is dim when off, full when on, and has a white frame while a flash is held. A key with no quick cue is black.
- **A press goes through `quick.trigger`**, like the tiles and pads. A flash is on while the key is held. A toggle switches on each press. Pressing a key with no quick cue does nothing. If the deck goes away while a flash is held, the flash is let go.
- **New quick cues appear on their own.** Saving, moving or deleting a quick cue redraws the keys.

## Turning it on

The Stream Deck is a module, like sound, MIDI and the joystick: `modules.set {streamdeck:{enabled:true, brightness?}}` / `lights_modules_set`, or Settings → Modules → **Stream Deck**. It is saved in the show's settings. Brightness is 0–100 (default 70).

When the module is off, no Stream Deck code is imported, the helper never opens HID for it, and nothing is added to the engine tick. When it is on, keys are worked out after each command and when a cue ends (`Modules.changed`), never per frame, and are sent only when one changed.

## Readback

`modules.status` / `lights_modules_status` → `streamdeck` holds:
- `enabled` and `brightness`;
- `connected {model, serial, cols, rows, keys}`, or `null`;
- `unsupported {product, name}`, for an Elgato device that is not a listed model;
- `keys [{key, pad, quick, label, action, state: off|on|held}]`;
- `offDeck`, `presses` and `lastKey`.

`runtime.streamdeck {model, keys}` is there only while a deck is connected. The pre-show check lists a **Stream Deck** line.

There are no new commands: the built-in assistant is at its 128-tool limit, and `quick.trigger` already fires a key's cue from MCP.

## How it works

The native helper (`src-tauri/io/src/streamdeck.rs`, in `stagelight-io`) owns the deck over USB HID. It uses `hidapi` with shared open on macOS, so the deck still opens while something else holds it. The HID protocol, model list, key order and image formats are LiveStage's working driver (`livestage/src-tauri/src/streamdeck.rs`). Unlike LiveStage, the helper also draws the keys, using the Mac's own Helvetica Neue and a JPEG encoder, so the deck works with no desk window open.

Helper protocol (newline JSON, like the rest of `stagelight-io`):

| in | |
|---|---|
| `streamdeck.open {brightness?}` | Start (or resume) looking for a deck, every 2 s while none is open. |
| `streamdeck.close` | Blank the deck and let go of it. The thread waits: making a new HidApi on another thread crashes IOKit. |
| `streamdeck.keys {keys:[{key, label, color, state}]}` | What every key shows. Keys left out are blank. Only keys whose picture changed are written. |
| `streamdeck.brightness {percent}` | |

| out | |
|---|---|
| `streamdeck {connected:true, model, product, serial, cols, rows, keys}` | |
| `streamdeck {connected:false}` | |
| `streamdeck {unsupported:true, product, name}` | Once per device. |
| `streamdeck.key {key, down}` | `key` is 0-based. A deck lost while keys are held sends their let-go. |

**Models:** Stream Deck (2017, BMP), Stream Deck v2, MK.2 and XL (JPEG). The Mini, Stream Deck +, Neo and Pedal are reported as unsupported and never guessed at. Add one only from a working driver or Elgato's documentation.

**The Elgato Stream Deck app:** quit it, or it draws over StageLight's keys. (HID shared open lets both apps open the deck.)

## Tests

- `tests/streamdeck.test.mjs` uses the fake helper (`tests/fixtures/fake-io.mjs` reports a 15-key MK.2). It covers: off by default; the schema and readback; keys appearing by themselves; dim, on and held states; toggle and flash presses; an empty key; nothing re-sent when no key changed; pads past the last key; let-go when the deck goes away; and an unsupported device.
- `cargo test` in `src-tauri/io` draws and encodes a key for every model. With `STREAMDECK_DUMP=<folder>`, it also writes upright key pictures to look at.

**Not tested on a real Stream Deck yet.** The HID code is LiveStage's, which runs on the operator's decks, but this helper build has not been run against one.
