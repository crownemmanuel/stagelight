# Firebase cloud sync (versions)

Added 2026-12-05. The show moves between computers (this build Mac and the production PC) the same way LiveStage's show does: **push** sends the open show file to a Firebase Storage bucket as a new version, **pull** takes the latest version in on the other computer, and any of the newest 30 versions can be **restored**. Modelled on LiveStage's cloud sync (`livestage/src/core/cloud.ts`, `docs/SHOW_PACKAGE.md` → Cloud sync). The Dropbox sync (docs/CLOUD-SYNC.md) still works on its own; the two do not know about each other.

Off by default: nothing is sent or fetched until keys are saved and someone signs in.

## Setting up the Firebase project (once)

LiveStage's Firebase project can be used as it is. StageLight keeps to its own folder (`stagelight/…`), so its data never mixes with LiveStage's `shows/…` and `media/…`, and LiveStage's tidy-up never touches it.

1. A Firebase project on the **Blaze** plan (new Cloud Storage buckets need it), with the default **Storage** bucket created.
2. **Authentication → Sign-in method**: enable **Email/Password**. **Users → Add user**: one account for the show. Copy its **User UID**. (The LiveStage show account works too.)
3. **Storage → Rules**: only that account may read or write. With LiveStage's rules (`match /{allPaths=**}` for its show account) nothing more is needed if StageLight signs in with the same account. Otherwise publish [firebase/storage.rules](../firebase/storage.rules) with `SHOW_ACCOUNT_UID` replaced (merge its `match /stagelight/{allPaths=**}` block into the bucket's one rules file). Anyone with the web API key can create an account, so "signed in" alone is never enough.
4. **Project settings → General → Your apps**: the Web app's config (`const firebaseConfig = {…}`).

## On each computer

Settings → **Firebase cloud**: paste the config, **Save keys**, then sign in with the show account. `<data>/firebase-sync.json` (owner-only) keeps the API key, project id, bucket, the sign-in's refresh token and which local show file is linked to which cloud show. Never in the show file, its versions, exports, the log or the repository. The password is never stored or logged. **Sign out** drops the token; **Forget keys** removes the file.

