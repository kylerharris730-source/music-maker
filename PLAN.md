# Music maker: feature plan

Status: version 1's five milestones are built (December 2026). What each one
was checked against is under the build order below. What comes next is in
section 5, from a review in December 2026.

The goal is a GarageBand-style music maker for Windows that you own and can wire anything into. Its first job is making music for Cinderlift, whose tracks currently come from GarageBand exports. Its first instrument is the FM-1's 6-operator FM synth.

Cross out, move or add anything. Version 1 is the part you are approving; later versions are listed so version 1 leaves room for them.

---

## 1. What we are starting from

| What | Where | State |
| --- | --- | --- |
| FM piano recreation | `cinderlift/tools/render_classic_fm_piano.py` | Matches Google's MSFA synth core on all 176,400 samples of its test, per its validation file |
| FM-1 factory bank 1 and DX7 ROM1A | `cinderlift/res/audio_studies/fm_classic/sources/` | 64 voices, already on disk |
| FM-1 factory banks 2 to 4 | github.com/KingParamount/fm1-factory-presets | 96 more voices, to download |
| Compiled MSFA reference | `cinderlift/build/fm-research/reference/` | Usable as the test yardstick |
| Emscripten 6.0.8, Node 24, Visual Studio 2022 | Installed | No new compiler needed |

### What "perfect dupe" covers today

The match is real but narrow. It covers one voice (E.PIANO 1), one note (C4) and one velocity, rendered offline in Python, with 2 of the 32 operator layouts written. It matches Google's MSFA software, not a recording of an FM-1.

MSFA itself is also missing two things these sounds use (corrected in milestone 1; the first count read the wrong patch byte):

- **Volume wobble (LFO amplitude modulation).** 22 voices: Organ 2, ORGAN 3, ORGAN 4, SYN PAD 4, SYN PAD 6 and ORGAN 8 in bank 1; BASS 1 and GUITAR 4 in bank 2; BRASS 1, WOODWIND 2, 3, 4, 6 and 8, and VOICE 2, 3 and 6 in bank 3; MONO M and ECHO in bank 4; GUITAR 1, FLUTE 1 and VOICE 1 in ROM1A.
- **Feedback through more than one operator (algorithms 4 and 6, with feedback above 0).** 8 voices: PIANO3, DS GUITAR2, DS GUITAR3, DS GUITAR8, WOODWIND 3, BRASS 7, KALIMBA and ECHO.

So 28 of the 160 voices would sound wrong on a straight MSFA port. Milestone 1 found that FM1 Open, the FM-1's published synth, has both, under the Apache licence. The engine now offers two models: **FM-1**, which follows FM1 Open's arithmetic, and **Clean**, which is MSFA plus those two features.

### The FM-1's "PIANO 1" is an electric piano

Its sound settings are byte-for-byte Yamaha's E.PIANO 1. All eight FM-1 "PIANO" voices trace back to electric pianos. The acoustic-style FM piano is ROM1A's PIANO 1. Both will be there on first launch. A realistic acoustic piano needs recorded samples, which is version 2.

---

## 2. How it is built

**Sound engine: C++11 with no dependencies.** The same code is compiled three ways:

1. WebAssembly, for live sound in the app.
2. A Windows command-line program, for exports and tests.
3. Later, directly into Cinderlift, which is also C++11 and also has a browser build.

**App: TypeScript in an Electron window.** You double-click it like any program. It is the fastest way to get a good timeline and piano roll, and the same screens run in a browser, so Claude can open and test them.

**Every edit is a named command.** Adding a note, turning a knob and loading a sound all go through one list of commands. That gives us undo, autosave and MIDI knob mapping, and it is what makes the Claude interface cheap to add.

**Everything is a node with typed connections (audio, control, notes).** Version 1 only shows tracks and effect chains. The modular rack later exposes the same wiring.

**Songs are folders with a readable JSON file.** You can put them in git and any script can read or write them.

### What we give up

