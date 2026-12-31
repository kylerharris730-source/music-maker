# Development

## Run it from the source

```
npm install
npm start
```

**Desktop shortcut:** `npm run shortcut` builds the app and puts a *Music
Maker* shortcut on the desktop that opens it with a double-click, with no
terminal. It opens the last build, so after changing the code run
`npm run build` (or `npm start`) once to update it.

`npm start` builds the engine and opens the desktop window. It needs
Emscripten at `~/emsdk` (or `EMSDK` set) and MinGW `g++` on the path.

`npm run dev` serves the same app in a browser at http://localhost:5199 for
quick interface work. Browsers block MIDI there unless you allow it.

## Checks

| Command | Checks |
| --- | --- |
| `npm test` | All of the below except the smoke test |
| `npm run test:app` | Songs, commands, undo, the song player against the real engine |
| `npm run test:engine` | Every voice against Google MSFA and FM1 Open, then a stress test natively and as WebAssembly, which must match bit for bit |
| `npm run smoke` | Opens the desktop window on a throwaway profile: plays all 160 sounds, edits a song, closes at once, reopens it and checks it is byte-for-byte the same; records with the app's own output as its microphone and checks every hit lands on its beat, and that a recording cut short by a crash comes back; then plays the whole demo in real time with no dropouts allowed while it drives the Claude tools over the real port and exports into a stand-in Cinderlift folder |
| `npm run check` | TypeScript types |
| `npm run test:dist` | After `npm run dist`: the packaged app answers an AI app over stdio, started exactly as its Connect AI window says, and its Connect buttons work with both at once |

The engine tests are for Windows: they use compiler flags that a Mac with Apple
silicon refuses. `test:app`, `check` and `test:dist` work on a Mac too.

The engine tests download the reference synths (pinned by hash) into
`build/reference/`. FM1 Open's maths files there are GPL; they are compiled
into the tests only, never the engine.

## Layout

| Folder | What |
| --- | --- |
| `engine/src` | The C++11 FM engine, no dependencies. Same code for the app, tests and later the game |
| `engine/tests`, `engine/tools` | Comparisons with the reference synths; voice level measurement |
| `engine/licenses` | Where engine code came from, and its licence |
| `app/src/song` | The song format, its commands and undo history |
| `app/src/audio` | The audio thread: engine, song player, metronome |
| `app/src/ui` | Arrange view, piano roll, panels, songs list, export |
| `app/src/claude`, `mcp/` | The Claude interface: the tools in the app, and the MCP server |
| `app/tests` | Tests for the above |
| `electron/` | The desktop shell and song folders on disk |
| `banks/` | Sound banks and their sources; see [`banks/README.md`](../banks/README.md) |
| `docs/` | The guide, this page, and the README's songs and pictures |
| `scripts/` | Build, test and download scripts |

## Add a sound module or an effect

Two places to put new sound code. Either way, only our own work or code under a
permissive licence (MIT, BSD, Apache, CC0), noted in `engine/licenses`; never GPL.

**A rack module** turns any sound code into something that plays notes, in any
patch. Every held note gets its own copy of the module's memory.

1. `engine/src/rack.h`: add its name to `enum Type`, before `TYPES`. The number is
   saved nowhere (songs keep names), but the app must use the same one.
2. `engine/src/rack.cpp`: add a line to the table of modules: its name, how many
   inputs, outputs and settings, and each setting's key, default and range. Then
   add a `case` that fills the outputs. `NOISE` is the smallest one to copy:

   ```cpp
   case NOISE: {
       for (int i = 0; i < n; i++) o.l[i] = nextNoise(v.rng) * 0.6f;
       break;
   }
   ```

   `p` holds its settings, `s` what it remembers for this note, `v` the note.
   Sound runs about -1 to 1, envelopes 0 to 1, and pitch in octaves from C4.
3. `app/src/audio/rack.ts`: add it to `rackTypes` with the same number, ports and
   settings, and names people can read. The editor, automation, the menu and the AI
   tools all work from that table.
4. `node scripts/build-engine.mjs`, then `node --test app/tests/racks.test.ts`: it fails if
   the two tables disagree in any way.
5. To offer it as a ready sound, add a patch to `app/src/audio/racks.ts` and level
   it with `node scripts/measure-racks.mjs`.

**An effect** runs once on a track's whole sound.

1. `engine/src/fx_more.h`: a struct with a `run(l, r, n, …settings)` that changes the
   sound in place. `Crusher` is a short example. No memory may be allocated in
   `run`.
2. `engine/src/api.cpp`: add it to the `FX_` list, the table of settings, and the
   three `switch`es that make it, free it and run it.
3. `app/src/audio/params.ts`: add it to `fxTypes` with the same number and settings,
   and in `app/src/ui/effects.ts` to the group it belongs to in the menu.

## Recorded instruments

`node scripts/build-instruments.mjs <VCSL folder>` makes
`app/public/instruments` from a copy of the
[VCSL](https://github.com/sgossner/VCSL). Songs name these recordings instead of
copying them, so **a version that has been released must stay as it is**: to change
an instrument, raise its version number and keep the old folder.

## Make a release

Add the version's notes to `CHANGELOG.md` (a `## x.y.z` section: they become
the release notes and the app's *What's new* note after it updates), then bump
the version and push its tag. GitHub Actions builds both .exe files and both Mac
.dmg files and publishes them together, which installed Windows copies pick up
within a few hours (or at their next start):

```
npm version patch
git push --follow-tags
```

To let people try a version first, use `npm version 1.2.0-beta.1` instead. It is
published as a pre-release with the notes of 1.2.0: anyone can download it, but
no installed copy updates to it.

`npm run dist` builds the .exe files locally into `release/` without
publishing.

To try the builds first, run the workflow by hand on any branch (**Actions →
Release → Run workflow**). The files are kept with the run and nothing is
published unless **publish** is ticked.

## The Mac version

There is one codebase. What differs is small and in few places:

| Where | What |
| --- | --- |
| `app/src/platform.ts` | Names of keys and places, and Ctrl+click. Write shortcuts as `Ctrl+…` and pass them through `keyNames()`; menu hints and the guide's table already are |
| `electron/main.cjs` | The menu bar, and asking for the microphone |
| `electron/updater.cjs` | The Mac copy is `manual`: it checks for updates but can't install them |
| `electron/ai-apps.cjs`, `connect.cjs` | Where AI apps keep their settings; copies run from a disk image |
| `package.json` (`build.mac`), `scripts/entitlements.mac.plist` | Packaging and permissions |

The Mac job in `release.yml` packs the `dist/` that the Windows job built, then
runs `test:dist` on the result. On a Mac, `npm run dist:mac` does it all; it needs
Emscripten and Xcode's command line tools.

**Signing** needs an Apple Developer account. Then: take `identity` and
`notarize` out of `build.mac`, add a `zip` target (updates come from it), give the
Mac job electron-builder's certificate and Apple ID secrets, publish the zips and
`latest-mac.yml` too, and make `kind` in `updater.cjs` `installed` on a Mac.
