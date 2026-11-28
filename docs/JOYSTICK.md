# USB joystick

A USB joystick or gamepad steers **pan and tilt of the selected moving heads**, like the on-screen joystick in Position.
The operator's stick is a Logitech Extreme 3D Pro (USB 046d:c215).

## Turning it on

Settings → Modules → **USB joystick**, or `modules.set {joystick:{enabled:true}}` (`lights_modules_set`). Saved in the
show (`show.settings.modules.joystick`): `enabled`, `speed` (`fine` 0.025, `normal` 0.1, `fast` 0.25 of the range per
second at full deflection) and `invertY`. Read it back with `modules.status` (`lights_modules_status`) → `joystick`:
connected devices (name, USB vendor/product), speed, invertY, whether the stick is moving heads now, and a move count.
`runtime.joystick {name}` is there while one is connected (the desk shows it in Position).

## How it works

- The native helper (`stagelight-io`, `src-tauri/io`) reads joysticks with gilrs (IOHIDManager on macOS). Ops:
  `joystick.open` / `joystick.close`. Events: `{ev:'joystick', connected, id, name, vendor, product}` and
  `{ev:'axis', id, axis, code, value}` (value −1…1, up is +1), coalesced to one per axis per 16 ms and only on change.
- `engine/modules/joystick.mjs` keeps the main stick's X/Y (`LeftStickX`/`LeftStickY`). Past a 12% dead zone it runs a
  20 Hz timer that moves each selected moving head from where it points now (`advancePosition` from
  `public/joystick.js`, within the fixture's pan/tilt range) and sends `fixture.set {ids:[id], values:{pan,tilt}}`.
  At rest nothing runs and nothing is sent. Non-moving fixtures in the selection are skipped.
- The engine reads the stick, so it works whichever window is in front, also with the desk closed.
- The desk's web view does not see the joystick (macOS WebKit only passes game controllers, not flight sticks to the
  page). That is why the stick is read natively.
- **Buttons.** By default **button 3 selects the next moving head** of the selected group and **button 4 the previous
  one** (numbers as printed on the stick; the operator's Extreme 3D Pro, 2026-11-20). One head at a time, in group
  order, wrapping round, skipping fixtures that are not moving heads; with no group chosen it steps through every
  moving head. From a whole-group selection, next starts at the first head and previous at the last. It is a plain
  `selection.set`: no Highlight, nothing changes on stage, the group stays chosen, and the stick then steers that head.
- **Speed buttons.** **Button 6 = Fine, button 1 (the trigger) = Normal, button 5 = Fast** (operator, 2026-11-20). A
  press runs `modules.set {joystick:{speed}}`, so it is saved in the show and shows in Settings and in Position
  (`runtime.joystick.speed`). `Modules.apply` sets up again only the module whose settings changed, so a speed press
  never re-runs the sound set-up (which lets go of follow cues).
- **Quick select.** **Button 2 (the thumb button)** selects the whole `quickGroup` and makes it the active group
  (`selection.group`, as clicking its pill), so the stick, buttons 3/4, dial and hat then work on it. Default
  `audience` (Audience MH7s, 3101/3102, operator 2026-11-20); `all` = the whole rig. Settings → Modules → USB joystick
  → Quick-select group, or `modules.set {joystick:{quickGroup}}`. A group not in the show does nothing and logs it.
- **Base buttons 7–12.** Top row **8 / 10 / 12 = positions**, bottom row **7 / 9 / 11 = beam looks** (operator,
  2026-11-20). Actions: `home` (each selected moving head to its own calibration home; default on 8),
  `position:<point id>` (`point.recall` on the selection, fixtures without a stored pose skipped) and `beam:<beam
  preset id>` (`beam.apply` on the selection: prism, frost, focus, zoom, gobo; colour and position kept). Picked per
  button in Settings → Modules → USB joystick (dropdowns of the show's positions and beam looks). A position or look not
  in the show does nothing and logs it. On 2026-11-20 the operator's current audience-head aim was saved as position
  `audience-current` ("Audience · current") for button 12 and their beam as `audience-standard` ("Audience standard",
  MH7: zoom 1, focus 0.8575 from 3101, beam mode, all open) for button 11.
- Change the map with `modules.set {joystick:{buttons:{"3":"next","4":"back","1":"none"}}}` (actions: next, back,
  fine, normal, fast, group, home, position:<id>, beam:<id>, none); `modules.status` → `joystick.buttons` and `lastButton` read it back. The helper sends
  `{ev:'button', id, button, code, pressed}`; code is the HID usage, page 9 (0x90000) + the button number.
- **Dial (throttle) = intensity.** The base dial reports HID Generic Desktop Slider (`0x10036`): +1 at the dial's 0, −1
  at its 100 (measured 2026-11-20: +0.99 … −0.96), flipped to 0–100% with 2.5% at each end counting as 0/100
  (`dialLevel`). It sets the intensity of the selected fixtures (any type) with `fixture.set`, but only once it is moved
  and only after it **picks up** their level (the first selected fixture's programmer value, else what is on stage):
  until the dial passes that level, nothing changes, so the lights never jump. A new selection must be picked up
  again. Taking over ends Highlight (`highlight.set {enabled:false}`), which holds the selection at full on top of the
  programmer and would hide the level (found live on 2026-11-20). Limits (face lights 12%), master and blackout still apply. One `fixture.set` is in flight at a time; only the
  newest value waits. `modules.set {joystick:{dial:'none'}}` turns it off; `modules.status` → `joystick.dial`
  {action, level, pickedUp, moves}.
- **Top hat = zoom and focus.** The hat is four on/off switches (gilrs `DPadUp/Down/Left/Right`, measured 2026-11-20),
  not an analog stick, so it works while held: up/down moves **zoom**, right/left **focus**, of the selected fixtures
  that have them (zoom: MH7, Colorado; focus: MH7, Rogue, 7R, 200W). The rate follows the speed buttons: full range in
  20 s (Fine), 5 s (Normal), 2 s (Fast); a tap is one 50 ms step. A 20 Hz timer runs only while a direction is held.
  Fixtures at the same value share one `fixture.set`. `modules.set {joystick:{hat:'none'}}` turns it off;
  `modules.status` → `joystick.hat` {action, held, moves}.
- The twist (Rz, `RightStickY`) is not mapped yet.

## Tests

`tests/joystick-module.test.mjs` (fake helper `tests/fixtures/fake-io.mjs` reports an Extreme 3D Pro) and
`tests/joystick.test.mjs` (stick maths). Button numbers were read from the operator pressing them on 2026-11-20 (3 = next, 4 = previous). On 2026-11-20 the real helper reported the operator's stick
(`Extreme 3D pro`, vendor 1133, product 49685) and its X/Y axes on this Mac.