- **No VST plugins.** Hosting them would mean a native C++ app (JUCE) and much slower interface work.
- **Some delay when playing live.** Browser audio on Windows adds delay between key and sound. Measured in milestone 1 on your PC: the browser estimates 14 to 19 ms from key press to speaker, with the smallest audio buffer. About 8 ms of that is converting the engine's 44.1 kHz to the sound card's 48 kHz. If it feels bad, we swap in a native audio output and keep the engine.

### License rules

Cinderlift is headed for Steam, so this matters if the engine ever ships inside it.

- **Engine code comes only from permissive sources:** MSFA (Apache-2.0), FM1 Open's synth core (Apache-2.0: its voice, envelope, LFO and pitch-envelope files), DaisySP 808 drums and plucked string (MIT), Open303 (MIT), Mutable Instruments modules (MIT), Felucca-Engines (MIT).
- **No GPL code in the engine:** that rules out copying FM1 Open's maths and mixing files (dx7math.c, dx7synth.c, fixed.c), the FM-1 app and effects, the Felucca firmware, Dexed outside its MSFA folder, and VCV Rack. We can run them next to ours as test references; the tests compile them from a separate download, never into the engine. `engine/licenses/NOTICE.md` lists what came from where.
- **Factory sounds stay in the app, not in the game.** M-VAVE labels its 128 voices Apache-2.0, but 40 of them trace to Yamaha cartridges and most of the rest to a community collection. Shipping rendered music avoids shipping that data.

---

## 3. Version 1: make a finished game track

### FM synth
- All 32 algorithms, 6 operators, and every DX7 voice setting
- 160 sounds: all 128 FM-1 factory voices plus the 32 in ROM1A
- 16 notes at once per track
- Sound browser by category, with search, favorites and original names shown ("PIANO 1" is E.PIANO 1)
- Sound editor: clickable algorithm diagram, draggable envelopes, per-operator on/off
- Load and save DX7 `.syx` files, so the thousands of free DX7 sounds online work
- Pitch bend, mod wheel, sustain, mono mode and glide

### Drums
- 808-style drum machine, built on the same MIT-licensed models the FM-1 uses
- Step grid with per-step loudness, swing and pattern lengths from 1 to 64 steps

### Playing and recording
- Computer keyboard as a piano, plus a clickable on-screen one
- USB MIDI keyboards, detected when plugged in
- Record with metronome and count-in, and layer over a loop
- Quantize after recording, with a strength control, so the original timing is never lost

### Arranging
- Timeline with instrument and drum tracks
- Regions you can drag, split, copy, and pull out to repeat, as in GarageBand
- Loop range, tempo from 30 to 300, time signatures, named markers
- Mute, solo, volume, pan

### Piano roll
- Draw, select, move, stretch and copy notes
- Lanes for velocity, pitch bend and mod wheel
- Snap, swing, transpose, and scale highlighting with optional lock to scale

### Mixer and effects
- Per track: EQ, filter, compressor, drive, chorus, phaser, tempo-synced delay
- Shared reverb that tracks send to
- Master limiter with loudness and clipping meters
- The chorus from your e-piano study, saved as a preset
- Automation: draw any knob's movement over time

### Getting music into Cinderlift
- **Export to game** writes the `title`, `game` or `boss` track in the format the game reads (stereo, 22,050 Hz, 16-bit WAV), plus the `.m4a` for the browser build
- Asks before replacing a track and keeps the old one
- Seamless loops: reverb and note tails from the end wrap into the start
- **Hear it as the game** button: plays at 22,050 Hz and the game's 18% music level. That rate removes everything above about 11 kHz, so bright FM bells will sound duller in the game than in the app
- Ordinary WAV export, and MIDI file import and export

### Projects
- Autosave, unlimited undo, crash recovery

### Claude interface
- An MCP server, so a Claude session can work on the song you have open
- Claude can read the song, write and edit notes, pick and edit sounds, set effects, and export
- You see each change live, and one undo removes everything Claude did in a step
- Claude cannot hear, so it gets measurements back: loudness, clipping, frequency balance, and which notes clash

---

