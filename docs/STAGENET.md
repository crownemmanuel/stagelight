# Show network (StageNet)

StageMics, LiveStage and StageLight find each other on the show network by themselves. The producer no longer has to type IPs into each app, or type them again after DHCP hands out new ones. StageLight announces itself and lists the other apps it hears. Added 2026-12-07.

The protocol is `shared/stagenet.ts`, and the same file is in all three repositories. Do not edit it in this repository alone: change it in all three, and bump `STAGENET_VERSION` only for a change an older app would misread. Node 24 loads the `.ts` file directly because the file uses only erasable syntax (type stripping). That works under the app's bundled Node 24.21, under `node --test`, and without a warning. The desktop app copies `shared/` next to `engine/` (`src-tauri/tauri.conf.json` resources).

## What goes on the wire

- **UDP 1449**, one datagram per message: the text `StageNet/1\n` followed by one JSON object, at most 1400 bytes.
- **Two sockets.** `listen` binds `0.0.0.0:1449` with `reuseAddr`, so every app on one computer hears the broadcasts. `ctl` is on an ephemeral port: it sends every message and receives the answers. The `here` message announces that port as `ctl`.
- **Every 2 s**, `here` goes to the broadcast address of every non-internal IPv4 card plus `255.255.255.255`, and each address added by hand gets a unicast `who`. An app that is not heard from for 7 s drops out. `bye` on close removes it at once.
- **Answers.** A `who` gets a `here` back, sent to the sender's address and port. A `ping` gets a `pong`. StageLight ignores `outline?` (LiveStage answers that one).
- **Extra announcements.** After any command that changes what others see (output armed or disarmed, the show name, ports, links), a `here` goes out at once. Otherwise StageLight waits for the next beat. Nothing runs per engine tick.

What StageLight announces (`network.peers` `self`):

| Field | Value |
|---|---|
| `app`, `id` | `stagelight`, and an id that stays the same for the install, kept in `<data>/stagenet.json` (never in the show) |
| `name`, `host` | the computer name |
| `version`, `addrs`, `ctl` | the app version, IPv4 addresses with the show network first, the ctl port |
| `ports` | `osc` (1461), `http` (the Other computers port, 1462) only while Other computers is on, `wall` (1455) while the wall link listens |
| `protocols` | `stagenet: 1`, `look: 1` (stagelight.look/1), `api: 1` (the command schema version) |
| `show` | the open show file's name |
| `showMachine`, `busy` | output armed; `"Output armed"` while armed, else null |
| `status` | `Output armed · 10.0.0.1` or `Not armed` |
| `links` | `{to:"artnet", target:"<console>:6454", ok}`, plus enabled network targets (`to` is `livestage`/`stagemics` when the target name says so). `ok` is `false` only while packets are not getting out, otherwise `null`: ArtDMX has no acknowledgment. |

## Commands (MCP `lights_network_*`)

- `network.peers` (read-only): this app's own announcement (`self`), every app heard and the manual addresses, plus `listening`, `port`, `ctl` and `error`. For each app: `label`, `name`, `host`, `ip`, `version`, `show`, `showMachine`, `busy`, `status`, `links`, `ports`, `protocols`, `manual`, `online` (heard within the last 1.75 beats) and `ageMs`.
- `network.test {peer}` (read-only): `peer` is an id or an IPv4 address. It sends a StageNet ping to the app's `ctl` port and reports the round trip in ms. For StageMics it also sends a read-only `GET http://<ip>:<ports.http>/api/ping` with a 2 s timeout. `steps[]` shows which of the two answered.
- `network.add {address, remove?}`: asks an IPv4 address directly, for an app on another subnet that broadcasts do not reach. The address is saved in `<data>/stagenet.json` and asked again every beat. `found` lists what answered within 0.8 s. A unicast `who` to port 1449 reaches only one app on a computer that runs several.

All three skip the server's one-at-a-time command queue (`STAGENET_COMMANDS`), so a test that waits on a silent computer never holds up GO. Callers on other computers may use them. They are not offered to the built-in assistant, which has a 128-tool limit.

## Desk

- **Settings → Show network** lists every app heard. Each row shows an online dot, app and name, a **Show machine** badge, the computer, IP, version, show, status line and links, plus a **Test the link** button. Below the list is an **Add address** field, and each manual address can be removed. The list refreshes every 3 s while Settings is open.
- **☰ → Network & triggers → Send to** has a **Pick an app on the show network…** list. Picking an app fills in the name, host and OSC port (or the HTTP base URL), so the operator does not type an IP.

## Settings and safety

- Set `LIGHTS_STAGENET_PORT` to use another port, or to `off` to disable StageNet. `server.mjs` starts StageNet. An `Engine` built in a test opens no socket unless the test passes a `StageNet` with a fake `socketFactory` (`tests/stagenet.test.mjs`).
- Discovery is read-only. No StageNet message changes a show, a desk or the rig, and StageNet never sends Art-Net. It is separate from `engine/peers.mjs` (UDP 1463), which still checks for another StageLight before arming.
- If port 1449 cannot be opened, `network.peers` `error` says so. This computer then still announces itself and can ask addresses, but it does not hear broadcasts.

## On each computer

- Let UDP 1449 in through the macOS firewall, if the firewall is on. Allowing incoming connections for StageLight (and StageMics, LiveStage) is enough.
- All three apps must be on the same subnet for discovery to work by itself. For a computer on another subnet (or across a VPN), use **Add address** once.
