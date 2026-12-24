# Music Maker

A music app of our own: a six-operator FM synth that plays the M-VAVE FM-1's
128 factory sounds and Yamaha's DX7 ROM1A, and a song editor with tracks,
regions, a piano roll, recording, drums, a mixer with effects and automation, a
sound editor, export into Cinderlift, and a Claude interface. `PLAN.md` has the
full plan; milestones 1 to 5 are done.

## Download (Windows)

Get the newest version from the
[Releases page](https://github.com/kylerharris730-source/music-maker/releases/latest):

- **Music-Maker-Setup-x.y.z.exe** (recommended): double-click it and Music
  Maker installs for you alone (no administrator password) and opens, with a
  desktop and Start menu shortcut. It updates itself: new versions download in
  the background and install the next time it restarts. The version button at
  the top right says when one is ready and has **Restart and update**; untick
  *Update automatically* there to be asked first.
- **Music-Maker-x.y.z-portable.exe**: one file that runs from anywhere (a USB
  stick, Downloads) with nothing installed. It is slower to start, as it
  unpacks itself each time, and it does not update itself: it tells you when a
  new version is out.

Both are unsigned, so the first time Windows may show *Windows protected your
PC*: click **More info**, then **Run anyway**. Some antivirus programs (Avast's
CyberCapture, for one) hold a new download for a minute to check it the first
time.

Songs live in `Documents\Music Maker`, whichever copy you run.

## Make a release

Add the version's notes to `CHANGELOG.md` (a `## x.y.z` section: they become
the release notes and the app's *What's new* note after it updates), then bump
the version and push its tag. GitHub Actions builds both .exe files and
publishes the release, which installed copies pick up within a few hours (or at
their next start):

```
npm version patch
git push --follow-tags
```

`npm run dist` builds the same files locally into `release/` without
publishing.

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

## Songs

Songs save themselves as you work: there is no Save button. Each song is a
folder in `Documents\Music Maker` holding `song.json`, plain JSON you can read,
diff or back up. Every time a song is opened, its previous file is copied to
`backups/` (the last 20 are kept). The folder icon at top left lists your songs.

- **Tracks:** each has its own sound, volume, pan, mute and solo. Click a
  track's sound name, or pick from the library, to change it.
- **Regions:** drag to move (Alt+drag copies), drag the right edge to resize,
  the top-right corner to repeat, the left edge to trim. Double-click an empty
  lane for a new one; double-click a region to open it in the piano roll.
- **Piano roll:** Ctrl+click or double-click to add a note, drag to move,
  drag a note's end to resize, double-click a note to delete it. The lane below
  edits velocity, vibrato, bend and pedal. Quantize is kept apart from what you
  played, so you can change its strength later.
- **Recording:** R records on the selected track, with a one-bar count-in and
  metronome if they are on. With the loop on, each pass layers into the same
  region. Notes are timed by what you heard, so audio delay does not make them late.
  **Capture** (Shift+R) gets back what you just played without recording.
- **The ruler:** drag the top strip for the loop. Right-click for tempo changes,
  time signatures, markers and empty bars. The bottom strip holds sections:
  double-click to name one, drag it to move everything in it (Alt: a copy).
- **Linked copies:** Ctrl+Alt+drag. A change to one changes them all.
- **Piano roll tools:** humanize, strum, legato, arpeggiate, chords and
  grooves are under **Tools**; **Ghosts** shows other tracks' notes. Right-click
  a note for its chance of playing and quick repeats. Regions selected
  together in the timeline are edited together.
- **Automation:** right-click any knob to automate it, or press the Write
  button and move it while the song plays. Drag the dot in the middle of a
  line to bend it. The Song tab has the tempo and the master.

## Drums

A drum track (**+ Track → Drum track**) plays the FM-1's 808 kit from a step
grid. The **Kit** tab sets each drum; the kick has presets (Classic 808, Long
boom, Deep sub, Tight punch, Click, Thud, Tuned high, Trap 808, Hard techno,
Fuzz, Folded, Lo-fi), matched in loudness so switching does not jump in level.

