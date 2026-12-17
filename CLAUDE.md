# Cosmos

A companion (now called Clarke) that runs entirely on this Mac. `core/` is her mind (Go), `app/` is the Electron window and her 3D home (React + Three.js). The README explains how she works; this file is how to work on her.

## Rules

- **Offline.** All personal data stays on this computer. No cloud models, no sending her memories, pictures or voice anywhere. Web searches carry only topics, never names of the user or people they know (automatic night research filters them; searches the user asks for may use names).
- **Names are settings.** Her name, the user's name and the platform's name come from `cfg.CompanionName`, `cfg.UserName`, `cfg.PlatformName`. Never write "Clarke", "Nova" or "Thomas" into code or prompts.
- **Her model decides.** Prefer giving her awareness (notes in the writer prompt, a tool) over hard-coded rules in app code. Behaviour belongs in core.
- **Her home is hers.** Arranging the house is her choice through tools (`room.*`); code only helps until she learns.
- **UI changes need an approved mockup first** (an artifact), unless the user says to build directly.
- **Never swap or kill model servers while Cosmos runs.** Never curl `/api/tv/stream`.
- **Git:** work on a plain branch in this checkout, no worktrees. Commit and push as you go. Merge into `clark_test` only when the user says.
- Code and commit messages are plain, everyday English. Commit messages describe what changes for her or the user.

## Build and test

```bash
cd app && npm run core && npm run build && electron .   # how the user runs it
cd core && go build ./... && go test ./...              # brain tests use a scripted model and fake clock
cd app && npx tsc --noEmit -p . && npm run build        # app typecheck + build
node --check core/internal/api/phone/app.js             # phone app is plain JS
```

`go test ... | tail -1` hides failures in other packages; check every `ok` line.

## Where things live

**core/internal/brain**
- `turn.go`: one message → route (planner) → tools → writer → verify. Planner and writer rules are here.
- `tools.go`: tool dispatch; `toolNames` and `toolHelp` list every tool. `schemas.go`: the strict JSON schema each tool call must match. A new tool needs all three, plus an area in `abilities.go` (a test enforces it).
- `intentions.go`: things she means to do or say later; `Tick` runs every 30 s (`keepPromises`, then `deliverOne`).
- `sleep.go`: the nightly reflection: journal, reflections, proposals, rereading an old journal page.
- `herroom.go`: `HerRoom()` → the room view served at `/api/room` that drives the 3D home; room notes for the writer.
- Her own choices about the house: `deskbooks.go`, `items.go` (things she made), `typing.go`, `calls.go`, `promises.go`, `journal.go`, `abilities.go`.
- kv store keys (`b.S.GetJSON/SetJSON`): `desk_books`, `her_items`, `moments`, `journal_reread`, and others.

**core/internal/api**
- `api.go`: every HTTP route for the desktop app.
- `phone.go`: the phone app's route whitelist (`phoneAuth`). `phone_test.go` checks config, models and builds stay off the phone.
- `phone/`: the phone web app (plain JS, embedded in the core): `app.js`, `call.js`, `sw.js`.
- `call.go`, `phonecall.go`: voice and video calls over `/api/call`; `/api/call/frame` relays her phone camera's view.

**app/src/room**: her home.
- `roomStage.ts`: the Three.js stage.
- `house.ts` / `places.ts`: rooms and place coordinates (place ids must match core's `house.go`).
- `furniture.ts`, `items.ts` (her made things), `book.ts`, `mug.ts`, `phone.ts` (props and arm reach).
- `camera.ts` / `shared.ts`: third person, first person and god cameras.
- `weather.ts`: sky and sun. `ao.ts`: ambient occlusion. `paths.ts`: walking.
- `lab.ts`: a test harness exposed as `window.__lab`, for rendering poses and states without the core.

## Data and debugging

- Data dir: `~/Library/Application Support/Cosmos/` (`cosmos.db`, `config.json`, `cosmos.log`). Open the db with `sqlite3 -readonly`.
- A reply's steps are in `runs.steps`; the conversation is in `events` (kinds `user_msg`, `nova_msg`, `initiative`, `journal`, …).
- To test-talk without touching her memory: copy the data dir to scratch, run `cosmos-core -data <copy>`, POST `/api/message`.
- Work tracking lives on the vIDE board (projects ROOM, HOME, SIGHT, VOICE).
