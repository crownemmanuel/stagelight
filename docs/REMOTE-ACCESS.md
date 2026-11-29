# Other computers: reaching StageLight from another computer

StageLight's engine normally answers only the Mac it runs on. **Settings → Other computers** is one switch that lets computers on the same network reach it, with an optional code. There is no allowlist and no key to copy: once it is on, the other computer only needs this Mac's IP address (shown in the same section).

| Who | Sends to | What to type on the other computer |
| --- | --- | --- |
| LiveStage (cues, triggers, catalog) | OSC, UDP **1461** | Settings → StageLight: host = this Mac's IP, port 1461 (and the code, if set) |
| LiveStage wall video | WebSocket **1455** `/wall/in` | Nothing more: it is let in by the same switch |
| Agents (Claude Code, any MCP client) and other apps | HTTP **1462** | `LIGHTS_URL=<this Mac's IP>` (and `LIGHTS_CODE=<code>`) for `mcp/server.mjs` |

## Turning it on

Settings → **Other computers** (or *Other computers* under ☰ → Network & triggers → Allow other apps to trigger, the same switch), or `lights_remote_configure {enabled:true}` from an agent on the show Mac.

1. Switch it on. The section lists this Mac's addresses, each with what LiveStage and agents should use. Copy one.
2. Optional: a **code** of 4 to 12 digits, like `345677`. Type one and press *Save code*, or press *Make one*. *No code* removes it. With no code, any computer on this network can connect.
3. Optional: *Let other computers run the live rig while output is armed*. This only concerns HTTP commands (agents and apps). LiveStage's OSC cues always work, as before.
4. The HTTP port (1462) is under *Port*; `LIGHTS_REMOTE_PORT` overrides it, for dev engines and tests.

The settings live on this Mac in `<data>/remote-access.json` (owner-only). They are never in the show, its versions or exports. The code is kept there as typed, so the desk can show it to the operator; it is never sent to another computer, and never written to the log.

**What "same network" means.** A private address (`10.x`, `172.16–31.x`, `192.168.x`, `169.254.x`), a Tailscale address (`100.64.0.0/10`), loopback, or an address on one of this Mac's own subnets. Anything else (the internet) is refused with no reply.

## The code

When a code is set, each other computer sends it once; its address is then let in until the code changes, the switch goes off or the engine restarts.

| Path | How the code is sent |
| --- | --- |
| OSC | `/stagelight/ping i:replyPort s:code` (the code as a text argument). Until then every message gets `/stagelight/error s:address s:"This StageLight needs its code…"`; a wrong one gets `"Wrong code…"`. |
| HTTP | `Authorization: Bearer <code>` or `x-stagelight-code: <code>` (the MCP server sends `LIGHTS_CODE`). 401 without it. |
| Wall video | `ws://<IP>:1455/wall/in?code=<code>`, or nothing when the same computer already sent the code by OSC ping. |

