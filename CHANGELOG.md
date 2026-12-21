# Changes

Each version's notes are shown in the app after it updates, and on its
release page. Newest first; a version's heading is `## x.y.z`.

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
