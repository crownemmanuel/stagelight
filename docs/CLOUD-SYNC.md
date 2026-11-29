# Dropbox sync of show files

Added 2026-11-28. The operator works on a show at home and runs it at the venue, and back, without copying files. Each Mac signs in to the same Dropbox once, in the browser. The open show file (docs/SHOW-FILES.md) is kept in step with `Dropbox/Apps/<app name>/<show name>.json`. When both computers changed the show, StageLight merges the two versions item by item and asks only about items changed differently in both places.

## Setting it up (once)

1. **Make a Dropbox app** (once, on any computer). This gives an app key; no other StageLight user needs it.
   - Go to <https://www.dropbox.com/developers/apps> and press **Create app**.
   - Choose **Scoped access**, then **App folder**. Name it, e.g. `StageLight Shows Emmanuel`. Dropbox names must be unique.
   - **Permissions** tab: tick `files.metadata.read`, `files.content.read` and `files.content.write`, then **Submit**. (`account_info.read` is on already.)
   - **Settings** tab, OAuth 2: under **Redirect URIs** add `http://localhost:1460/api/cloud/callback`. Leave **Allow public clients (Implicit Grant & PKCE)** on **Allow**.
   - Copy the **App key**. Never copy the App secret: StageLight does not use it.
2. **On each Mac:** go to Settings → Dropbox sync, paste the app key, press **Save key**, then **Sign in with Dropbox**. The browser opens Dropbox. Allow StageLight, and the tab comes back saying *Signed in*. Use the same Dropbox account on both Macs.
   - If the browser does not come back (another port, a firewall): open *The browser did not come back?*, press **Open the code link**, allow, and paste the code Dropbox shows.
   - A new app works at once for the account that made it. To sign in with a different Dropbox account, press **Enable additional users** on the app's Settings tab.

No password reaches StageLight. Sign-in is OAuth 2 with PKCE: there is no app secret, and the long-lived token stays on this Mac in `<data>/cloud-sync.json` (owner-only, mode 600). The token is never in the show, its versions, exports or the log. **Sign out** revokes it.

## Day to day

- **Save as usual (⌘S).** With **Upload after every save** on (the default), every save and autosave goes up to Dropbox, but only while nothing newer is there. An upload is a strict update of the Dropbox revision it was based on, so it can never overwrite another computer's newer save.
- **The pill next to the show name** shows the state: *Synced*, *Not uploaded*, *Newer in Dropbox*, *Changed on both*, *n to choose*, *Sign in*. Click it to sync.
- **The bar over the stage**, e.g. *A newer version of "Sunday" from Venue Mac*, appears when another computer saved a newer version. StageLight checks once a minute. Nothing is brought in by itself. Press **Sync** (or **Merge** when this Mac changed it too).
- **First time on the venue Mac:** Settings → Dropbox sync → **Open a show from Dropbox…**. The show is saved into the local shows folder under the same name and stays synced.

## How changes come together

| This Mac since the last sync | Dropbox since the last sync | Sync does |
|---|---|---|
| changed | unchanged | uploads |
| unchanged | changed | brings the newer version in |
| changed | changed | merges, uploads the result |

- **Merging.** The last synced version is kept as the common base (`<data>/cloud-base/`). Lists of items with an ID (fixtures, groups, cues, pages, scenes, palettes, positions, presets, beam looks, triggers, master slots…) merge **item by item**. Settings blocks (playback, stage, visualizer…) merge **field by field**. A change made on only one side is taken. Adds, removals and reordering are kept.
- **Conflicts.** When the same item (say cue "Verse") or the same setting was changed differently on both sides, or deleted on one side and edited on the other, the **Choose what to keep** dialog lists each one with both versions: *This Mac: duration 12* / *Venue Mac: duration 8*. An item is always kept whole, never mixed field by field: a mix could be a cue neither computer had.
- **Safety.** Bringing changes in replaces the show like opening it. A version is kept first (*Before taking a newer version from Dropbox* / *Before a Dropbox merge* in Settings → Show versions). This is refused while output is armed or the performance lock is on. Uploading only writes a file, so it also works while armed and locked. If a merged show does not validate, nothing changes and you are told to pick one side for everything.
- **Per-Mac settings never sync.** `show.settings` (Art-Net target, adapter, network) is stripped from uploads and always kept from this Mac. The assistant's keys, Dropbox sign-in and show-files folder live in `<data>/` and are never part of a show.
- **Who saved it.** Each upload carries `_sync {computer, savedAt, revision}` inside the file in Dropbox. `computer` is the Mac's name from System Settings, or `LIGHTS_COMPUTER_NAME`. The stamp is removed before the show is used.

## MCP and API

| Command / tool | What it does |
|---|---|
| `cloud.status {list?}` / `lights_cloud_status` | Read-only: signedIn, account, computer, file, state, newer, base, remote, pending conflicts, lastSync, error, autoPush; `list:true` adds the Dropbox files. |
| `cloud.configure {appKey?, autoPush?}` | This Mac's app key and auto upload. |
| `cloud.login {code?, open?}` | Starts the browser sign-in (`url`, `pasteUrl`), or finishes it with a pasted code. |
| `cloud.logout` | Signs out and revokes the token. |
| `cloud.sync` | Uploads, brings in or merges. Returns `did`: nothing, uploaded, downloaded, merged or conflicts. |
| `cloud.resolve {choices?, all?}` | Settles conflicts: `{key: mine\|theirs}`, or `all`. |
| `cloud.open {name, discard?}` | Opens a show from Dropbox into the shows folder. |

`runtime.cloud` carries the short form (present once an app key is set): `{provider, signedIn, account, file, state, busy, autoPush, newer, conflicts, lastSync, error}`. States: `not-set-up`, `signed-out`, `no-file`, `not-uploaded`, `synced`, `local-changes`, `cloud-changes`, `both-changed`, `conflicts`.

The browser sign-in returns to `GET /api/cloud/callback`, which is checked against the one-time `state` instead of the session token. `cloud.*` commands skip the server's command queue (a Dropbox call can take seconds) and run one at a time in their own queue. All of `cloud.*` except `cloud.status` are `HUMAN_ONLY` for the built-in assistant. `cloud.status` is left out of the assistant's tools only because of the 128-tool limit. `cloud.open` and `cloud.resolve` are in `SHOW_EDITS`.

## Development

`node scripts/fake-dropbox.mjs` runs a local stand-in for Dropbox on port 1499. Start the engine with `LIGHTS_DROPBOX_BASE=http://127.0.0.1:1499` (launch config `stagelight-cloud` pairs with `fake-dropbox`). Its sign-in page approves at once. `POST /debug/other-computer {name, rename?}` saves a changed copy as "Venue Mac". Tests use the same stand-in (`tests/fixtures/fake-dropbox.mjs`). This has not yet been tried against real Dropbox: the first real sign-in is the operator's.