## 4. Build order

Each milestone ends with something you can use.

| # | You get | Done when |
| --- | --- | --- |
| 1 | **Playable FM synth.** A window with a keyboard, all 160 sounds and the sound browser | The engine matches MSFA sample-for-sample across many notes and velocities on every voice MSFA fully supports. Voices needing the two missing features are checked against a second synth. Key-to-sound delay is measured |
| 2 | **Write a song.** Tracks, regions, piano roll, recording, undo, saving | You can record a loop, fix it, close the app and reopen it unchanged |
| 3 | **Make it sound good.** Drums, mixer, effects, automation, sound editor | A full song plays with no dropouts on your PC |
| 4 | **Put it in the game.** Export and looping | The boss theme, now a Python script, is rebuilt as an editable song and loops in Cinderlift with no click |
| 5 | **Claude interface** | Claude writes a part into an open song and one undo removes it |

### Where each milestone stands

- **3. Make it sound good: done.** `npm run smoke` plays the whole demo
  (80 s) in the desktop window in real time: 0 dropouts. Pressing play in the
  first second after the app opens can give one 1.7 ms underrun while the sound
  card settles; after that, none. Kick presets came later (12, level-matched).
- **4. Put it in the game: done, apart from the last step.** Export writes the
  seamless loop (22,050 Hz WAV and .m4a) into Cinderlift, with backups; the
  .m4a uses an edit list so Chromium decodes it to the exact loop length. The
  boss theme is rebuilt from `generate_boss_music.py` as the editable song
  "Boss theme", made through the Claude interface: same 24 bars, notes and
  sections, within 0.3 dB of the original's level and with its loop seam as
  smooth as the original's. Not yet written into the game: that replaces the
  boss track, so it waits for your listen and your OK. Differences: FM sounds
  in place of the script's hand-made voices, and no sidechain duck of the bass
  under the kick (the mixer has no sidechain yet).
- **5. Claude interface: done.** `mcp/server.mjs` and `.mcp.json`; 11 tools;
  each call is one undo step ("Claude: …"). The smoke test drives it over the
  real port while the demo plays: reads the song, writes a part, one undo
  removes it, measures, exports.

- **Samples: done.** Audio tracks (drop or import files; clips trim and
  split; record from the mic onto the track). Sampler tracks with Chop mode
  (16 pads cut at hits or evenly, per-pad pitch, gain, reverse, one-shot,
  choke) and Classic mode (pitched from the root, loop, reverse), with a
  waveform or spectrogram view and mic recording. Samples are stored as WAV
  in the song folder. The Claude interface gained `samples`, which returns
  spectrogram pictures. The engine's memory now grows as samples load.

---

## 5. Next: the December 2026 review

A review of the code, the app and the 18 saved songs (61 app tests passing)
found Music Maker is already a real DAW for sample-based game music. What it
lacks is mixing flexibility, audio manipulation, recording and ways to handle
bigger projects. These suggestions are mostly accepted; they now come ahead of
versions 2 to 4 below.

The songs show how the app is really used: 270 of 300 tracks are samplers,
228 of them in Chop mode. Sampler and mixing work comes first for that reason.
Two items under "Left out on purpose", VST hosting and time-stretching, move
back in.

### Fix first: bugs the review found

- **Missing samples give a silent or partial export.** "Frostfield - Figure
  Eight" rendered at −120 dB before its samples loaded and −7.2 dB after, and
  both runs reported success. Export must wait for every sample and warn about
  missing files (`app/src/audio/render.ts`). Fixed: exports and Claude's
  analyze and listen wait for the song's samples, and a render refuses to run
  while any sample a track plays is not loaded, naming it.
- **MIDI export ignores the loop range.** With a 4-bar loop on, the MIDI is
  byte-for-byte the whole song, though the dialog says the range applies
  (`app/src/song/midi.ts`). Fixed: it exports the same range as the audio,
  starting at 0, with notes cut at the edges.
- **Duplicating a track drops its automation.** It copies regions, effects,
  sampler and mixer settings but not automation lanes (`app/src/ui/arrange.ts`).
  Fixed.