- **Push this version.** Saves the open show file, then sends it as the next version. Media in `<data>/media` goes up once per content (SHA-256): a push after a cue edit uploads only two small JSON files. Pushing only reads the show, so it is safe while output is armed and during a show. A push with nothing new (the show equals the cloud's current version) makes no version.
- **Refused when the cloud is ahead.** If another computer pushed a version this one has not taken in, the push stops with a pop-up (blocked code `cloud-ahead`): **Pull it first** or **Push anyway** (`force:true`). A forced push becomes the next version; the other computer's version stays in the list.
- **Pull from cloud.** Takes in the latest version of the linked show:
  - nothing new: nothing happens;
  - only the cloud changed: the show is replaced by that version;
  - both changed: three-way merge against the version this Mac last pushed or took (`engine/merge.mjs`, the same merge as Dropbox: item by item, settings field by field). Items changed differently on both sides are asked about in **Choose what to keep**; after choosing, the merged show is here and **Push** sends it.
- **Open a show from the cloud…** The first pull on a computer: the show is saved into the shows folder under its name and linked, so later pushes and pulls follow it. Unsaved changes in the current show ask first.
- **Versions…** lists the kept versions (number, when, which computer, cue/fixture/media counts; *current* is the one a pull takes, *this Mac* the one this computer has). **Restore** replaces this Mac's show with that version. The cloud does not change until you push; the restored show is then pushed as the next version without force (restoring v5 while the cloud is at v9 gives v10 with v5's content), and the other computers take it as a plain update.
- **This Mac's settings never travel.** `show.settings` (Art-Net target, adapter, network) is stripped from every push and always kept from this computer on a pull.
- **Guard rails.** Taking a version in (pull, merge, open, restore) keeps a show version first (*Before pulling from the cloud*, *Before a cloud merge*, *Before restoring a cloud version*, *Before opening a show*). It is refused while output is armed (blocked `armed`; the pop-up offers *Turn output off and continue* or *Do it with output on*, `whileArmed:true`) and while the performance lock is on. Nothing is ever pulled by itself: once a minute the engine reads `latest.json` and the pill says *Newer in cloud*.
- **The pill** next to the show name: *Cloud v7* (in step), *Not pushed*, *Newer in cloud*, *Changed on both*, *n to choose*, *Uploading 3/12* while media moves. Clicking it opens the **Firebase cloud** pop-up (as LiveStage's More → Cloud sync; before signing in it opens Settings instead).
- **Nothing happens silently (2026-12-19, operator request).** The pop-up shows **This Mac** (the open file, the version it has, *changed here since*) beside **Cloud** (the newest version, which computer pushed it, when), and the state. **Sync from cloud…** then shows the version before anything changes: *Take in “Sunday” v7*, pushed from which computer and when, its cues/pages/fixtures/media, what this Mac has, and what taking it does (open, replace, or merge with the counts and how many to choose), with warnings when output is armed or the lock is on. **Take v7** pulls exactly that version (`expect`): if the cloud moved on meanwhile, nothing changes and the newer one is shown. Afterwards a **Synced** pop-up with a tick says what this Mac now has (*Took in v7. This Mac now has v7 of “Sunday”*); a push ends with **Pushed** the same way. Settings' Pull button, Open a show from the cloud and Restore go through the same pop-ups. Read-only preview: `firebase.status {incoming:true, showId?}` → `incoming {version, from, createdAt, counts, action: open | replace | merge | nothing, merge, here, armed, locked}`.

## What is in the bucket

```
stagelight/shows/<showId>/latest.json         the current version (written last: a half-finished push is never current)
stagelight/shows/<showId>/v<n>/show.json       the show, without this computer's settings
stagelight/shows/<showId>/v<n>/manifest.json   showName, version, versionId, ancestry, hash, createdAt, from, counts, files [{key, sha256, size}], missing
stagelight/media/<sha256>                      each media file once, by content
```

`showId` is made from the show name on the first push (`sunday-3fa19c02`) and stays with the cloud show; local file names may differ per computer. **The newest 30 versions are kept.** After each push, older versions are removed together with media no remaining version of any StageLight show uses; media first and manifests last, so an interrupted tidy is finished by the next push. A push that finds latest.json moved while it uploaded (another computer pushed in the same seconds) stops without moving latest.

## MCP and API

| Command / tool | What it does |
|---|---|
| `firebase.status {versions?, shows?, incoming?, showId?}` / `lights_firebase_status` | Signed in, account, project, file, showId, state, version here, cloud version, newer, pending conflicts, error. `versions:true` adds the kept versions, `shows:true` every StageLight show in the bucket, `incoming:true` what a pull would take in (read-only). |
| `firebase.configure {config?, emulator?, forget?}` | Web app config (JSON or the snippet), the emulator host for development, or forget. |
| `firebase.login {email, password}` / `firebase.logout` | Sign in with the show account / drop the token. |
| `firebase.push {force?}` / `lights_firebase_push` | Push the open show file as the next version. Refused when the cloud is ahead unless `force`. |
| `firebase.pull {showId?, version?, expect?, choices?, all?, discard?, whileArmed?}` / `lights_firebase_pull` | Take in the latest version (`expect`: only the version shown to the operator) (merge when both changed; `choices` / `all` settle conflicts), open a cloud show not linked yet, or restore `version`. |
| `firebase.versions {showId?}` / `lights_firebase_versions` | The kept versions, newest first. |

`runtime.firebase` (present once keys are saved): `{provider, signedIn, account, file, showId, state, busy, progress, version, cloudVersion, newer, conflicts, lastSync, error, emulator}`. States: `not-set-up`, `signed-out`, `no-file`, `not-pushed`, `synced`, `local-changes`, `cloud-changes`, `both-changed`, `conflicts`.

`firebase.*` skips the server's command queue (a push of media can take minutes) and runs one at a time in its own queue. Everything but `firebase.status` is `HUMAN_ONLY` for the built-in assistant and refused from other computers (`REMOTE_REFUSED`); `firebase.status` is left out of the assistant's tools only because of the 128-tool limit. `firebase.pull` is in `SHOW_EDITS`. Agents over local MCP get every tool; pulling while armed needs the operator's go-ahead (`whileArmed`).

## Development and tests

`npm run cloud:emulator` starts the Firebase Auth and Storage emulators on 9099/9199 with `firebase/storage.rules` (Java 11+). Create the emulator account with the UID from the rules file:

```bash
curl -X POST "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/demo-stagelight/accounts" -H "Authorization: Bearer owner" -H "Content-Type: application/json" -d '{"localId":"SHOW_ACCOUNT_UID","email":"show@test.local","password":"test-password"}'
```

Then in Settings → Firebase cloud paste any config with `projectId: "demo-stagelight"`, put `127.0.0.1` under Development, save and sign in (`firebase.configure {config, emulator:"127.0.0.1"}` works too; `host:authPort:storagePort` for other ports). `node scripts/firebase-e2e.mjs` runs two engines (a build Mac and a show PC, each with its own temporary data folder) against the running emulator: push, open, push again, pull, refused push, merge, restore, prune. `tests/firebase-sync.test.mjs` covers the same against an in-memory stand-in (`tests/fixtures/fake-firebase.mjs`), so the test suite needs no Java.

Tested on 2026-12-05 against the Firebase emulators (firebase-tools 15.34.0) and the stand-in. Not yet tried against a real Firebase project: the first real push is the operator's.
