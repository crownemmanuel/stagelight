#!/bin/zsh
# Run the live engine straight from this checkout, with the desktop app's show, settings and port (1460), so changes
# need only a desk reload (public/) or an engine restart (engine/), never a rebuild and install.
# The StageLight app attaches to an engine already answering on 1460 and leaves it as it is, so open the app afterwards
# for the window. Stop it with: kill $(cat "$HOME/Library/Application Support/org.salvation.stagelight/engine-dev.pid")
# Never restart it while output is armed without asking the operator (AGENTS.md, Engine stop).
cd "${0:A:h}/.."
DATA="$HOME/Library/Application Support/org.salvation.stagelight"
LIGHTS_DATA_DIR="$DATA" LIGHTS_PORT=1460 nohup node server.mjs >>"$DATA/engine-dev.log" 2>&1 &
echo $! >"$DATA/engine-dev.pid"
echo "Dev engine started (pid $!), log: $DATA/engine-dev.log"