- **A failed save can say "Saved".** The save catches its own errors, Ctrl+S
  then reports success, and the window can close after a failed save
  (`app/src/ui/songs.ts`, `app/src/main.ts`). Fixed: Ctrl+S only says
  "Saved" when it is; opening or making another song is refused while the open
  one cannot be saved; closing the window or installing an update asks first.
  Still to do: Save As, named versions, recovery snapshots and a dialog to
  relink missing samples.
- **The top bar jittered during playback.** The limiter's "−x dB" readout
  came and went and pushed everything sideways. Fixed: every readout in the bar
  keeps a fixed width.
- **32-track engine limit.** Some songs already use 24 tracks. Fixed: 64
  tracks, with a test that the engine and the app agree and the last one plays.

### Priorities

| Feature | Priority | Why |
| --- | --- | --- |
| Time-stretching and warping | Critical | Change a sample's tempo without its pitch; line up loops and vocals |
| Pitch shifting on its own | Critical | Transpose recordings without changing their length |
| Sidechain compression | Critical | Duck the bass under the kick, or instruments under a vocal. The boss theme already needed it |
| Mixer buses and groups | Critical | Process all the drums or all the instruments together |
| Audio fades and crossfades | Critical | Smooth joins between recordings and sample cuts. Done in 0.2 |
| Reorderable effects | High | Any order, more than one of the same effect |
| Stem export | High | Every track or group as its own synced file. Done in 0.2 |
| Freeze and flatten | High | Save CPU; turn an instrument into editable audio |
| Sample browser | High | Search folders, preview, favourites, filter by BPM or key |
| Tempo automation | High | Tempo changes and accelerandos |
| Track folders | High | Fold related tracks in big arrangements. Done in 0.2 |
| VST3 hosting | High, long-term | Third-party instruments and effects |

### Sampler: make it the strongest part

It already has transient and pitch detection, a spectrogram and automatic
chopping. To add:

- Warp markers to line up single beats; BPM and key detection shown in the UI
- Drag a slice straight onto the timeline; turn a chopped sample into the MIDI
  that plays the original back
- Per-pad envelopes, filters, effects and output routing
- Several audio files in one sampler; multisampling with velocity layers
- Adjustable choke groups
- Resample from another track or the master
- Save sampler instruments and kits for use in other songs
- Formant shifting for vocals; optional stem separation (vocals, drums,
  instruments)

### Mixing and mastering

The mixer has a fixed effect order and one shared reverb. To add:

- Graphic parametric EQ with a live analyser
- Several sends and returns; parallel processing; sidechain routing
- Pre- and post-fader meters; gain-reduction meters on each compressor
- Stereo width, mono check, phase invert and a correlation meter
- A master effects chain; delay compensation where needed
- New effects: multiband compressor, dynamic EQ, de-esser, gate, saturation
  and tape, convolution reverb, flanger, tremolo and auto-pan, bitcrusher with
  sample-rate reduction, transient shaper, pitch correction, clipper, granular
- Reference-track comparison with automatic loudness matching

### Piano roll and writing

It already has scale lock, swing, velocity editing and non-destructive
quantize. To add:

- Ghost notes from other tracks (for bass lines against chords, harmonies)
- Edit several regions at once
- Chord generator and chord detection; arpeggiator
- Humanize timing and velocity; strum and legato tools
- Note probability and ratchets
- Groove from audio or MIDI; saved groove templates
- MIDI learn for hardware knobs; MIDI out to external synths
- Capture: get back what was played before Record was pressed

### Arranging and automation

Automation is tied to song time, so moving a chorus leaves its filter sweeps
and volume moves behind. To add:

- Named sections that move, copy and reorder as one
- Track and region colours of your choice; per-track heights
- A whole-song overview strip
- Linked region copies that change together; merge and consolidate regions
- A snap setting separate from zoom
- Curved automation; recording automation by moving knobs while playing
- Several automation lanes visible per track; automation for master and
  instrument settings
