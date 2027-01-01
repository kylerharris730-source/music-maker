# Changes

Each version's notes are shown in the app after it updates, and on its
release page. Newest first; a version's heading is `## x.y.z`.

## 0.8.0

- Music Maker runs on Macs, both Apple silicon and Intel. It is the same app with the same sounds, and songs move between Windows and Mac. The Mac version says when an update is out but can't install it by itself.
- Snap can be switched off: press N, or the Snap button beside the grid menu in the timeline and the piano roll. Clips, their start and end, fades, notes and automation then go exactly where you drag them, until you switch it back on.

## 0.7.1

- A song whose file gets damaged, by a power cut for example, now opens from its newest backup and tells you. Before, it vanished from the list and another song opened. Saves are also safer against power cuts.
- Exports come out at the mix's full level. They were about 2 dB too quiet, and so was a track resampled into an audio track. Songs already exported for a game are quieter than new exports until you export them again.
- The piano roll shows more notes in smaller windows: its toolbar is tighter and the velocity strip shrinks with the panel. What the strip shows is now chosen from a list.
- The Cinderlift tab in the Export window appears only on computers that have the game's folder.
- The on-screen piano fits its panel again, so the letters for playing it from your computer's keys show.
- F1 lists every keyboard shortcut. There is a button for it in the version window too.
- Pasting notes while an audio track or bus is selected puts them on a track that can play them, instead of somewhere silent. Recordings go to audio tracks the same way.
- Moving notes left no longer pushes them off the start of the song, and transposing past the end of the piano no longer squashes a chord.
- Mixer strips show the whole track name in short windows.
- MIDI files with an unusual time signature import; before, the whole file was refused.
- One note on its own is no longer named as a power chord.
- Long messages stay up long enough to read.

## 0.7.0

- Recorded instruments: 19 real ones in the sound library, from a Steinway grand and a church organ to harp, marimba, recorder and wine glasses. Free to use in anything.
- Racks: build your own sounds from modules and patch cables. 22 come ready-made (acid bass, plucked strings, chip sounds, wavetable pads): open the Sound tab to see how each works, and save your own to the library.
- 14 new effects: multiband compressor, dynamic EQ, de-esser, gate, tape, rooms and halls (or the echo of any recording), flanger, tremolo and auto-pan, bitcrusher, transient shaper, clipper, pitch correction, granular, and a rack to build your own. The + Effect menu now sorts them by what they are for.
- Effects on the whole mix: switch the Effects tab from Track to Master.
- Reference track: in the mixer, switch between your song and a finished one at the same loudness.
- The mixer can show levels before the faders, and a stereo meter warns when the two sides cancel out.
- Export layers for a game: loops of the same length and level, one per folder, to fade between calm and danger.
- Add a whole set of samples to a sampler at once: recordings of the same note marked soft and loud, pp and ff or vel1 and vel2 in their names become velocity layers.
- Stems keep their ducking: a bass that dips under the kick now does so in its own stem too.
- Claude and ChatGPT can use all of it, and can build and change racks.

## 0.6.1

- Connect AI is one click: press Connect beside Claude, ChatGPT or both, then restart that app. Both can stay connected and work on the same song. Nothing to paste, and Disconnect takes it out again. The steps for doing it by hand are still there.

## 0.6.0

- Connect AI, at the right of the panel tabs: let Claude or ChatGPT work on the open song. It shows the steps and has a Copy button for everything you paste. Nothing else to install.
- Record several tracks at once: arm them with ● and press Record. Notes and audio, all in one go and one undo step. With nothing armed, Record takes the selected track as before.
- Takes: recording over an audio clip keeps the old one and adds a take, and with the loop on every time round is another. Open the clip to drag along the parts you like best; they cross over smoothly. Join them into one recording when you are done.
- Punch: record only inside the range in the strip above the timeline. The song plays into it, and carries on after it.
- Pick the input and its channels for each track, see its level while it is armed, and turn on Hear input to play through the track's effects.
- Audio settings, in the top bar: input, output, buffer size, and Measure, which times the delay through your sound card so recordings line up.
- Recordings and imported samples are kept in 24-bit, or 16-bit or 32-bit float if you choose. WAV exports can be 48 kHz, and 16, 24 or 32-bit.
- Recordings are written to disk as you play. If the app or the computer goes down halfway, the recording is back in the song next time.
- Audio clips now start on their exact place in the song, up to 1.5 ms closer than before, so split clips join without a seam. Clips that began earlier are heard through the count-in and after it.

## 0.5.0

