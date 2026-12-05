# Cross Way church fixture profiles

Added to the main release on 2026-12-05 (v0.9.2) so the Cross Way show opens in the same StageLight as the Salvation show. They came from the separate Cross Way redesign (worktree `cross-way-3d-redesign-ccd2f1`, docs/CROSS-WAY-PATCH.md there); only the profiles were brought over, not that build's church 3D venue.

| Profile | Fixture | Channels | Status |
|---|---|---|---|
| `megahex6` | ADJ Mega HEX Par, 6ch: R G B W A UV | 6 | From ADJ's manual (06-19-2023, pp. 16–18). No dimmer: intensity scales the colours; amber and UV held at 0. |
| `megahex11` | ADJ Mega HEX Par, 11ch | 11 | From the manual: R G B W A UV, master dimmer 7, strobe 8 = 255 (LED on) while lit, program 9 = 0 (dimming mode), 10–11 = 0. |
| `tetrabar12` | Tetra bar (myDMX library, 12ch) | 12 | Layout unconfirmed: preview only, never sent. |
| `alsbar9` | ALS LED bar 18x10W 4-in-1 (myDMX, 9ch) | 9 | Layout unconfirmed: preview only, never sent. |
| `megapar3` | Mega par (myDMX, 3ch) | 3 | Layout unconfirmed: preview only, never sent. |
| `jcyw11` | JCYW 90W moving head (myDMX, 11ch) | 11 | Layout unconfirmed: preview only, never sent. Counts as a moving head (pan 540°, tilt 270°); floor-mounted below 2 m like the MH7s. |

The four unconfirmed profiles have no channel encoding at all, and their fixtures are saved `verified:false`, so nothing is ever sent to them. Never guess their channels: add an encoding only from a manufacturer chart or a console's DMX output.
