// The Claude interface's tools: names, what they do, and their arguments.
// mcp/server.mjs offers them over MCP; the app runs them (app/src/claude/bridge.ts).

const note = {
  type: 'object',
  properties: {
    pitch: { type: ['string', 'integer'], description: 'Note name like "C4", "F#3", "Bb2" (C4 = MIDI 60), or a MIDI number' },
    start: { type: 'number', description: 'Beats from the region start (a beat is a quarter note)' },
    length: { type: 'number', description: 'Beats' },
    velocity: { type: 'integer', description: '1-127, default 96' },
    chance: { type: 'number', description: '0..1: how often it plays each time round (default: always)' },
    ratchet: { type: 'integer', description: '2-8: plays as that many quick repeats' },
  },
  required: ['pitch', 'start', 'length'],
};

export const tools = [
  {
    name: 'song',
    description: 'Read the song open in Music Maker: tempo and time signature (and their changes), sections, key, markers, every track (sound, mixer, effects, regions with note counts and ranges), and the chord heard in each bar. Start here. Times are beats (quarter notes) from the song start; bar 1 starts at beat 0.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'notes',
    description: 'Read every note (and pedal, bend, mod wheel event) in one region, by region id from the song tool.',
    inputSchema: { type: 'object', properties: { region: { type: 'integer' } }, required: ['region'] },
  },
  {
    name: 'write_part',
    description: 'Write a part: a new region of notes on a track (or on a new track), as one undo step. The person sees it appear and can undo it with Ctrl+Z. Give where it starts (bar, or start in beats) and the notes, timed from the region start. Use loop_length to repeat a short pattern across a longer region. replace: true removes that track\'s regions overlapping the range first.',
    inputSchema: {
      type: 'object',
      properties: {
        track: { type: ['string', 'integer'], description: 'Track name or id (omit with new_track)' },
        new_track: {
          type: 'object', description: 'Make a track for this part',
          properties: { name: { type: 'string' }, sound: { type: 'string', description: 'A sound name from the sounds tool, or "808" for a drum track' }, kind: { enum: ['instrument', 'drums'] }, volumeDb: { type: 'number' }, pan: { type: 'number' } },
        },
        bar: { type: 'number', description: '1-based bar where the region starts' },
        beat: { type: 'number', description: 'Beats into that bar (default 0)' },
        start: { type: 'number', description: 'Or: the start in beats from the song start' },
        length: { type: 'number', description: 'Region length in beats (default: whole bars covering the notes)' },
        bars: { type: 'number', description: 'Or: region length in bars' },
        loop_length: { type: 'number', description: 'Repeat the notes every this many beats across the region' },
        name: { type: 'string', description: 'Region name' },
        notes: { type: 'array', items: note },
        quantize: { type: 'object', properties: { grid: { type: 'number' }, strength: { type: 'number' }, swing: { type: 'number' }, groove: { type: 'object', description: 'See controls, grooves' }, grooveAmount: { type: 'number' } } },
        replace: { type: 'boolean' },
        label: { type: 'string', description: 'What this step does, shown in Undo ("Claude: …")' },
      },
      required: ['notes'],
    },
  },
  {
    name: 'edit',
    description: 'Change anything, as one undo step: a list of song commands (see the controls tool for every command and setting). Commands use ids from the song tool; "$n" in a later command stands for the id that command n of this list created. addTrack and setTrackSound take soundName instead of sound. Note pitches may be names.',
    inputSchema: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'What this step does, shown in Undo ("Claude: …")' },
        commands: { type: 'array', items: { type: 'object', properties: { type: { type: 'string' } }, required: ['type'] } },
      },
      required: ['commands'],
    },
  },
  {
    name: 'sounds',
    description: 'List the sounds by category (Keys, Organ, Lead, Pad, Guitar, Bass, Brass, Woodwind, Strings, Voice, Bells & Mallets, Percussion, Effects): 160 FM sounds, recordings of real instruments (piano, harp, mallets, organs and more) and modular racks (acid bass, plucks, pads, chip sounds). Filter by query, category or kind.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, category: { type: 'string' }, kind: { enum: ['fm', 'recorded', 'rack'] } } },
  },
  {
    name: 'controls',
    description: 'Every setting you can change: track mixer and effect keys with ranges (for setTrackParams and setAutomation), effect presets, master settings (effects on the whole mix, reverb, limiter, gain), the modules of a rack and how to patch them, automation of any setting including the instruments\' and the master\'s, tempo and time-signature changes, sections, grooves, the 808 drum notes, drum settings and kick presets (for setDrum), and the list of edit commands.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'listen',
    description: 'Hear a WAV preview without moving the playhead or using the speakers. Defaults to four bars of the current mix from bar 1. Request up to 30 seconds per call. Use analyze for numerical measurements or if your client cannot accept audio.',
    inputSchema: { type: 'object', properties: {
      start_bar: { type: 'integer', minimum: 1 },
      end_bar: { type: 'integer', minimum: 1, description: 'Last bar, inclusive' },
      track: { type: ['string', 'integer'], description: 'Isolate a track by name or id, even if muted' },
      stereo: { type: 'boolean', description: '44.1 kHz stereo instead of compact 22.05 kHz mono' },
    } },
  },
  {
    name: 'analyze',
    description: 'Render the song offline and measure integrated and per-section loudness (LUFS), peak, clipping, limiter reduction, frequency balance by band, each track\'s level, the key, notes outside it, and notes that clash (minor 2nds, major 7ths, minor 9ths, long tritones). Optionally a bar range. audio: false skips the render.',
    inputSchema: { type: 'object', properties: { start_bar: { type: 'number' }, end_bar: { type: 'number', description: 'Last bar, inclusive' }, audio: { type: 'boolean' }, clashes: { type: 'integer', description: 'How many clashes to list (default 20)' } } },
  },
  {
    name: 'samples',
    description: 'Recorded sound: import audio files, look at samples, and chop them. '
      + 'action "list": the song\'s samples. '
      + '"browse": audio files in a folder on disk (folder: full path), to find a library\'s sounds. '
      + '"import": read audio files (path or paths: full paths; WAV, MP3, OGG, FLAC, M4A, AIFF) onto the timeline (to: "audio", at bar/beat or start, onto track if it is an audio track, else new audio tracks), into a sampler (to: "sampler", mode "chop" cut at its 16 strongest hits, or "classic" pitched from its detected note; track: an existing sampler track, else a new one), or just into the song (to: "pool"). '
      + '"analyze": a sample\'s (or a stretch\'s, start_s/end_s) peak and RMS level, pitch, tempo, spectral balance and every hit (onset) with its strength. '
      + '"picture": an image you can look at: kind "spectrogram" (default) or "waveform" of a sample or stretch; track: a chop sampler track to draw its slice lines. '
      + '"chop": set a chop sampler track\'s 16 pads: how "hits" (default, the strongest hits) or "even" (count slices), or at_s: a list of start times in seconds; start_s/end_s limit it to a stretch. '
      + '"kits": the premade drum kits. "kit": put one (kit: its id, or "808") on a drum or sampler track, or a new one if no track is given; the beat on it keeps its drums. '
      + 'Pads play from notes C4 (pad 1) to D#5 (pad 16): write them with write_part on the sampler track. Fine changes (pitch, gain, reverse per pad; classic root, loop, envelope) go through edit setSampler (see controls).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { enum: ['list', 'browse', 'import', 'analyze', 'picture', 'chop', 'kits', 'kit'] },
        kit: { type: 'string', description: 'A kit id from action "kits", or "808"' },
        sample: { type: ['string', 'integer'], description: 'Sample id or name' },
        path: { type: 'string' }, paths: { type: 'array', items: { type: 'string' } }, folder: { type: 'string' },
        to: { enum: ['audio', 'sampler', 'pool'] }, mode: { enum: ['chop', 'classic'] },
        track: { type: ['string', 'integer'] }, bar: { type: 'number' }, beat: { type: 'number' }, start: { type: 'number' },
        start_s: { type: 'number' }, end_s: { type: 'number' },
        kind: { enum: ['spectrogram', 'waveform'] }, width: { type: 'integer' }, height: { type: 'integer' },
        how: { enum: ['hits', 'even'] }, count: { type: 'integer' }, at_s: { type: 'array', items: { type: 'number' } },
        name: { type: 'string' }, label: { type: 'string' }, max_hits: { type: 'integer' }, limit: { type: 'integer' },
      },
      required: ['action'],
    },
  },
  {
    name: 'transport',
    description: 'Play or stop the song for the person, move the playhead, or set the loop range (start_bar to end_bar, both included), or loop: false to switch it off.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { enum: ['play', 'stop'] }, bar: { type: 'number' }, beat: { type: 'number' },
        loop: { oneOf: [{ type: 'boolean', const: false }, { type: 'object', properties: { start_bar: { type: 'number' }, end_bar: { type: 'number' } } }] },
      },
    },
  },
  {
    name: 'undo',
    description: 'Undo the last step (yours or the person\'s), or redo with redo: true.',
    inputSchema: { type: 'object', properties: { redo: { type: 'boolean' } } },
  },
  {
    name: 'songs',
    description: 'List songs, open one by title, or start a new empty song (with a title, tempo and time signature like "4/4"). Opening or creating switches the window to it; the current song is saved first.',
    inputSchema: { type: 'object', properties: { action: { enum: ['list', 'open', 'new'] }, title: { type: 'string' }, id: { type: 'string' }, tempo: { type: 'number' }, timeSignature: { type: 'string' } } },
  },
  {
    name: 'export_game',
    description: 'Render the song (the loop range if on, the whole song, or start_bar..end_bar) as a seamless loop and write it into Cinderlift: res/music/<track>.wav (stereo 22,050 Hz 16-bit) and web/music/<track>.m4a. track is the game\'s title, game or boss music, or a new name (lower-case letters, digits, underscores: an area theme, say), which the game does not play until its code is wired to it. The files carry the game\'s 1.8x (+5.1 dB) boost, added ahead of the master limiter, so the game plays them at its own music level with no extra gain; mix the song itself as usual (about -17 LUFS). The app asks the person before replacing a track and keeps the old files.',
    inputSchema: { type: 'object', properties: { track: { type: 'string', description: 'title, game, boss, or a new lower-case name like underground' }, start_bar: { type: 'number' }, end_bar: { type: 'number', description: 'Last bar, inclusive' } }, required: ['track'] },
  },
];