- Sections: name stretches of the song on the ruler, then drag them to reorder, copy or delete them with everything in them. Insert or cut empty bars across the whole song.
- Tempo and time-signature changes anywhere in a song, as jumps or smooth glides. Right-click the ruler, or draw the tempo in the Automation panel's Song tab.
- Automation: several lanes at once, curved lines, and lanes for the master and for instrument settings. Press the Write button and move a knob while the song plays to record it. Lanes can follow regions when they move.
- Linked copies (Ctrl+Shift+D, or Ctrl+Alt-drag): change one and they all change. Merge regions with Ctrl+J.
- An overview of the whole song above the timeline, a snap setting of its own, colours for tracks, regions and sections, and a height for each track.
- Piano roll: other tracks' notes as ghosts behind yours, several regions edited together, chord names along the top, and a Tools menu with humanize, strum, legato, an arpeggiator, chords, chord progressions and grooves.
- Notes can have a chance of playing and quick repeats: right-click a note or a step, or draw the Chance lane.
- Grooves: a set of built-in ones, or take the feel of any part or recording and use it on another.
- Capture (Shift+R): puts what you just played into the song, even though you were not recording.
- Right-click a knob to set a hardware MIDI knob for it. A track can play an external synth through a MIDI output.
- Drums: the step grid has square steps, zooms and scrolls, and works for chopped samplers too. Pads have names. Nine new drum kits, five of them recorded.

## 0.4.0

- Effects in any order: drag an effect by its title to move it, add more with + Effect, and use the same effect twice on a track. Older songs sound the same.
- Bus tracks: play several tracks into one bus with its own effects and fader. Make one from + Track, a track's Output menu, or a folder's menu.
- Sends: up to four per track, before or after the fader. A new return with a reverb takes one click.
- Sidechain: a compressor can duck a track under another, such as the bass under the kick. The mixer shows how much each track is being turned down.
- Parametric EQ: six bands on a curve you drag, with the track's live sound behind it.
- New effects: a Reverb for any track, and a Utility with gain, stereo width, phase invert and mono bass.
- Stems include the effects of the buses their tracks play into.

## 0.3.0

- Audio clips follow the song tempo: tick Follow tempo in the Audio panel. Beats mode keeps drums and loops tight; Tones mode keeps held notes and vocals at their pitch.
- Pitch shift any audio clip in semitones and cents, keeping its length.
- Warp markers: double-click the strip under a clip's waveform to pin a moment to a beat, then drag it. Line up hits snaps every hit to its 16th. The panel shows the tempo and key it hears.
- A sample browser in the Samples tab: add folders, search, filter by BPM and key, star favourites, click to hear, and drag samples onto the timeline or into a sampler.
- Sampler pads get their own envelope, filter and choke group, and can play their own file, so one sampler holds a whole kit.
- Classic samplers take more samples on their own keys and velocities, for multisampling and velocity layers.
- Drag a pad onto the timeline, turn a chop into the notes that play it back, or move a pad and its notes to a track of its own.
- Resample a track or the mix onto a new audio track or into a sampler, and save samplers as kits to load in any song.

## 0.2.0

- Safer songs: a recovery copy every ten minutes, named versions you can go back to (Songs ▸ Versions), Save As (Ctrl+Shift+S), and Relink for samples whose files went missing.
- Audio clips fade in and out: drag the handles at the top of a clip, or use the knobs in the Audio panel. Clips that overlap on a track crossfade.
- Track folders: group tracks, fold them away, and mute or solo them together. Drag track headers to reorder them or move them into a folder.
- Stems: Export ▸ Stems writes each track or folder as its own WAV, all lined up, adding up to the mix.
- Up to 64 tracks in a song.
- More room: narrow mixer strips and a foldable master section, a maximize button on every panel, row height in the piano roll, foldable effects, and a top bar that fits small windows.
- Export opens on WAV, MIDI and stems; Cinderlift has its own tab. Game exports carry the game's 1.8× music boost.
- Fixes: a failed save no longer says Saved, MIDI export follows the export range, duplicated tracks keep their automation, and exports wait for samples to load. The top bar no longer jitters during playback, and dragging to an edge scrolls the view.

## 0.1.1

- After an update, Music Maker shows what changed in a short note like this one.
- The About and updates window (the version button at the top right) lists the changes in the version you are running.

## 0.1.0

- First release: the FM synth with the FM-1 and DX7 sounds, the song editor, drums, the sampler and samples, the mixer and effects, and export to Cinderlift, WAV and MIDI.
- The Setup version installs without an administrator password and updates itself from GitHub; the portable version runs from one file.