Five wrong codes in a minute lock that address out for 60 s (HTTP 429, OSC error). An address let in by one path is let in for the others (LiveStage's ping also opens its wall video).

## Connecting an agent

On the other computer, get a copy of this project (any StageLight checkout of the same version; the MCP server has no dependencies, only Node 22+):

```bash
claude mcp add stagelight-show -e LIGHTS_URL=10.0.0.50 -- node /path/to/stagelight/mcp/server.mjs
```

With a code, add `-e LIGHTS_CODE=345677`. *Copy agent command* in Settings fills both in. JSON clients: `"command": "node", "args": ["/path/to/stagelight/mcp/server.mjs"], "env": {"LIGHTS_URL": "10.0.0.50", "LIGHTS_CODE": "345677"}`.

- `LIGHTS_URL` may be a bare IP, `http://IP` or `http://IP:1462`. For another computer, a missing port (or the desk's own 1460, which only answers its own Mac) becomes 1462.
- `LIGHTS_KEY` is still read as the code (the old name).
- The agent shows up on the desk as connected, named `<client> · remote <its address>`, and in Settings → Other computers with its command count and last command.

### Over ssh instead (opens nothing)

The MCP server is a stdio program, so it can also run **on the show Mac** through ssh and talk to the engine on loopback, with Other computers off:

```bash
claude mcp add stagelight-show -- ssh user@show-mac "cd ~/stagelight && node mcp/server.mjs"
```

This needs Remote Login (System Settings → General → Sharing) and an ssh key. Use it from outside the venue, through a VPN rather than forwarding port 22.

## What other computers can and cannot do

HTTP commands go through the same engine command and queue as the desk and local agents (`Engine.command` with `{remote:{ip}}`), after these checks (`remoteRefusal` in `engine/remote.mjs`):

- **Never from another computer** (`REMOTE_REFUSED`): everything in the assistant's `HUMAN_ONLY` set (arming output, `resume.apply/dismiss`, `show.import`, `show.open`, `show.folder.set`, `show.restore`, `show.reveal`, `show.autosave`, `performance.lock`, `output.configure`, `network.configure`, `modules.reload`, `controller.reset`), plus `remote.configure` and `assistant.configure`. `schema` and `agent.hello` stay open because an MCP client needs them.
- **Live HTTP commands while output is armed** are refused unless the operator ticks *Let other computers run the live rig* (`allowLive`, default off). Build, record and preview (`lights_preview_cue` is visualizer only) are always allowed.
- **OSC** keeps its own limits: it can GO, trigger, stop, black out and so on, but never arm output or edit the patch.
- **The performance lock** refuses show edits from other computers as it does locally.

Every HTTP command is in the audit log with its address: `Remote 10.0.0.60 · cue.play`, `Remote 10.0.0.60 · output.arm refused`. Reads and high-rate live controls are tallied once a minute per address. Refused addresses and wrong codes are logged once a minute per address.

## The HTTP listener

It is a separate `http` server on `0.0.0.0` (`engine/remote.mjs`, started from `server.mjs`). The desk's own server is unchanged: still `127.0.0.1` only, with its host and origin checks, and its session token never goes to another computer. Nothing listens on 1462 while the switch is off. Each request is checked in this order: no `Origin` header (403, so a web page open on a laptop on the show network cannot reach it), switch on (503), same network (403), code if set (401, 429 when locked out). It answers only:

| Request | Answer |
| --- | --- |
| `POST /api/command` `{command, args}` | The command's result, with the **brief runtime** an MCP client uses (`mcp/brief.mjs`), never every fixture's frame. Bodies up to 32 MB. |
| `GET /api/schema` | The command schema. |
| `GET /api/session` | `{version, build, remote:true}`. **No token.** |

It serves no desk, no event stream, no media and no show download. Each response closes its connection.

## Security notes

- **No encryption.** The code and every command travel in clear. Keep it to the show network, or use a VPN such as Tailscale between sites. Never forward these ports from the internet.
- With no code, anyone on the show network who knows the IP can GO cues (and, over HTTP, edit the show). Set a code on a shared venue network.
- Arming output, unlocking and opening shows always need a person at the show Mac. ArtDMX has no acknowledgment: a command reaching the engine does not prove the rig responded.

## Commands

- `remote.status` / `lights_remote_status`: on/off, listening, error, HTTP port, `oscPort`, `wallPort`, this Mac's addresses with what to use (`osc` host:port, `http` URL, `wall` URL), `hasCode` and the code (only to a caller on this Mac), `allowLive`, the computers seen (address, client name, `via` osc/http, `connected` = seen in the last 30 s, commands, refused, last command), the last access and counts.
- `remote.configure` / `lights_remote_configure {enabled?, code?, port?, allowLive?}`: in `HUMAN_ONLY`, so the built-in assistant is never offered it, and refused from other computers. `code: ""` removes the code. Refused while the performance lock is on, except turning it off.
- `network.configure {bind}` is the same switch (`lan` = on, `loopback` = off); `{port}` sets the OSC port. `network.status` `listener` shows `bind`, `otherComputers` and `code` (whether one is needed).

## History

Until 2026-11-29 this was "Remote access": an IPv4 allowlist plus a long key shown once, and a separate OSC allowlist under *Show network*. Both allowlists and the key are gone. A Mac whose old settings had remote access on, or whose show had the OSC listener on *Show network*, starts with Other computers on and no code.

## Tests

`tests/remote-access.test.mjs`: the same-network rule, the refusal policy, admit (off, not local, code once per address, wrong-code lockout, code change), the engine's audit lines and that the code is shown only on this Mac, the HTTP listener (Bearer and `x-stagelight-code`, browsers refused, settings kept, old files carried over), and the whole path: `server.mjs`, `mcp/server.mjs` with `LIGHTS_URL`, and real OSC from this Mac's own network address with and without the code. Tested on one Mac (loopback and its own LAN address), not yet between two computers.
