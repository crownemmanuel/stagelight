# Hog capture (dev tool, not in the app) — 2026-11-29

**Photos (main use).** The operator photographs the Hog's DMX output screen: the defaults first, then one photo per action, each with a label ("2305 fog on"). Type the label, then press **Add photos** (or drop photos on the page). Or press **Use camera** for a live preview and **Take photo** (pick the camera from the list when there are several). The live camera works on localhost or HTTPS only; on a phone over `--lan` (plain http), **Add photos** opens the phone's camera instead. They are saved in order as `NNN-label.jpg` in `~/Library/Application Support/org.salvation.stagelight/hog-photos/`, with `index.json` listing number, file, label and time; labels can be edited and photos deleted on the page. `--lan` also serves the page on the Mac's network address, so a phone on the same network can take and upload the photos directly. The agent reads `index.json` and opens the images in order.

**Art-Net capture (optional).** Folded below the photos:

A small dev webpage that listens to the Art-Net DMX the Hog sends and saves labelled snapshots, so an agent can read exactly what the Hog outputs for each action (first use: the Fog Fury Jetts, which did not fog from StageLight's profile). It lives in `scripts/`, which the desktop app does not bundle, and sends nothing.

```bash
node scripts/hog-capture.mjs
```

Open <http://127.0.0.1:1499> (or start `hog-capture` from `.claude/launch.json`). Options: `--port`, `--show <show.json>` (default: the app's venue show, read only, to name fixtures), `--out <file>` (default `~/Library/Application Support/org.salvation.stagelight/hog-captures.json`).

1. **Start listening.** It binds UDP 6454 on all addresses with address reuse, so it can run next to the armed desk.
2. Snap the **defaults** first, then do one action on the Hog and snap it with a label ("2305 fog on"), and so on. Values that changed since the previous snapshot are highlighted.
3. The agent reads `hog-captures.json`: each snapshot holds every patched fixture's channel values (`dmx`, channel 1 first) and every non-zero channel per universe.

**The Hog must send Art-Net to this Mac.** If nothing arrives, set the Hog's Art-Net output for those universes to broadcast, or add this Mac's address (10.0.0.50) as a unicast destination.