- Automation that can follow regions when they move or are copied
- Time-signature changes inside a song

### Recording

Mic recording works, but only one track at a time. To add:

- Record-arm on each track; several tracks recording at once
- Input monitoring through effects
- Punch in and out; loop recording into takes; comping the best parts
- Audio device and buffer settings; latency calibration; ASIO on Windows
- 24-bit or 32-bit float recording and sample storage (samples are stored
  16-bit 44.1 kHz now, though export does 24-bit); project sample rate setting
- Streaming long recordings from disk

### Interface

Keep the dark theme, orange accents and coloured tracks. The problem is space;
at 1280 × 720:

| Seen | Change |
| --- | --- |
| Five mixer channels fit in the demo | Collapsible master section, compact channel strips. Done |
| Less than an octave shows in the piano roll at its default size | Maximize button and vertical zoom. Done |
| The song title was cut to a few characters | Reorganize the top bar so it fits narrow windows. Done |
| Effects need a lot of scrolling | Collapsible, draggable effect modules. Collapsible done; dragging comes with reorderable effects |
| The export dialog is mostly about Cinderlift | General audio export first; game export on its own tab. Done |
| Audio and MIDI recording work differently | One Record button that records every armed track. Done |

Also: panels that detach, custom keyboard shortcuts, saved layouts and a
searchable command palette.

### Building on the Claude interface

- Other arrangements made alongside the original, not over it
- Find instruments masking each other; suggest mix changes with an A/B listen
- Drum fills and melody variations from selected regions
- Find matching samples in the local library; build instrument racks from
  sample folders
- A visual history of Claude's changes, each one kept or rejected on its own
- Calm, combat and boss versions of one song, in sync, for adaptive game music
- A Session View (a clip launcher) to try loop combinations before arranging

### Order

| Version | Focus |
| --- | --- |
| 0.2 | The bugs above, project recovery, interface space, fades, track folders, stem export |
| 0.3 | Time-stretching, pitch shifting, warping, sample browser, the sampler work |
| 0.4 | Mixer routing, buses, sidechain, reorderable effects, graphic EQ |
| 0.5 | Automation, piano roll tools, arranging |
| 0.6 | Multitrack recording, comping, audio settings, higher-resolution audio |
| 0.7 | More instruments and effects, multisampling, modular sound design (versions 2 and 3 below) |
| 1.0 | Performance, full production testing |
| After 1.0 | Plugin hosting (VST3) |

### 0.2 progress

- Done: project safety. A recovery copy is saved every ten minutes. You can save
  named versions and restore any version or backup. Save As copies a song with
  its samples. Missing sample files are reported, and you can relink them one
  by one or by searching a folder.
- Done: audio fades and crossfades. Each audio clip has a fade in and a fade
  out with equal-power curves. You set them with the handles at the top of
  the clip or with knobs in the Audio panel. Clips that overlap on one track
  crossfade across the overlap. Splitting a clip keeps the outer fades.
- Done: track folders. Put a track in a new folder from its menu, or drag a
  track header onto a folder's header or among its tracks. A folder folds
  away and shows its tracks' regions as thin bars. Its M and S buttons mute
  or solo every track in it. Folding is part of the view, not undo. Claude
  can use the addFolder, updateFolder and removeFolder commands.
- Done: stem export. Export ▸ Stems renders each track you hear, or each
  folder, as its own WAV into a new folder. The stems are all the length of
  the mix and start together. They skip the master limiter and are written
  as 32-bit float, so together they add up to the mix (a test checks this).
  You can tick an option to send each stem through the limiter instead.
- Done: 64 tracks instead of 32. The engine starts with 64 MB of memory, since
  each track's effects hold about 0.75 MB, mostly the two-second delay line.
  Rendering speed is unchanged.
