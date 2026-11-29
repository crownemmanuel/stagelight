# Remote access: driving StageLight from another computer

StageLight's engine normally answers only the Mac it runs on. The desk and the local MCP server talk to `http://127.0.0.1:1460`, and `/api/session` hands its session token to any local caller, so being on that Mac is the security boundary. Two ways let an agent (Claude Code, Claude Desktop, any MCP client) on another computer drive the show, from a laptop at the venue or from home.

| | Over ssh | Remote access |
| --- | --- | --- |
| What opens on the show Mac | Nothing in StageLight (only ssh, Remote Login) | A second HTTP listener, port **1462** |
| Who can connect | Anyone with an ssh login to the show Mac | Allowlisted IPv4 addresses that send the remote access key |
| Encryption | Yes (ssh) | **No**: use the show network, a VPN, or an ssh tunnel |
| What the agent can do | Everything a local agent can | The same, minus what only a person at the desk may do (below) |
| Set up | ssh key, `claude mcp add … -- ssh …` | Settings → Remote access, then `LIGHTS_URL` + `LIGHTS_KEY` |

Prefer **ssh** from outside the venue network. Use **remote access** on a trusted show network, or across a VPN such as Tailscale, when you want the show Mac to decide which computers may connect and what they may do.

## Option 1: the MCP server over ssh (works today, opens nothing)

The MCP server (`mcp/server.mjs`) is a stdio program. Run it **on the show Mac** through ssh and it talks to the engine on loopback exactly as a local agent does.

1. On the show Mac: System Settings → General → Sharing → **Remote Login** on, for your user.
2. On the other computer: an ssh key for that user (`ssh-copy-id user@show-mac`), and check that `ssh user@show-mac node --version` works. If ssh cannot find `node`, use its full path (`/opt/homebrew/bin/node`; ☰ → Connect an agent on the show Mac shows it).
3. Add the server to your agent (use the folder on the show Mac that holds `mcp/server.mjs`; in the installed app this is inside the app bundle, and Connect an agent shows the path):

```bash
claude mcp add stagelight-show -- ssh user@show-mac "cd ~/stagelight && node mcp/server.mjs"
```

For Claude Desktop or Cursor, the same as JSON: `"command": "ssh", "args": ["user@show-mac", "cd ~/stagelight && node mcp/server.mjs"]`.

From home, reach the show Mac by a VPN (Tailscale: `ssh user@show-mac.tailnet-name.ts.net`) rather than forwarding port 22 from the internet. ssh access to the show Mac is access to everything on it, StageLight included, so give it only to people you would hand the desk to.

## Option 2: remote access (opt-in listener)

### Turning it on

Settings → **Remote access** on the show Mac (or `lights_remote_configure` from an agent on the show Mac):

1. **Allowed computers**: the IPv4 addresses or subnets that may connect, comma separated: `192.168.1.20`, `10.0.0.0/24`, or `100.64.0.0/10` for every device on your Tailscale network. `*` accepts any address and is not recommended. Loopback (`127.0.0.1`) is not special: add it if you connect through a local proxy or tunnel.
2. **Listen on**: every network (`0.0.0.0`, default) or one address of this Mac, for example only its Tailscale address. An address that is not up yet (a VPN that connects later) is retried every 10 s.
3. **Port**: 1462 by default (`LIGHTS_REMOTE_PORT` overrides it, for dev engines and tests).
4. Switch it on. A **key** is made the first time and shown **once**: copy it, or use **Copy MCP command**. Afterwards the desk and `lights_remote_status` show only its last 4 characters. **New key…** makes a new one, and the old key stops working at once.

The settings live on this Mac in `<data>/remote-access.json` (owner-only), like the assistant's and the wall video's. They are never in the show, its versions or exports. Only a SHA-256 hash of the key is kept, never the key.

### Connecting an agent

On the other computer, get a copy of this project (any StageLight checkout of the same version; the MCP server has no dependencies, only Node 22+) and give its MCP server the show Mac's URL and the key:

```bash
claude mcp add stagelight-show -e LIGHTS_URL=http://192.168.1.50:1462 -e LIGHTS_KEY=slr_… -- node /path/to/stagelight/mcp/server.mjs
```

JSON clients: `"command": "node", "args": ["/path/to/stagelight/mcp/server.mjs"], "env": {"LIGHTS_URL": "http://192.168.1.50:1462", "LIGHTS_KEY": "slr_…"}`.

