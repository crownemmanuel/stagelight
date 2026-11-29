# Vertical fog (V-Fog) — 2026-11-29

**Four units, named and placed (operator voice note, later the same day).** Only four exist. 2302–2304 were deleted (`fixture.delete`). Left and right are the operator's, facing the stage (right = −X), the same as the rest of the show (corrected the same day: they were first placed mirrored).

| ID | Name | Hog patch | Where |
| --- | --- | --- | --- |
| 2301 | V-Fog top | 4:279 | Upstage on the operator's right, under the grid, facing down |
| 2305 | V-Fog back | 6:298 | Upstage on the floor, centre of the video wall |
| 2306 | V-Fog front L | 6:305 | Downstage on the operator's left, beside the staircase |
| 2307 | V-Fog front R | 6:312 | Downstage on the operator's right, beside the staircase, a little apart from the MH7 there |

Group `fog-jetts` (**V-Fog**) is a parent group of four one-unit groups, `vfog-top`, `vfog-back`, `vfog-front-l` and `vfog-front-r`, so the operator can open it and select any single unit, or all four from the parent. The 3D positions are approximate (top `[-6, 6.2, -3]`, back `[0, 0, -3.8]`, front L `[7, 0, 2.2]`, front R `[-7, 0, 2.2]`).

**Fog is a level (operator, later the same day).** Ch1 carries the `fog` level (0–100 % → 0–255), independent of the LEDs: `intensity` and colour set red/green/blue/amber, and ch7 stays at 255. Fog no longer waits for the light level. Instead, every dark state stops it in the engine: blackout and disabled fixtures (and the grand master scales it) in `finish`, kills, fades to dark, a finished or released cue (`darkFrame` for held frames), and disarm. **Flash fog** (`fog.flash {on, ids?|group?, seconds?}` / `lights_fog_flash`, desk button under the Fog slider) gives full fog until it is pressed again, or for `seconds` (default 30, max 300). It is live only and never recorded; blackout, the grand master and kills still stop it. Read it back with `runtime.fogFlash`. The rules below about fog needing the level above 0 are superseded.

**Update, same day: Hog DMX output photos.** These are unbranded units the operator just got. The Hog drives them with its "Fog Fury Jett 7ch" type. Photos of the Hog's DMX Output screen (unit 2305 at 6:298, in `hog-photos/` via `scripts/hog-capture.mjs`) show what the Hog sends: everything off = `0 0 0 0 0 0 255`; Red full = `0 255 0 0 0 0 255`; Fog full = `255 255 255 255 0 0 255`. Fog is ch1 255. On the Hog, colour and brightness are one (its I Red/Green/Blue), and ch7 always stays at 255. StageLight now sends RGB/amber = colour × level (colour and level stay separate on the desk), ch7 = 255, and ch1 = 255 while fog is on and the level is above 0. For fog with no light, set the colour to black at any level. The ADJ manual below matches the channel order, but is not this unit's documentation.

The operator's Hog has a "Fog Fury Jett 7ch" type (Fixture Builder photo 2026-11-29). The fixture is made by **ADJ**, not Chauvet. Its layout matches ADJ's manual (Fog Fury Jett User Manual 2022-03-16, page 13, 7-channel column): <https://www.adj.com/cdn/shop/files/ADJ_Fog_Fury_Jett_-_User_Manual_2022-03-16.pdf>

| Ch | ADJ manual | Hog label | StageLight |
| --- | --- | --- | --- |
| 1 | Fog: 0–15 off, 16–31 colour macro preview, 32–255 max fog + colour | Sub Intensity 1 | `fog` > 0 **and** intensity > 0 → 255, else 0 |
| 2–5 | Red, Green, Blue, Amber 0–100 % | I Red / Green / Blue / Amber | `color` RGB, `amber` |
| 6 | Strobe: 0–31 off, 32–95 slow→fast, 96–159 pulse, 160–255 random | Strobe | held at 0 (off) |
| 7 | Master dimmer 0–100 % | "Strobe" fixed at 255 | `intensity` |

- **Fog is on/off.** Every value from 32 to 255 is "max fog", so `fog` is a switch: any value above 0 fogs.
- **Safety.** Ch1 fogs only while the unit's intensity is also above 0. Blackout, the grand master, kills, limits, a finished cue (held at zero) and disarm (zeroed frames) therefore always stop the fog. Highlight shows the unit at full but turns its fog off.
- **LEDs.** The manual says colour and RGBA only work while fog is active. A unit at a level with fog off shows no light.
- **Warm-up.** About 9 minutes after power-on before it can fog.
- `fog` is in the **intensity** record family (Hog I/C/P/B masks), so recording intensity records fog too.
- **Desk.** Selecting a Jett shows **Fog off / Fog on** under Intensity. **MCP / API:** `lights_fixture_set {ids, values:{fog:1, intensity:1}}`; cues carry `fog` in look values. Read back `status {only:["frames"], ids}` → `fog`.

## Patch (from the Hog patch sheet photo, 2026-11-29)

| ID | Hog patch |
| --- | --- |
| 2301 | 4:279 |
| 2302 | 4:286 |
| 2303 | 5:483 |
| 2304 | 5:498 |
| 2305 | 6:298 |
| 2306 | 6:305 |
| 2307 | 6:312 |

Group `fog-jetts` (“Vertical fog”). Hog universes 4–6 → Art-Net 3–5, like the rest of the show's mapping. **Placement is provisional:** the units sit in a row on the stage floor (Z 1) until the operator gives their real positions. The operator also needs to confirm each unit is set to `d7` (7-channel mode) on its own menu.

## DMX test — 2026-11-29

The operator reported that fog on did not fog, although StageLight was sending ch1 = 255 (fog) and ch7 = 255 (dimmer) to every unit, on the Art-Net universes the R3s and MH7s use. To find what the units respond to, any fixture can now be sent raw values:

- **Desk:** select the units → Intensity → **DMX test**: one box per channel. Type values, then **Send** or **Clear**. An empty box keeps what the show sends.
- **MCP / API:** `dmx.test {id, channels:{"1":255,"7":255}}` (`lights_dmx_test`) and `dmx.clear {id?}` (`lights_dmx_clear`). Read back with `runtime.dmxTest`.
- The values go out over everything (cues, programmer, blackout) while output is armed. They are never saved or recorded, and disarm clears them. Not offered to the built-in assistant (tool limit).
- **Things to check when a unit does not fog:** its display shows `d7` and the address in the patch table above; it is warmed up (about 9 min) with fluid in it; and the Hog is not also outputting to the same universe.

## 3D view — 2026-11-29

While a V-Fog's fog level is above 0, the 3D view draws a smoke column: twelve soft sprites (one shared canvas texture) that rise from the floor units, or fall from V-Fog top (hung above 3 m), and grow and fade. The column is tinted by the unit's LED colour × level and grows with the fog level. With haze in the room (the haze slider) and the LEDs lit, a soft ray in the LED colour also shows along the column, using the shared haze cone. No scene light is added, and the view keeps redrawing only while some fog is on (`Stage.drawFog` in `public/stage.js`).
