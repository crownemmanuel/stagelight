# Running cues, pause, release and Highlight

Added 2026-10-28 at the operator's request: once a cue was started there was no way to stop just that cue.

## Running cues

Several cues can run at once. The newest is on top.

- **Who owns a fixture.** A fixture follows the newest running cue that uses it, through the cue's look entries or the groups its tracks name. Fixtures a new cue does not use keep following the older cue, so starting a movers cue over a colour look leaves the colour look on everything else.
- **Retiring.** When newer cues use every fixture of an older cue, the older cue has nothing left to show and is retired automatically. Stepping through full-look cues therefore behaves exactly as before, and the stack stays small (at most 8 running cues).
- **Masters keep their cues.** A cue started by a master (its key or fader, docs/MASTERS-AND-SCENES.md) is never retired for being covered: it stays underneath while its master holds it, ready to show again when the covering cue goes or a flash bumps it.
- **Same cue twice.** Starting a cue that is already running restarts it on top; it is never stacked twice.
- **End of a cue.** A non-looping cue that reaches its end leaves the stack; its fixtures fall back to the cue underneath, or go to zero with positions held when nothing else is running.

## Commands (UI, API and MCP share them)

| Command | MCP tool | What it does |
| --- | --- | --- |
| `cue.pause {paused, id?}` | `lights_cue_pause` | Freezes one running cue exactly where it is (moving heads stop mid-sweep); `paused:false` continues from that point. Default: the newest cue. |
| `cue.release {id?, fade?}` | `lights_cue_release` | Stops one running cue and keeps the others. Its fixtures crossfade (default 1.5 s) to the next older cue that uses them, or to zero with positions held. Manual overrides and programmer effects stay. |
| `cue.stop {fade?}` | `lights_cue_stop` | Stops everything, as before. |
| `highlight.set {enabled}` | `lights_highlight_set` | Hog-style Highlight, below. |

`runtime.running` lists every running cue, newest first: `id`, `name`, `top`, `paused`, `elapsed`, `duration`, `loop`, `hold`, `fixtures` (how many it uses), `page`, `entry`. `runtime.playback` is still the newest cue.

## Desk

The controls live on the cue list itself. While a cue runs, its play (or GO) button becomes **Pause** and a **Stop** button appears beside it. While paused, the button shows **Play** to resume. Stop releases only that cue; the stop button next to GO stops all running cues.

## Highlight

The Highlight button (Shift+H since 2026-10-29; H is master 6) works like the Hog Highlight key. While it is on, every selected fixture shows full intensity, open white (wheel colour overrides dropped so the wheel resolves to white) and open beam: gobo 0, no gobo shake, no prism, no frost, optical mode beam (the verified MH7 open beam). Position, zoom and focus are unchanged. It follows the selection live, so touching another fixture highlights that one instead.

Highlight is applied after the programmer, so it is never recorded into cues, saved in the show or seen by look reports. The master and blackout still apply. It reaches the rig only while output is armed.

## Cues with only some parts — 2026-11-01

