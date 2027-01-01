# Guide

How everything in Music Maker works. New here? Start with the
[README](../README.md).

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
- **Snap:** the button beside the grid menu, or N, turns snapping to the beat
  off and on, for clips and their edges, fades, loops, takes, warp pins, notes and
  automation alike. It stays how you leave it. Holding Shift while you drag a
  clip or note goes free just once. Sections keep to whole bars.
- **Piano roll:** Ctrl+click or double-click to add a note, drag to move,
  drag a note's end to resize, double-click a note to delete it. The lane below
  edits velocity, vibrato, bend and pedal. Quantize is kept apart from what you
  played, so you can change its strength later.
- **Recording:** R records on every armed track at once (● on the track), or on
  the selected one if none is armed, with a one-bar count-in and metronome if
  they are on. Pressed while the song plays, it joins in there. With the loop
  on, notes from each pass layer into the same region and each pass of audio is
  another take. **Punch**, beside the loop button, records only inside the range
  in the strip above the timeline. Notes are timed by what you heard, so audio delay does not make them late.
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

## Sounds

The library (**Sounds**, or Ctrl+F) has three kinds, and the row under the
search box shows one at a time:

- **FM**: the 160 sounds of the FM-1 and the DX7. The Sound tab edits every part
  of them.
- **Racks**: 22 sounds built from modules: acid and analog basses, plucked
  strings, chip sounds, wavetable pads. The Sound tab shows how each is made.
- **Recorded**: 19 real instruments, recorded note by note: a grand and an
  upright piano, harpsichord, church organs, harp, mallets, bells, recorder,
  saxophone and more. They are free of copyright (CC0), so use them in anything.
  *Take apart in the sampler* turns one into an ordinary sampler track.

### Racks

A rack is a sound made by joining modules with cables. Pick any rack sound and
open the **Sound** tab, or start from an empty one with **+ Track → Rack track**.

- Drag from an output (right side of a module) to an input (left side) to
  connect them, or click one and then the other. An output can feed many inputs,
  and cables into the same input add up.
- Pull a cable off its input to move it or, dropped on nothing, remove it.
- **+ Module** adds one, **Tidy up** lays them out along the cables, and the ×
  on a module takes it out.
- Click a module to see its wave at the top right.
- A cable carries every note you hold at once, and a loop of cables works, for
  feedback.
- Any knob can be automated: right-click it.
- **Save to library…** keeps the sound under *Yours* for every song.

A **Rack** in a track's effects is the same thing for changing a sound: choose
one of the ready ones, or *Open the rack* and build your own. Its four knobs do
whatever you wire the Knobs module to.

## Effects

Every track has a chain of effects, and so does the whole mix: the **Track /
Master** switch at the top left of the Effects tab, or the button under *Master*
in the mixer. **+ Effect** lists all 24, grouped by what they are for. Drag a
card by its title to change the order.

- **Compressor** and **Gate** can listen to another track: a bass that ducks
  under the kick, a pad that opens with the drums.
- **Space** has rooms, a hall, a cathedral, a spring and a reversed echo. Set to
  *A recording*, it takes its echo from any sound you give it.
- **Pitch correction** needs time to listen, so the other tracks wait for it
  (15 ms) and everything stays together.

In the **Mixer**, *Pre* shows levels before the faders. *Stereo* shows how well
the two sides fit together: toward *cancels*, parts will vanish on a phone. And
**Reference…** plays a finished track in place of your mix at the same loudness,
so you can switch between them and compare fairly. It is never part of the song
or an export.

## Drums

A drum track (**+ Track → Drum track**) plays the FM-1's 808 kit from a step
grid. The **Kit** tab sets each drum; the kick has presets (Classic 808, Long
boom, Deep sub, Tight punch, Click, Thud, Tuned high, Trap 808, Hard techno,
Fuzz, Folded, Lo-fi), matched in loudness so switching does not jump in level.

## Samples

**Audio tracks** play recordings on the timeline. Drop audio files (WAV, MP3,
OGG, FLAC, M4A, AIFF) onto the lanes, double-click an empty audio lane, or use
**+ Track → Audio track**. Clips move, trim from either edge and split like
note regions; the **Clip** tab sets a clip's gain, and the track's input, its
channels and whether you hear it through the track's effects.

**Takes**: recording over a clip adds a take to it. Open the clip to see them one
under the other. Drag along a take to hear that stretch of it, click it to swap
it in under the pointer, and drag the line where two meet to move it (Shift: off
the grid). Right-click a take to use it throughout, rename or delete it, or to
join them all into one recording.