## Samples

**Audio tracks** play recordings on the timeline. Drop audio files (WAV, MP3,
OGG, FLAC, M4A, AIFF) onto the lanes, double-click an empty audio lane, or use
**+ Track → Audio track**. Clips move, trim from either edge and split like
note regions; the **Clip** tab sets a clip's gain and records the microphone
onto the track from the playhead.

**Sampler tracks** (**+ Track → Sampler track**, or **Chop in a sampler** on a
clip's menu) have two modes in the **Sampler** tab:

- **Chop**: the sample cut across 16 pads, played by notes C4–D#5 (keys
  A W S E D F T G Y H U J K O L P at the default octave). **At hits** cuts at
  the 16 strongest hits, **16 even** / **8 even** cut evenly. Drag a slice
  edge (it snaps to a zero crossing; Shift for free), click an empty spot to
  add a pad there, Delete clears one. Each pad has its own pitch, gain and
  reverse. **One-shot** plays the whole slice whatever the note length;
  **Choke** stops the last pad when a new one starts.
- **Classic**: one sample pitched across the keyboard from its root note
  (**Find pitch** detects it), with start and end, loop and reverse.

Both have gain and an attack/decay/sustain/release envelope. **Wave** and
**Spectrum** switch the view to a spectrogram; Ctrl+wheel zooms. **Record**
takes a sample from the microphone (silence trimmed off the ends).

Samples are stored in the song folder, in `samples/`, as 16-bit WAV.

A free sample library is in `Documents\Sample Libraries\VCSL`: the Versilian
Community Sample Library, CC0 (public domain, fine in the game with no credit
needed), about 4,200 WAVs, regrouped from the original instrument families
into Keys (pianos, harpsichords, organs), Mallets (with kalimbas and mbiras),
Wind, Strings, Percussion (kicks, snares, toms and timpani, hand drums,
cymbals and gongs, shakers and tambourines, hits and clicks), TX81Z (three
FM patches) and Sound Effects. Most file names carry their note
("Xylo_Hard_C4"); the sampler reads it for the root, checked against the pitch
it hears, since some sets number octaves one lower.

## Export (Ctrl+E)

**Export to Cinderlift** renders the loop range, or the whole song when the loop
is off, as a seamless loop: the reverb and notes still ringing at the end carry
on over the start, so it repeats with no click. It writes the game's two files,
`res/music/<track>.wav` (stereo, 22,050 Hz, 16-bit) and `web/music/<track>.m4a`,
for the `title`, `game` or `boss` track. It finds the Cinderlift folder on the
Desktop (or asks), asks before replacing a track, and first copies the old files
to `Documents\Music Maker\Game music backups`. A development build of the
game plays the new WAV at once; rebuild to embed it in the executable.

**Hear it as the game** (in the Export window) plays everything at the game's
22,050 Hz, which holds nothing above 11 kHz, and its 18% music level. A badge
by the meters shows while it is on; click it to turn it off.

Also: **WAV** (44.1 kHz, 24-bit, with its tail), **Seamless loop WAV**, and
**MIDI** (every track as heard, drums on channel 10). **Import MIDI…** in the
Songs window adds a MIDI file's parts to the open song as new tracks.

## Claude interface

A Claude session can work on the song open in the app: read it, write parts,
pick sounds, set effects and mixes, measure the result, play it, and export it
to the game. Each change is one undo step named "Claude: …", so you watch it
happen and Ctrl+Z takes back a whole step.

Use `listen` with an audio-capable MCP client to audition the mix without
moving the playhead or playing through the speakers. The default is four bars
of mono WAV at 22.05 kHz. Pick a range with `start_bar` and `end_bar` (both
inclusive, up to 30 seconds), isolate a `track` by name or id, or request
`stereo: true` for 44.1 kHz. The CLI can save the audio to a new file, e.g.