A cue can carry `only`: any of `intensity`, `color`, `position`, `beam` (the attribute families in `ATTRIBUTE_FAMILIES`, like the Hog's I/C/P/B record masks). On its fixtures it plays only the attributes it recorded in those parts. Everything else comes from the full cues, masters and scene below it. Such a cue never takes a fixture over completely, so it never retires the look underneath. Among several, the newest wins, and highest-precedence masters' come last.

- **Save dialog:** choose **Whole look** or **Just my changes**, and tick Intensity / Colour / Position / Beam.
  - "Just my changes" saves a new cue holding only the programmer's changes (`cue.record {changes:true}`).
  - Unticking parts records only the ticked ones (`cue.record {only:[…]}`), for new, update and replace.
  - Update a scene always saves everything.
- **Example:** a drum hit that lifts the heads' intensity and keeps the song's colours and positions. Save the intensity change with only Intensity ticked, and put it on a master with a sound trigger.

## Release fade — 2026-11-01

A cue can carry `releaseFade` (seconds). Stop, or `cue.release` without a `fade`, settles it back over that time instead of 1.5 s. Worship · circle and R3 fan loop use 4 s, so the heads glide home rather than snapping back.

## Path, breathe depth and following the BPM — 2026-11-01

- **Path** (`effect: "path"`, position layer): flows through saved positions (`params.points`, 2–16, in order, looping) on a Catmull-Rom curve. It passes every point without stopping, and only slows where a head turns round. `params.lap` is the seconds per lap at speed 1. R3 fan loop uses it: R3 fan · up → down → spread, a 10 s lap. A position used by a path cannot be deleted.
- **Breathe depth** (`params.depth`, 0–1, default 0.92): how far a breath dips. Grid pulse uses 0.45, so it swells and softens but never goes off.
- **Following the BPM:** a cue with `bpm` plays at live tempo ÷ bpm, so tap tempo speeds up or slows down its effects, movement and loops. On the desk, right-click a cue row and choose **Follow BPM** (writes the current tempo, or 120, as the cue's bpm) or **Stop following BPM**. The same menu has **Remove from this page**, which keeps the cue in the Library. Over MCP, use `cue.save` with or without `bpm`, and `page.save`.
- **Order with full cues:** a part cue plays over the full cues older than it. A newer full cue, such as Worship · closing, takes its fixtures back, and a part cue whose fixtures are all taken retires.

## Own speed — 2026-11-01

`cue.speed` (0.1–8) is a cue's own rate. With `bpm` it multiplies the tempo rate (tempo ÷ bpm × speed); without `bpm` the cue ignores the global tempo and plays at that speed alone. The master popup has **Follow the global tempo** (sets or clears the cue's bpm) and **Speed ×** (0.25–4). Both are saved on the master's cue and change a running cue at once, rebased so it never jumps.
- **Waves:** in a part cue, a fixture driven only by tracks takes the cue's parts only while one of its tracks is running. So a wave (e.g. Praise · grid wave) leaves the waiting fixtures in whatever colour and level the look gives them.

## Release all on a page — 2026-11-01

The stop button beside the page name in Show mode (and `page.release {id, fade?}` / `lights_page_release`) releases every running cue on that page, its looks and the effects layered on them, with a 1.5 s fade by default. Masters' held flashes and other pages' cues keep running.

## Editing a running cue — 2026-11-01

`cue.save` reaches every running copy of the cue at once: its look, tracks, tempo and speed. It keeps the copy's position, so the rig shows the edit without a re-GO and without a jump. A Note step chase keeps its light, and a saved preview of the cue updates too. Before, a running cue kept its old values until the next GO.

## Blind GO previews — 2026-11-01

Blind means nothing you do reaches the stage. In Blind, the desk's **GO** (and Space) previews the next entry of the cue list (`preview.cue {page, entry}`) instead of playing it, and the button reads **PREVIEW**. Each further GO previews the entry after it. **Send to live** in the banner, or **Shift+Space**, plays the previewed cue live (`preview.go_live`). Masters, sound triggers and `page.go` from OSC, MCP or Companion stay live; agents preview with `lights_preview_cue`. The operator expected Blind to keep GO off the stage (2026-11-01).

## Mark: move in dark — 2026-11-28

Like Hog 4's mark cues. The operator saw Hill come up with its MH7 gobos and colour wheels changing (passing other colours before green) and the heads swinging into place. A marked cue-list entry fixes that: its lights get ready while they are still dark.

- **Before the GO.** While the entry before a marked one is running (it is the active page's current entry), every fixture the marked entry uses that has been dark for 0.5 s takes that entry's colour, position and beam (its state at time 0). It stays at zero, so nothing shows. A part cue (`only`) presets only its own parts.
- **At the GO.** Fixtures that were dark in the outgoing look take the new colour, position and beam at once, and only their intensity fades. Without mark, `blendState` crossfades colour and pan and switches gobo, prism and wheel slots halfway through the fade, in view.
- **Fade to dark.** On a marked GO, a lit head controlled by the incoming cue holds its last programmed pan and tilt while the incoming level is zero. An outgoing orbit can keep running underneath without pulling the beam across the stage. The first zero frame still holds that aim. The next frame uses the incoming look, and a subsequent marked entry can then preset its own aim after the usual dark interval. A new GO replaces the hold immediately. There is no delayed GO or extra follow. Lit-to-lit movement and unmarked fades keep their normal crossfade.
- **Excluded from advance presets.** Fixtures driven by a running cue's track or a programmer effect (a chase's off steps are not "dark"), fixtures with programmer values, and Highlighted fixtures. A fixture that lights up stops being marked at once.
- **Not saved anywhere else.** The mark is applied to the output frames only. `engine.programmed`, recording, release fades and look reports never see it. Fixtures lit in both cues still crossfade as usual: that is a deliberate live change.
- **Limit.** It only knows the next entry of the cue list that is running. Masters, scenes and cues played from the Library are not marked.

| Command | MCP tool | What it does |
| --- | --- | --- |
| `page.mark {id, entries?, mark}` | `lights_page_mark` | Marks (or with `mark:false` clears) entries; without `entries`, the whole page. Saved as `entry.mark` in the show; `page.save` takes `mark` on an entry too. |

Readback: `runtime.stack.next` has `mark:true` and `marked` (how many fixtures are moved in dark right now). The built-in assistant sets `entry.mark` through `page.save` (its tool list is full).

On the desk, a marked entry shows a blue **Mark** badge. Right-click a cue row: **Mark: move in dark before this cue** / **Stop marking**. Right-click a page: **Mark every cue (move in dark)** / **Stop marking every cue**.

## Releasing one page, and pages that release the others (2026-12-08)

* **Releasing one page or cue.** `page.release {id, fade?}` and `cue.release {id, fade?}` let go of one page's running cues, or one cue, while everything else keeps running. Both are now trigger commands (`trigger.save`), and LiveStage can send them as OSC: `/stagelight/page/release s:page [f:fade]` and `/stagelight/cue/release s:cue [f:fade]`. Use these, not `cue.stop` (which stops everything), to end an old page's looping effect.
* **Release other pages.** Set `releaseOthers: true` on a page, or on one entry to override the page. A GO on it first releases every cue running from other pages, with the entry's fade. Library and master cues (no page) and held flashes stay. A new section then never inherits an old page's looks or effects, such as a looping position effect making fixed positions "dance".
* **Unlayered effects keep position.** A track with no `layer` whose effect does not move heads (`static`, the colour and intensity effects) keeps the pan/tilt under it. Until 2026-12-08 it rebuilt position from each head's home, so every flash of a static track jumped moving heads to home and back. Position effects (sweep, orbit, figure8, path, ballyhoo) and `params.pointA` still set position.

## Notes: a MIDI part in one track (2026-12-08)

The `notes` effect (layer `intensity`) plays a list of hits from one track, instead of one track per note:

```json
{"fixtures":["401","402","403","404"],"effect":"notes","layer":"intensity","start":0,"duration":32,"fadeIn":0,"fadeOut":0,
 "params":{"brightness":1,"attack":0.02,"decay":0.25,
  "events":[{"t":0.0,"d":0.1,"i":0},{"t":0.5,"is":[1,2],"v":0.7},{"t":1.0}]}}
```

* **One event per note.** `t` is the start in seconds from the track's start. `d` is how long the note is held (default 0). `i` is one fixture, as an index into the track's fixture order; `is` is several. With neither, the note hits every fixture. `v` is the level, 0–1 (default 1).
* **Hit shape.** Each hit rises over `attack`, holds for `d` (at least the attack), then falls to 0 over `decay` (default 0.15 s). Overlapping hits on one fixture take the loudest, never summing past full.
* **Colour and level.** On a lit look the hits modulate its level, and the colour comes from the look underneath. On dark fixtures they rise from dark, at `brightness`.
* **Limits.** Up to 8,000 events per track. The events are sorted once and searched, so 4,000 notes cost well under the 4 ms tick budget (tested in `tests/notes-effect.test.mjs`).
* **Tracks per cue.** A cue now takes up to 256 tracks (was 64).
* **Fade fix.** An intensity-layer effect on a dark fixture now rises with the track's `fadeIn` and falls with its `fadeOut`. Before 2026-12-08 it jumped straight to full and the fades never ramped. On a lit fixture it still blends between the fixture's level and the effect.