- Without `LIGHTS_KEY` the MCP server refuses any URL that is not this computer (it exits with a message naming `LIGHTS_KEY`).
- With `LIGHTS_KEY` it sends `Authorization: Bearer <key>` on every call and never asks for a desk session token. It works through an ssh tunnel too: `ssh -L 1462:127.0.0.1:1462 user@show-mac`, then `LIGHTS_URL=http://127.0.0.1:1462` (allow `127.0.0.1` on the show Mac).
- The agent shows up on the desk as connected, named `<client> · remote <its address>`, and in Settings → Remote access with its command count and last command.

### What remote computers can and cannot do

Each remote command goes through the same engine command and queue as the desk and local agents (`Engine.command` with `{remote:{ip}}`), after these checks (`remoteRefusal` in `engine/remote.mjs`):

- **Never over remote access** (`REMOTE_REFUSED`): everything in the assistant's `HUMAN_ONLY` set (arming output, `resume.apply/dismiss`, `show.import`, `show.open`, `show.folder.set`, `show.restore`, `show.reveal`, `show.autosave`, `performance.lock`, `output.configure`, `network.configure`, `modules.reload`, `controller.reset`), plus `remote.configure` and `assistant.configure`. `schema` and `agent.hello` stay open because an MCP client needs them.
- **Live commands while output is armed** are refused unless the operator ticks *Let remote computers run the live rig* (`allowLive`, default off), as with the built-in assistant. Build, record and preview (`lights_preview_cue` is visualizer only) are always allowed.
- **The performance lock** refuses show edits from remote computers as it does locally.

Every remote command is in the audit log with its address: `Remote 192.168.1.20 · cue.play`, `Remote 192.168.1.20 · output.arm refused`. Reads and high-rate live controls are tallied once a minute per address (`remote reads`, `remote fixture.set`), like the desk's own. Refused addresses and wrong keys are logged once a minute per address. Five wrong keys in a minute lock that address out for 60 s (HTTP 429).

### The listener

It is a separate `http` server (`engine/remote.mjs`, started from `server.mjs`). The desk's own server is unchanged: still `127.0.0.1` only, with its host and origin checks. Nothing listens on 1462 while remote access is off. Every request is checked in this order: remote access on (else 503), address on the allowlist (403), no `Origin` header (403, so a browser page on an allowed laptop cannot reach it), not locked out (429), and the key (401). It answers only:

| Request | Answer |
| --- | --- |
| `POST /api/command` `{command, args}` | The command's result, with the **brief runtime** an MCP client uses (`mcp/brief.mjs`), never every fixture's frame. Bodies up to 32 MB. |
| `GET /api/schema` | The command schema. |
| `GET /api/session` | `{version, build, remote:true}`. **No token.** |

It serves no desk, no event stream, no media and no show download. Each response closes its connection, so no pooled socket outlives a new key or a restart.

### Security notes

- **No TLS.** The key and every command travel in clear. On a shared venue network anyone who can sniff traffic can copy the key. Use a VPN (Tailscale or WireGuard encrypt everything between the two computers), an ssh tunnel, or a network only the production uses. Never forward the port from the internet. `tailscale serve` or another TLS proxy in front of the port should work (allow `127.0.0.1`, since the proxy connects locally), but it has not been tested here.
- The allowlist checks the TCP source address. On a network where addresses can be spoofed or are shared (NAT), the key is the real protection.
- Losing the key is harmless: make a new one. Leaking it matters only to allowed addresses; make a new one and tighten the allowlist.
- Arming output, unlocking and opening shows always need a person at the show Mac. ArtDMX has no acknowledgment: a remote agent's command reaching the engine does not prove the rig responded.

### Commands

- `remote.status` / `lights_remote_status`: on/off, listening, error, bind and port, this Mac's addresses with the URL to use, the allowlist, `allowLive`, `hasKey` and `keyHint` (last 4 characters), remote computers (address, client name, `connected` = seen in the last 30 s, commands, refused, last command), the last access and counts. Never the key.
- `remote.configure` / `lights_remote_configure {enabled?, allow?, bind?, port?, allowLive?, regenerate?}`: in `HUMAN_ONLY`, so the built-in assistant is never offered it, and refused over remote access. Turning it on needs an allowlist and makes a key if there is none; a new key comes back once as `key`. It is refused while the performance lock is on, except turning remote access off.

### Tests

`tests/remote-access.test.mjs`: allowlist parsing, the refusal policy, the engine's audit lines, the listener's allowlist, key, lockout and regenerate checks, the key never on disk or in status or logs, and the whole path: `server.mjs` with `LIGHTS_REMOTE_PORT`, `mcp/server.mjs` with `LIGHTS_URL` and `LIGHTS_KEY`, the tools listed and working, `lights_output_arm` refused, and no copy of the key in the show, the export, versions, the audit log or the data folder. Tested only on loopback on one Mac, not yet between two computers or over Tailscale.