**Audio settings** (the sliders in the top bar) has the input, output and buffer
size, how recordings are kept, and the round trip through the sound card.
**Measure** plays a row of quiet clicks and times how long they take to come
back in, so recordings land where you played them.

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

Samples are stored in the song folder, in `samples/`, as 24-bit WAV (or 16-bit
or 32-bit float: Audio settings). A recording is written there as it is made; if
the app goes down halfway, it is back in the song the next time you open it.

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

**Export to Cinderlift** has its own tab, shown only on computers with the
game's folder (on the Desktop, in Documents, in `source\repos` or in your user
folder). It renders the loop range, or the whole song when the loop is off, as a
seamless loop: the reverb and notes still ringing at the end carry on over the
start, so it repeats with no click. It writes the game's two files,
`res/music/<track>.wav` (stereo, 22,050 Hz, 16-bit) and `web/music/<track>.m4a`,
for the `title`, `game` or `boss` track. It asks before replacing a track, and
first copies the old files to `Documents\Music Maker\Game music backups`. A
development build of the game plays the new WAV at once; rebuild to embed it in
the executable.

**Hear it as the game** (on the same tab) plays everything at the game's
22,050 Hz, which holds nothing above 11 kHz, and its 18% music level. A badge
by the meters shows while it is on; click it to turn it off.

**Layers for a game**: put the calm parts of a song in one folder and the
danger parts in another, then choose **Stems** with *One stem per folder* and
*Seamless loops*. The files are exactly as long as each other and at matching
levels, so a game can loop them together and fade one in over the other.

Also: **WAV** (44.1 kHz, 24-bit, with its tail), **Seamless loop WAV**, and
**MIDI** (every track as heard, drums on channel 10). **Import MIDI…** in the
Songs window adds a MIDI file's parts to the open song as new tracks.

## Claude and ChatGPT

Claude or ChatGPT can work on the song open in the app: read it, write parts,
pick sounds, set effects and mixes, measure the result, play it, and export it
to the game. Each change is one undo step named "Claude: …" (whichever AI made it), so you watch it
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

**Setup:** click **Connect AI** at the right of the panel tabs, then **Connect**
beside Claude, ChatGPT or both. It adds Music Maker to that app's settings file and
changes nothing else in it (`electron/ai-apps.cjs`); the
[README](../README.md#connect-your-ai) has the details, and the window has the steps
for doing it by hand and for Claude Code. Music Maker must be open while
you chat. (Working on the source? A Claude Code session started in the repository
picks up the server from `.mcp.json` by itself.)

The tools: `song`, `notes`, `write_part`, `edit` (any song command, see
[`app/src/song/commands.ts`](../app/src/song/commands.ts)), `sounds`, `controls`, `listen`, `analyze`, `transport`,
`undo`, `songs`, `export_game`, `samples` (import audio files by path,
analyze a sample's levels, pitch, tempo and hits, look at it as a spectrogram
or waveform image, and chop a sampler's pads). `node scripts/claude-call.mjs <tool> [json]`
calls one by hand.

How it connects: `mcp/server.mjs` speaks MCP over stdio and forwards each call
to a port the app opens on 127.0.0.1 only, with a random token, both written to
`%APPDATA%\music-maker\claude-bridge.json` while the app runs. The page runs
the call (`app/src/claude/bridge.ts`).

## Keys

On a Mac, read Cmd for Ctrl and Option for Alt.

| Key | Does |
| --- | --- |
| A W S E D F T G Y H U J K O L P ; ' | Piano keys, from C |
| Z / X | Octave down / up |
| C / V | Softer / harder |
| N | Snap to the grid on / off |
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
| Arrows (piano roll) | Transpose (Shift: octave), move by the grid (Shift: bar) |
| Up / Down (library) | Previous / next sound |
| Ctrl+F | Search sounds |
| Ctrl+O | Songs |
| Ctrl+E | Export |
| Ctrl+wheel | Zoom |
| Esc | Stop all sound |
| F1 | This list |

Letters always play notes, as in GarageBand's Musical Typing, so shortcuts
use the keys the piano does not.

MIDI keyboards are picked up when plugged in: notes, sustain, mod wheel, pitch
bend and program change. Right-click a knob on screen to set a hardware knob for
it; a track's ⋯ menu has a MIDI output for playing an external synth.

**Engine** (in the Sound tab) switches a track's arithmetic. *FM-1* follows
the FM-1's published synth, 14-bit, with a little grit. *Clean* is Google
MSFA's 24-bit maths with the two features MSFA lacks added.
