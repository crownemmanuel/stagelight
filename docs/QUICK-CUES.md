# Simple show view and quick cues — 2026-12-15

Operator request: for a pre-programmed show like Salvation, where the desk mostly opens scenes and triggers cues, the Show tab needs a view with only what is used during the show. Mockup: `docs/mockups/simple-show-view.html`.

## Simple view (desk)

The Show tab has a **Full / Simple** switch in the top bar. Full is the default. The choice is per viewer (browser storage `lights.simple`), never saved in the show.

Simple view keeps:
- **Top bar:** show name, killed/parked, Manual takeover, Lock, Assistant, Engine status and Output.
- **Pages rail.**
- **Cue list**, now the main column, with large **LIVE** and **NEXT** cards above it.
  - NEXT says whether it fires by itself: **AUTO · fires in m:ss** with a countdown ring (the live entry has `follow: 'auto'`), or **MANUAL · waits for GO**.
  - Every row shows **Auto <wait>** or **Manual**. The Auto badge with its wait is shown in Full view too, now labelled "Auto".
- **Quick cues** in the middle.
- **Masters**, folded into one bar under the quick cues. Click the bar to open them, for example for a house-light fader. Open or folded is per viewer (`lights.simpleMasters`).
- **GO bar:** Back, GO, Stop, Live/Next, Clear, grand master, Blackout.

It hides:
- the Show/Build/Library tabs, Blind and the cloud sign-in pills;
- the visualizer (paused, so it costs nothing), the fixture buttons and the programmer (selecting no longer opens the override panel);
- Save, Highlight, Find and tap tempo.

Keyboard shortcuts keep working.

## Quick cues (engine, MCP, desk, APC40)

A quick cue is a tile in the Simple view and one APC40 clip-grid pad. It is its own list, apart from the masters (operator decision, 2026-12-15).

Saved in the show as `show.quickCues`, up to 40 entries:

```
{id, cue, name?, action: 'toggle'|'flash', fade?, color?, pad: 1..40}
```

- `pad` is the place on the 8-wide grid, pad 1 top-left, the same as APC40 `pad-1`…`pad-40`. One quick cue per pad.
- With no `color`, the colour is spread out by pad (`quickColor` / `QUICK_COLORS` in `public/pad-colors.js`): fourteen exact pad colours, so no tile matches the one beside it or the one above it.
- Deleting the library cue removes its quick cues.

Playback (`Engine.quickTrigger`):
- **toggle:** a press starts the cue on top of what runs, keeping the cue list and the programmer. The next press releases it, using the quick cue's fade.
- **flash:** on while held. The let-go releases it only if this quick cue started it. Pressed over its cue already running, it brings that cue to the top.
- A running copy started by a quick cue carries `quick` and is never retired by newer cues covering it, so a tile never goes dark on its own.
- When a quick cue is removed or given another cue, its running copy carries on as an ordinary cue (`unlinkMasters`).
- A tile is lit while its cue is running, wherever it was started.

Commands (MCP `lights_quick_*`):

| Command | What it does |
|---|---|
| `quick.save {quick}` | Creates or replaces a quick cue. Refused for an unknown cue or a taken pad. In `SHOW_EDITS`. |
| `quick.delete {id}` | Removes a quick cue. In `SHOW_EDITS`. |
| `quick.trigger {id, down}` | Presses or lets go. A trigger command, so named triggers and OSC `/stagelight/trigger` can fire it. Works under the performance lock. Refused during Manual takeover from outside origins, like every live command. Tallied in `QUIET`. |
| `quick.status` | Every quick cue with its resolved colour, `on`, `held`, `paused`, plus `pads` (what the APC40 pads fire now). |

Readback: `runtime.quick {on, held}`, present only while the show has quick cues, and `runtime.running[].quick`. The quick commands are left out of the built-in assistant (`NOT_OFFERED`) because its tool list is at OpenAI's 128-tool limit; MCP has them all.

## APC40 pads

`controller.save {id:'apc40mk2', pads}` sets what the 40 pads mapped to `master.press` fire:
- `auto` (default): the quick cues while the show has any, else the masters.
- `quick`: always the quick cues. A pad without one is dark and does nothing.
- `masters`: always the masters, as before.

Read it back in `midi.status` `profile.pads` and `quick.status` `pads`. The desk sets it with the **APC40 pads** picker in the quick cues header.

In quick mode a pad shows its quick cue's colour: dim when off, full when on, pulsing while a flash is held. This is the same LED logic as the masters (`Midi.wanted`). The faders, track buttons and the other buttons still work on the masters.

## Stream Deck

With the Stream Deck module on, key N of an Elgato Stream Deck is the quick cue on pad N, named and coloured, by itself (docs/STREAM-DECK.md).

## Tests

`tests/quick-cues.test.mjs` covers:
- saving, validation, colours, and cleanup when a cue is deleted;
- toggle and flash behaviour, and no retiring;
- unlinking;
- the lock, named triggers, and staying out of the assistant;
- APC40 pad presses and LEDs in each pad mode (fake helper).

Not tested on the operator's APC40 yet.
