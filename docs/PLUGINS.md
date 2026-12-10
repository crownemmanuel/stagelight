# Plugins

Plugins add devices that StageLight does not drive over DMX. The first one is **TP-Link Kasa**: smart plugs, wall
switches, power-strip outlets and bulbs, for fans, hazers, practicals and other lights that have no DMX input.

A plugin device is patched as a **switch fixture** (profile `switch`, no DMX channels). A switch is **on while its
intensity is above zero** and off at zero. Because of that, everything that works on lights also works on switches:
groups, selection, the programmer, cues, part cues, scenes, masters, kills, park, blackout and recording. Nothing
in the cue engine knows about plugins.

## Using it at the desk

1. Open **☰ → Plugins** (or Settings → Plugins → Open Plugins).
2. Turn **TP-Link Kasa** on. Plugs on this network show up within a few seconds, even before you sign in.
3. Sign in with the email and password you use in the Kasa app. Devices that only the account can reach (on
   another network, or Matter-only models) are added to the list.
4. Tick the devices, pick or create a group (for example "Fans"), and press **Patch picked**. Tick **Keep on through
   blackout** for fans and other things blackout should leave alone. Patching never switches a device.
5. Select the group or a fixture. The Look panel shows **On / Off** with what each device itself reports: on, off,
   switching (…), offline or an error. On/Off works armed or not, because it is a direct command.
6. To put switches in a cue, set them like any light (On, or intensity above 0) and record. While output is armed,
   playing the cue switches the devices on, and stopping or releasing it switches them off.

Each switch also shows in the 3D view as a small box, with a green lens when the device reports that it is on.

## How switches follow the show

The plugin host (`engine/plugins.mjs`) owns the show side, so every plugin behaves the same way:

- **Only while armed.** Switches follow cues, scenes and the programmer only while output is armed, the same
  consent as DMX. Disarmed, nothing in the show switches a device; only On/Off (`plugin.switch`) does.
- **Arming never switches anything off.** On arm, devices the show has lit are switched on, and the rest are left
  as they are. After that, every on/off change of a switch fixture is sent.
- **Patching while armed** takes the device's current state as the show's. It does not send anything.
- **Blackout** switches devices off, except fixtures set to `onBlackout: "hold"`, which keep their state.
- **Disarming** does not switch devices off. A fan left running stays running.
- **Rate and retries.** Each device gets one command at a time and at most one per second, so a strobe or chase never
  chatters a relay. If the state changes while a command is in flight, the newest state is sent next. A command
  counts as done only when the device **reads back** the asked state. Otherwise it is retried up to three times,
  backing off 1 s, 2 s and 4 s, and then reported in `runtime.switches.<id>.error` and in `runtime.health`.
- **Feedback.** `runtime.switches` maps each switch fixture to `{on, online, pending?, asked?, error?}`. Here `on`
  is what the device last reported, not what was asked. `runtime.plugins` gives each plugin's
  `running / signedIn / cloud / local` state. Both fields are left out of the runtime when no plugin is on and no
  switch is patched, and they change only when something visible changes.
- `plugin.sync` (armed only) sends the show's state to every switch again, for example after someone switched a plug
  by hand.

## TP-Link Kasa details

Engine code: `engine/plugins/kasa/` (`plugin.json`, `plugin.mjs`, `protocol.mjs`). It uses no npm packages.

**Local network first.** The plugin uses the Kasa local protocol on port 9999 (autokey XOR, starting key 171):

- Every 3 s it sends a UDP broadcast of `get_sysinfo` on each network card's broadcast address and on
  255.255.255.255. Every plug on the network answers, so one packet discovers new devices, reads every device's
  on/off state and shows which devices are reachable.
- A device that has not answered for about 11 s is no longer counted as reachable on the local network.
- Switching uses one TCP request to the device, then a second request to read back its state. A local switch takes
  well under 100 ms and does not need the internet.

**Kasa cloud as fallback.** Once you are signed in:

- The device list is read from `wap.tplinkcloud.com` once a minute. This is the same v1 API that
  `tplink-cloud-api` uses in the operator's earlier SmartThings app.
- The cloud also reads state every 10 s, but only for patched devices that cannot be reached on the local network.
- When local switching fails (timeout, refused, or the device is unplugged from the LAN), the command goes through
  the cloud `passthrough` instead.
- An expired token is renewed once with the saved password, and the call is repeated.
- If the account rejects the saved password, the plugin signs out and says so. It does not keep retrying.

Improvements over the earlier app:

- Local control is tried first.
- Every switch is confirmed by reading the state back.
- Token expiry is handled.
- Each device shows where it can be reached: `local`, `local+cloud`, `cloud`, `cloud-offline` or `unreachable`.
- Discovery keeps running in the background.
- Each outlet of a power strip (HS300, KP303, KP400…) is its own device, switched with `context.child_ids`.

Bulbs (KL/LB) switch with `transition_light_state`, and light strips (KL4xx) with `set_light_state`. Only on and off
are used.

**Account storage.** The email, password and token are kept in `<data>/plugin-accounts/kasa.json`. The file is
owner-only (mode 600) and is written atomically. They are never stored in the show, its versions, exports or the
log, and they are never returned by a command. The password is kept so that an expired token can be renewed without
asking you again. Sign out deletes them.