```powershell
node scripts/claude-call.mjs listen '{"start_bar":5,"end_bar":8,"stereo":true}' preview.wav
```

For text-only clients and precise measurements, `analyze` reports
loudness overall and by section, peaks and limiting, the
balance across eight frequency bands, each track's level, the key, notes
outside it, and notes that rub (minor seconds, major sevenths, minor ninths,
long tritones).

**Setup:** the app must be open. A Claude Code session started in this folder
picks up the server from `.mcp.json` (approve it when asked). Elsewhere:

```
claude mcp add music-maker -- node C:\path\to\music-maker\mcp\server.mjs
```

The tools: `song`, `notes`, `write_part`, `edit` (any song command, see
`app/src/song/commands.ts`), `sounds`, `controls`, `listen`, `analyze`, `transport`,
`undo`, `songs`, `export_game`, `samples` (import audio files by path,
analyze a sample's levels, pitch, tempo and hits, look at it as a spectrogram
or waveform image, and chop a sampler's pads). `node scripts/claude-call.mjs <tool> [json]`
calls one by hand.

How it connects: `mcp/server.mjs` speaks MCP over stdio and forwards each call
to a port the app opens on 127.0.0.1 only, with a random token, both written to
`%APPDATA%\music-maker\claude-bridge.json` while the app runs. The page runs
the call (`app/src/claude/bridge.ts`).

## Keys

| Key | Does |
| --- | --- |
| A W S E D F T G Y H U J K O L P ; ' | Piano keys, from C |
| Z / X | Octave down / up |
| C / V | Softer / harder |
| Tab (hold) | Sustain pedal |
| Space | Play / stop |
| R | Record / stop |
| Shift+R | Capture what was just played |
| Enter | Back to the start (or the loop start) |
| Ctrl+Z, Ctrl+Shift+Z | Undo, redo |
| Delete | Delete selected regions or notes |
| Ctrl+C, X, V, D | Copy, cut, paste at the playhead, duplicate |
| Ctrl+Shift+D | Linked copy of the selected regions |
| Ctrl+J | Merge the selected regions, or write out a looped one |
| Ctrl+T | Split regions at the playhead |
| Ctrl+A | Select all (regions or notes, whichever panel you clicked last) |
| Arrows (piano roll) | Transpose (Shift: octave), move by the snap (Shift: bar) |
| Up / Down (library) | Previous / next sound |
| Ctrl+F | Search sounds |
| Ctrl+O | Songs |
| Ctrl+E | Export |
| Ctrl+wheel | Zoom |
| Esc | Stop all sound |

Letters always play notes, as in GarageBand's Musical Typing, so shortcuts
use the keys the piano does not.

MIDI keyboards are picked up when plugged in: notes, sustain, mod wheel, pitch
bend and program change. Right-click a knob on screen to set a hardware knob for
it; a track's ⋯ menu has a MIDI output for playing an external synth.

**Engine** (in the Sound tab) switches a track's arithmetic. *FM-1* follows
the FM-1's published synth, 14-bit, with a little grit. *Clean* is Google
MSFA's 24-bit maths with the two features MSFA lacks added.

## Checks

| Command | Checks |
| --- | --- |
| `npm test` | All of the below except the smoke test |
| `npm run test:app` | Songs, commands, undo, the song player against the real engine |
| `npm run test:engine` | Every voice against Google MSFA and FM1 Open, then a stress test natively and as WebAssembly, which must match bit for bit |
| `npm run smoke` | Opens the desktop window on a throwaway profile: plays all 160 sounds, edits a song, closes at once, reopens it and checks it is byte-for-byte the same; then plays the whole demo in real time with no dropouts allowed while it drives the Claude tools over the real port and exports into a stand-in Cinderlift folder |
| `npm run check` | TypeScript types |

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
| `banks/` | Sound banks and their sources; see `banks/README.md` |
| `scripts/` | Build, test and download scripts |
