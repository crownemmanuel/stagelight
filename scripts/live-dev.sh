#!/bin/zsh
# Run the live engine straight from this checkout, with the desktop app's show, settings and port (1460), so changes
# need only a desk reload (public/) or an engine restart (engine/), never a rebuild and install.
# The StageLight app attaches to an engine already answering on 1460 and leaves it as it is, so open the app afterwards
# for the window. Stop it with: kill $(cat "$HOME/Library/Application Support/org.salvation.stagelight/engine-dev.pid")
# Never restart it while output is armed without asking the operator (AGENTS.md, Engine stop).
cd "${0:A:h}/.."
DATA="$HOME/Library/Application Support/org.salvation.stagelight"
# The native helper (sound, MIDI, APC40, joystick): this checkout's own build if there is one, else the installed app's,
# so the controllers keep working after a clean build folder (2026-12-17: the dev engine said the helper was not installed).
APP_IO=/Applications/StageLight.app/Contents/MacOS/stagelight-io
if [[ -z "$LIGHTS_IO_BIN" && ! -x src-tauri/target/release/stagelight-io && ! -x src-tauri/target/debug/stagelight-io && -x "$APP_IO" ]]; then export LIGHTS_IO_BIN="$APP_IO"; fi
LIGHTS_DATA_DIR="$DATA" LIGHTS_PORT=1460 nohup node server.mjs >>"$DATA/engine-dev.log" 2>&1 &
echo $! >"$DATA/engine-dev.pid"
echo "Dev engine started (pid $!), log: $DATA/engine-dev.log"
