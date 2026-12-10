# Manual takeover

Manual takeover is the operator's SOS for when the show goes out of sync and they want to run it by hand. StageMics uses the same name and behaviour, and LiveStage will later. It is not "blind", which means something else in lighting.

## Using it

* **Turning it on:** press **Manual takeover** in the top bar. It takes effect immediately, with no confirmation, and the button turns red.
* **While it's on,** a red banner shows how many commands were ignored and the last one, for example: **MANUAL TAKEOVER**: commands from LiveStage and other apps are ignored · 3 ignored, last: GO Act 1 · cue 4 Sunrise from LiveStage (172.16.10.12).
* **Turning it off:** press **Follow remote commands again**, in the banner or on the button, and confirm. From then on, outside commands are taken as usual. **Nothing that was ignored is replayed.**
* **After a restart,** it is still on. The switch is saved per computer in `<data>/manual-takeover.json`, never in the show. The ignored count starts again from zero.

## What is ignored, and what keeps working

| Ignored while on (counted and logged) | Keeps working |
|---|---|
| OSC from LiveStage or any other app: GO, back, stop, triggers, masters, blackout, master… (`/stagelight/*`, legacy `/lights/*`) | The operator's own desk: every button, key, fader and command |
| Other computers over HTTP (Settings → Other computers, port 1462) | APC40, joystick and sound triggers (the operator's own controls) |
| MCP agents on this Mac or over ssh (they send `x-stagelight-agent`) | Reads: status, schema, overview, catalog, look reports |
| The built-in assistant's tool calls | OSC `/stagelight/ping` → `/stagelight/hello`, `/stagelight/catalog`, Look Link look requests, feedback and preset lists |
| Another StageLight's **Take over** (this desk keeps its output) | StageNet discovery, wall video, cloud sync started at the desk |

"Would change the show" means any command that is not a read (`mutates` or `live` in `engine/spec.mjs`). `agent.hello` still goes through, so a connected agent stays listed.

## How senders see it

* **OSC.** The ignored message gets `/stagelight/error s:address s:"Manual takeover is on in StageLight: … was ignored. Only the operator at StageLight can turn it off."` The network log row shows `ignored · manual takeover`. `/stagelight/hello` carries a 7th argument, `i:manualTakeover` (1 while it's on), so LiveStage can show "StageLight is in manual takeover" while the link keeps answering.
* **HTTP and MCP.** The command fails with `blocked: {code: "takeover"}` and no override: there is no way past it from outside.
* **Readback.** `status` → `runtime.takeover {on, since, ignored, last:{what, from, at}}`. The MCP brief runtime includes it while it is on.

## Command

`takeover.set {on}` / `lights_takeover_set`:
* **Turning it on** is allowed from anywhere, because it only restricts.
* **Turning it off** (`on:false`) is refused from MCP, OSC, other computers and the assistant: *"Only the operator at StageLight can turn Manual takeover off."*
* **The performance lock** does not block it.
* **The built-in assistant** is not offered it (the 128-tool limit).

## Code

* `engine/takeover.mjs`: the saved switch, the ignored count and log (at most once a second per command and sender), and `describeCommand` (a command in words).
* `Engine.takeoverGate`: called for every command that has an origin. `remote` (other computers) and `origin` (`osc`, `agent`, `assistant`) are passed by `server.mjs`; no origin means the operator's own controls. A new way for outside commands to come in must pass an `origin`.
* Senders are named by `Engine.originName`: an app StageNet knows at that address, the agent's client name, "the assistant", or the IP.
* Tests: `tests/manual-takeover.test.mjs`. Its engines use a stand-in output, and the last test fails if anything armed output or sent while armed. No socket is opened.
