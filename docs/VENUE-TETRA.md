# Venue Tetra 12 and Tetra Bar profiles

Added 2026-12-03 from Venue's own manuals. Not patched or tested in the room yet.

| Manual | URL |
|---|---|
| Tetra 12 (original) | https://venuelightingeffects.com/wp-content/uploads/2024/06/Venue-Tetra12-Manual.pdf |
| Tetra 6 / 12 VI and VP | https://venuelightingeffects.com/wp-content/uploads/2024/09/Venue-Tetra-6-VP-12-VP-6-VI-12-VI-Manual.pdf |
| Tetra Bar (original, 2019) | https://venuelightingeffects.com/wp-content/uploads/2024/06/Venue-Tetra-Bar-Manual.pdf |
| Tetra Bar VI and VP (0624) | https://venuelightingeffects.com/wp-content/uploads/2024/09/Venue-Tetra-Bar-Manual.pdf |

The old and new manuals have the same DMX charts, so these profiles fit every version of each fixture.

## The 6-channel block

The Tetra 12's 6ch mode and each zone of the Tetra Bar use the same layout:

| Ch | Function | StageLight sends |
|---|---|---|
| 1 | Red 0–255 | colour red |
| 2 | Green 0–255 | colour green |
| 3 | Blue 0–255 | colour blue |
| 4 | Amber 0–255 | `amber`, or `white` when no amber is set (the desk's Amber slider) |
| 5 | Master dimmer 0–255 | `intensity` |
| 6 | Strobe 0–255 | always 0 (no strobe). Strobes are made with the dimmer, as on the rest of the rig |

## Profiles and addresses

| Profile | Fixture menu (I) | Addresses | Use |
|---|---|---|---|
| `tetra3` | `3c` | **3** | Tetra 12 or Tetra Bar as the venue's ETC ColorSource drove them: red, green, blue, no dimmer (StageLight scales the colour) |
| `tetra12` | `6c` | **6** | One Tetra 12 |
| `tetraBarZone` | `24` | **24 per bar** (4 zone fixtures at +0, +6, +12, +18) | Each zone separately: chases run along the bar. Recommended |
| `tetraBar` | `6c` | **6** | The whole bar as one light |

To patch a Tetra Bar in 24ch mode at address A, add four `tetraBarZone` fixtures at A, A+6, A+12 and A+18. Place them 0.25 m apart so they read as one bar in 3D. The next bar starts at A+24. Set the DMX address on the fixture with MENU until `d` shows, then UP/DOWN.

Do not use these modes:

* **5ch**: dimmer and strobe share channel 5 (0–127 dimmer, 128–227 strobe, 228–255 full).
* **28ch Tetra Control**: it has blank channels and no dimmer.
* **3, 4, 12 and 16ch**: they have no dimmer channel.

## Patching

Use `fixture.patch` / `lights_fixture_patch` with output disarmed, as for every other fixture. Encoded bytes are in `patch.report` / `lights_patch_report`. Venue lists 15° beam and 30° field for both fixtures. The 3D view draws a 15° beam (half-angle 7.5°), aimed at the fixture's `aim` point.

## Still to check in the room

* That channel 6 at 0 really means no strobe. The manual only says "0–255 0~100%".
* That amber and colour look right. The 3D preview treats amber as light orange.
* Which Venue model the operator calls "venu2 Tetra Bar". Both Tetra Bar manuals have the same charts, so the profile does not depend on it.

## On the venue rig (2026-12-03)

The venue's ETC ColorSource drove these units in `3c` mode, 3 addresses apart (ETC universe 1: 130, 133, 136, 147, 153, 160, 172, each red, green, blue). The ETC library has no Tetra type, so it used Venue "ThinTri" as a stand-in.

On the Hog, StageLight's values reach a fixture only when the Hog has that fixture patched, and the Hog's fixture type matters. Patch a matching **Venue RGB 3ch** type (red, green, blue), never a moving head or other stand-in, because the Hog's defaults for a stand-in type can override StageLight's values.

A universe 6 moving head moved when StageLight sent values to 6:319–354, so a head is addressed in that range. Keep the Venue units off it.
