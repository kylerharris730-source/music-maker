# Music maker: feature plan

Status: version 1's five milestones are built (December 2026). What each one
was checked against is under the build order below.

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

## 5. Later versions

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

## 6. Left out on purpose

VST hosting, sheet music, cloud collaboration, a large loop library, guitar amp models, video, and automatic time-stretching of recordings. Any of these can move back in if you want it.

---

## 7. Changes you may want to make

1. **App style.** The plan uses Electron. Pick native C++ if VST plugins matter more to you than getting there quickly.
2. **Claude interface timing.** It is milestone 5. It could move to right after milestone 2, before the mix and effects exist.
3. **Acoustic piano.** It waits for version 2. It could come into version 1 if you want it for the game now.
4. **Hardware.** No MIDI keyboard or FM-1 is plugged in right now. If you own an FM-1, we can record it and compare against the real thing.