- Done: interface space, checked at 1280 × 720.
  - Mixer: narrow channel strips, and the reverb, limiter and loudness fold
    down to the master fader. About three times as many channels fit. Strip
    colours now match the timeline.
  - Any panel can be maximized from its tab bar. The piano roll has a row
    height control (Alt+wheel, or Ctrl+wheel over the keys); maximized with
    short rows it shows about five octaves.
  - Top bar: it no longer overflows and scrolls the window sideways. As the
    window narrows, the status lines (now in the meter's tooltip), the output
    meter, the Sounds label, and the undo, voices and reduction readouts drop
    out in turn. The song title keeps 166 px or more down to the 980 px
    minimum window.
  - Effects fold to their title row, switching one on opens it, and "Fold the
    off ones" tidies the panel. Dragging effects into a new order waits for
    reorderable effects in 0.4.
  - Export opens on a Files tab (WAV, loop, MIDI, stems); Cinderlift has its
    own tab, and the last tab used comes back.
  - One Record button for every armed track came with the recording work in 0.6.

### 0.3 progress

- Done: time-stretching. An audio clip can follow the song tempo from its own
  BPM. Beats mode cuts the audio at its hits and moves each piece to its new
  place, for drums and loops. Tones mode is a phase vocoder that keeps the
  pitch, for held notes and vocals. The stretched audio is made on a worker
  thread and kept with the song's samples, so playback costs nothing extra;
  the clip shows its old waveform, dimmed, until it is ready.
- Done: pitch shifting on its own, in semitones and cents, with the length
  kept.
- Done: warp markers. Double-click the strip under the clip's waveform to pin
  a moment of the recording to a beat, and drag it; it snaps to 16ths (Shift
  moves it freely). "Line up hits" pins every clear hit to its nearest 16th.
  The panel says the tempo and key it hears.
- Done: the sample browser, a Samples tab beside Sounds. Add folders, search,
  filter by BPM and key (worked out in the background and remembered), star
  favourites, hear a sample with a click or the arrow keys, and drag or
  double-click it onto the timeline or into a sampler.
- Done: the sampler work.
  - Each pad has its own envelope, a low-pass or high-pass filter with cutoff
    and resonance, and a choke group (1 to 8: closed hat cuts open hat).
  - A pad can play its own file instead of a slice of the main sample, so
    one sampler holds a whole kit.
  - Classic mode takes more samples, each on its own keys and velocities, for
    multisampling and velocity layers. A root comes from the file name or is
    heard; "Spread keys" shares the keyboard between them.
  - Drag a pad's slice onto the timeline as an audio clip.
  - "Notes from the chop" writes the notes that play the chopped sample back
    as it was.
  - "To its own track" moves a pad and its notes to a sampler track of its
    own, which gives it its own effects and mixer channel. Effects on a
    single pad wait for the effect routing in 0.4.
  - Resample any track, or the mix, over the loop range or the whole song,
    onto a new audio track (track menu) or into a sampler (More ▾).
  - Save a sampler and its samples as a kit and load it into any song. Kits
    live in Documents\Music Maker\Sampler kits.

### 0.4 progress

- Done: effects in any order. A track's effects are a chain of up to 12, in
  the order you drag them, and a chain can hold the same effect twice (a
  second EQ or compressor). "+ Effect" adds one; each card's ⋯ menu moves,
  duplicates or removes it. Songs from before keep the old fixed order and
  sound exactly as they did (the smoke test's loudness is unchanged).
- Done: buses. A bus track plays what other tracks play into it (their
  output) or send to it, through its own effects and fader, and can play
  into another bus. Make one from + Track, a track's Output menu, or a
  folder's menu ("Play into a new bus"). Solo follows the routing: soloing a
  track keeps the buses after it, soloing a bus keeps what plays into it.
  Loops are refused.
- Done: sends. Up to four per track, each before or after the fader, with
  its level automatable. "A new return with a reverb" makes a bus with a
  fully wet reverb and sends to it. The old shared reverb send still works.
- Done: sidechain. A compressor can listen to another track (after its
  effects, before its fader, so a muted ghost kick still works). Tracks
  render in an order that puts the key first. The compressor card and every
  mixer strip show how much it is turning the track down.
- Done: parametric EQ. Six bands (low and high cuts at 12 or 24 dB an
  octave, shelves, bells, a notch), drawn as a curve: drag a dot, use the
  wheel for its width, double-click to switch it on or off, right-click for
  its shape. The track's sound after its effects is drawn behind the curve.
- Also new: a Reverb effect for any chain, and a Utility (gain, stereo
  width, phase invert, mono bass).
- Stems keep the buses their tracks play or send into, so each stem has its
  bus effects. A bus is not a stem of its own.
- Still to do from the mixing list: pre- and post-fader meters and a
  correlation meter, a master effects chain, delay compensation (no effect
  adds delay yet), the other new effects (multiband, de-esser, gate…) and
  reference-track comparison.

### Drums, after 0.4

- Done: the step grid has square steps, zooms (Ctrl+wheel, or Fit) and
  scrolls both ways, up to 1024 steps, with the song's bar numbers on top and
  the drums' names always in view. It turns the page while playing.
- Done: a sampler in chop mode can use the step grid too. Steps / Piano roll
  switches either way for any drum track, and each track remembers it.
- Done: pads have names, shown in the grid, on the piano roll's keys and on
  the pads. Clearing a pad leaves the others where they are.
- Done: kits. A drum track can swap between the 808, four kits made in code
  (House machine, Trap, Dusty sampler, 8-bit) and kits you saved; the beat
  moves to the same drums of the new kit.
- Done: five recorded kits (Rock room, Jazz club, Old tape jazz, Small
  garage, Hand drums) from CC0 libraries: Virtuosity Drums, Big Rusty Drums
  and Swirly Drums. scripts/build-kits.mjs makes them (4.8 MB, committed);
  credits are in app/public/kits/CREDITS.md. Every kit is level with the 808.
  The vintage drum machine samples found online carry no clear licence, so
  none is used.
- Later, perhaps: several velocities and takes per drum in a kit, and
  hearing a kit before choosing it.

### 0.5 progress

- Done: a tempo map and time-signature changes. Tempos jump or glide; bars,
  the metronome, exports, audio clips and stretching all follow them. Edit
  them on the ruler (right-click) or draw them in Automation, Song.
- Done: sections. A strip under the bar numbers names stretches of the song.
  Moving, copying or deleting one takes its regions, automation, tempo and
  markers along. Empty bars can be inserted, and the loop range cut out.
- Done: automation. Lanes stack, lines bend, and the master and instrument
  settings (FM voice, 808 kit, sampler envelope, glide) have lanes too. FM
  voice lanes are heard from the next note on. The Write button records any
  knob or fader moved while playing, and lets go when you do. "Follow regions"
  takes the automation under a region along when it moves or is copied.
- Done: linked copies, merging, writing out loops, colours, heights per
  track, the overview strip, and snap apart from zoom.
- Done: piano roll. Ghost notes, editing the selected regions together, chord
  names per bar and for the chosen notes, and a Tools menu: humanize, strum,
  legato, arpeggiate, chords on notes, chord progressions. Its settings are
  seen and heard as they move, and are one undo step.
- Done: note chance and repeats, in the piano roll and the step grid. Exports
  always draw the same luck, so two exports of a song are the same file.
- Done: grooves, built in or taken from a region's notes or a recording's
  hits. Saved ones are kept on this computer; a song keeps the ones it uses.
- Done: capture, MIDI learn and MIDI outputs. Learnt knobs are kept with the
  song. MIDI in and out were tested without hardware: the events and bytes
  are checked, but no real controller or synth has been connected yet.
- Later, perhaps: MIDI clock to external synths, and humanize and arpeggio as
  effects that leave the notes alone.

### 0.6 progress

- Done: arming, on every track that plays or records. Record takes down every
  armed track at once, notes and audio, or the selected one when none is
  armed. Arming is not saved, so opening a song never opens a microphone.
- Done: an input and its channels per track, a level meter while armed, and
  monitoring through the track's effects.
- Done: takes and comping. Recording over a clip, or round the loop, adds
  takes to it. The takes editor in the Audio panel chooses between them by
  dragging along them. Clips with takes still move, split, trim, stretch and
  warp as before, and can be joined into one recording.
- Done: punch in and out, over the loop range while the loop is off.
- Done: audio settings: input, output, buffer, recording format, and a
  measured round trip for the devices in use.
- Done: 16-bit, 24-bit or 32-bit float recordings and samples, and exports at
  44.1 or 48 kHz in any of them.
- Done: recordings are written to disk as they are made and come back after a
  crash.
- Tested with the app's own output fed back in as its microphone: hits land
  within about 2 ms of their beats. Measure has not been tried on a real
  microphone and speakers yet.
- Not done: ASIO. Chromium has no way to it, so it waits for a native audio
  engine. An ASIO interface works through its ordinary Windows driver.
- Not done: a project sample rate. The FM engine and its reference tests are
  44.1 kHz, so songs stay at that and only exports are converted.
- Not done: playing long recordings straight from disk. They are held in
  memory, about 21 MB a minute in stereo.

### 0.7 progress

- Done: the modular rack, as an instrument and as an effect: 19 modules of our
  own, cables that carry every held note, feedback loops, a picture of any
  module's wave, automation of every knob, and racks saved for use in any song.
- Done: 22 rack sounds covering the synths planned for version 2 (303 bass,
  plucked string, chip, analog, wavetable) and five rack effects.
- Done: 19 recorded instruments from VCSL. Orchestral strings and brass are not
  among them yet.
- Done: 14 new effects, a chain of them on the master, pre-fader levels, a
  stereo correlation meter, and a reference track matched in loudness.
- Done: tracks wait for one with pitch correction, the only effect that delays.
- Done: velocity layers from file names, and loops in sampler zones (no control
  for the loops on screen yet: only the AI tools set them).
- Done: layers for games, as stems that loop. The game needs its own code to play
  and fade them.
- Done: how to add a module or an effect, in docs/development.md.
- Tested: 52 songs saved with earlier versions sound bit-for-bit the same.

The five biggest wins, in order: time-stretching and pitch shifting; buses,
routing and sidechain; the sample browser; graphic EQ and reorderable effects;
fades, crossfades and automation that follows regions.

Plugin hosting and ASIO are harder from Electron, Web Audio and WebAssembly.
Design the new mixer routing so a native audio engine can take over later while
the interface stays as it is.

---

## 6. Later versions

**Version 2: more sounds**
- Sampler instruments built from free CC0 sample sets (VSCO 2 CE / VCSL): multi-sampled piano and orchestra
- More synths: 303 bass, plucked string, chiptune, analog-style, wavetable
- Arpeggiator and chord helper
- Wire-in kit: a small template for turning any sound code into an instrument
- Layered game music: calm and danger versions of one song that the game fades between

**Version 3: modular rack**
- A rack is an instrument or effect on a track, so patches play inside songs
- Oscillators, filters, envelopes, LFOs, sequencers, mixers, scopes, and the FM operators as separate modules
- Patch cables that carry several notes at once, and feedback loops that work
- Our own modules, since VCV Rack's code is GPL

**Version 4: engine inside the game**
- Cinderlift plays songs live instead of WAVs, so music can react to depth, heat, bosses and danger
- Uses our own sounds, not the factory banks

---

## 7. Left out on purpose

Time-stretching is back in (section 5), and so is VST hosting, after 1.0. Still left out: sheet music, cloud collaboration, a large loop library, guitar amp models and video. Any of these can move back in if you want it.

---

## 8. Changes you may want to make

1. **App style.** The plan uses Electron. Pick native C++ if VST plugins matter more to you than getting there quickly.
2. **Claude interface timing.** It is milestone 5. It could move to right after milestone 2, before the mix and effects exist.
3. **Acoustic piano.** It waits for version 2. It could come into version 1 if you want it for the game now.
4. **Hardware.** No MIDI keyboard or FM-1 is plugged in right now. If you own an FM-1, we can record it and compare against the real thing.