**Not supported yet.** Newer Tapo and KLAP-firmware devices use a different, encrypted local protocol. They work
through the cloud when the account lists them. Matter-only Kasa models (for example KP125M) work only through the
cloud.

**Development stand-ins.** `node scripts/fake-kasa.mjs` starts stand-in devices and a stand-in cloud, and prints the
`LIGHTS_KASA_CLOUD` and `LIGHTS_KASA_TARGETS` values for the engine. The stand-in account is `op@example.com` /
`secret`. Tests use `tests/fixtures/fake-kasa.mjs`.

**What has been tested.** Everything above was tested only against those stand-ins: the real encrypted protocol on
127.0.0.1 and a stand-in cloud. It has **not yet been tested against real Kasa hardware or the real Kasa cloud**.
The cloud error codes (`-20651` token expired, `-20571` device offline, `-20601` wrong password, `-20580` not bound)
come from `tplink-cloud-api`.

## Commands (MCP `lights_plugin_*`)

| Command | What it does |
|---|---|
| `plugin.list` | Installed plugins: enabled, running, signed in, local/cloud state, account fields, problems with the operator's plugins folder |
| `plugin.enable {id, enabled}` | Turn a plugin on or off on this computer (`show.settings.plugins`, kept like the other settings) |
| `plugin.login {id, fields}` | Sign in (Kasa: `email`, `password`). Only a person at the desk can do this |
| `plugin.logout {id}` | Sign out and forget the account. Only a person at the desk can do this |
| `plugin.devices {plugin?, refresh?}` | Every device: id, name, model, kind, on, online, reach, ip, and the fixture and groups it is patched in |
| `plugin.patch {plugin, devices:[{device, id?, name?, onBlackout?, position?}], group?, groupName?}` | Patch devices as switch fixtures (IDs from 9001) and add them to a group. A device patched a second time keeps its fixture |
| `plugin.switch {ids?\|group?, on, wait?}` | Direct On/Off, armed or not. Also sets the programmer and waits up to 8 s for confirmation |
| `plugin.sync {plugin?}` | Armed only: send the show's state to every switch again |

`plugin.enable`, `plugin.login` and `plugin.logout` are `HUMAN_ONLY`: the built-in assistant is never offered them,
and they are refused from other computers. The assistant is offered `plugin.devices`, `plugin.patch` and
`plugin.switch`. `plugin.list` and `plugin.sync` are left out of the assistant's tools because of its 128-tool limit,
but they remain available through MCP. `plugin.patch` is a show edit, so the performance lock refuses it.

## Writing a plugin

A plugin is a folder with a `plugin.json` manifest and an entry module. Put your own plugins in
`<data>/plugins/<id>/` (the folder is shown in `plugin.list`). Built-in plugins ship in `engine/plugins/<id>/`.

```json
{
  "id": "my-switches",
  "name": "My Switches",
  "version": "1.0.0",
  "kind": "switches",
  "entry": "plugin.mjs",
  "description": "One line for the Plugins page.",
  "account": {
    "title": "My Switches account",
    "note": "Shown under the sign-in form.",
    "fields": [
      {"key": "email", "label": "Email", "type": "email", "required": true},
      {"key": "password", "label": "Password", "type": "password", "required": true, "secret": true}
    ]
  }
}
```

The manifest rules:

- `id` must be lowercase letters, digits and dashes, and must match the folder name.
- Leave out `account` if the plugin has no sign-in.
- Fields marked `secret` are never echoed back to the desk.

The entry module exports `create(ctx)`. It returns an object (or a promise of one) with:

| Member | Required | Contract |
|---|---|---|
| `status()` | yes | `{signedIn?, account?, cloud?:{state,error}, local?:{state,error,devices}}`: shown on the Plugins page |
| `list()` | yes | `[{id, name, model?, kind?, on: true\|false\|null, online, reach?, ip?, error?}]`: what each device last reported. Must be cheap: the host calls it when something changes |
| `set(id, on)` | yes | Switch one device. Resolve `{on, confirmed, via?}` with the state the device **read back**, or throw with a clear message |
| `start()` | no | Begin discovery and polling |
| `close()` | no | Stop timers and close sockets. Called when the plugin is turned off or the engine stops |
| `refresh()` | no | Look for devices now (`plugin.devices {refresh:true}`) |
| `read(id)` | no | Read one device's state now |
| `watch(ids)` | no | The device IDs that are patched, so the plugin can poll them more closely |
| `login(fields)` / `logout()` | no | Account sign-in, with the manifest's fields |

`ctx` is `{id, name, options, store:{get(), set(value)}, log(message), changed()}`:

- `store` keeps a JSON value in the owner-only account file.
- `log` writes to the show log. Never log secrets.
- Call `changed()` whenever a device's state, reachability or the plugin's status changes. The host then refreshes
  `runtime.switches`; it does not poll the plugin every frame.
- `options` comes from the engine (tests and stand-ins).

Rules for plugin code:

- No npm packages; use Node's built-in modules only, like the rest of the engine.
- No work per engine frame: react to `set` and your own timers.
- The host already handles rate limiting, retries, arming rules, blackout and the show. A plugin only needs to talk
  to its devices honestly: never report a state you did not read back.
