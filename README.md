# Music Maker

**A better way to make AI music: the Claude or ChatGPT you already use, working inside a real music studio.**

Most AI music tools hand you a finished recording. If the chorus is wrong, you
roll again. Music Maker gives an ordinary AI chat the instruments, the mixer and
the piano roll instead. You say what you want in plain words, and it writes the
song in front of you: real notes, on real tracks, that you can change.

[**Download for Windows**](https://github.com/kylerharris730-source/music-maker/releases/latest) · [Connect your AI](#connect-your-ai) · [The full studio](#a-full-studio-with-or-without-the-ai) · [Guide](docs/guide.md)

## Hear it

Each of these started as a plain request in a chat. Click one to play it.

[![Play Frostfield](docs/images/frostfield.svg)](https://cdn.jsdelivr.net/gh/kylerharris730-source/music-maker@main/docs/audio/frostfield.mp3)

**Made with Claude**, asked for "icy vibes", with "lydian stuff going on and not
a simple 4 chord loop". It wrote the chords, the harp arpeggios, the flute melody
and the key changes.

[![Play Frostfield - Figure Eight](docs/images/frostfield-figure-eight.svg)](https://cdn.jsdelivr.net/gh/kylerharris730-source/music-maker@main/docs/audio/frostfield-figure-eight.mp3)

**Made with ChatGPT**, asked to "try a chop of frostfield". It cut the song above
into samples and rebuilt them as a new, faster one.

[![Play Ember chop](docs/images/ember-chop.svg)](https://cdn.jsdelivr.net/gh/kylerharris730-source/music-maker@main/docs/audio/ember-chop.mp3)

**Made with Claude**, asked to "make a beat chopping up some of these samples",
from a folder of free, public-domain instrument recordings.

![Frostfield open in Music Maker: seven tracks on the timeline, and the string chords named above the piano roll](docs/images/frostfield.png)

*Frostfield in the app. Every note the AI wrote is there to move, mute or rewrite.*

## Why it works better

- **You can fix one thing.** "The lead is harsh, soften it" changes the lead and
  leaves the rest of the song alone.
- **It works from the song, not a guess.** The AI reads every note, the key and
  the chord in each bar. It measures loudness, balance and clashing notes, and it
  can listen to a passage if your AI app accepts audio.
- **Nothing is lost.** Each change is one undo step. You watch it happen, and
  Ctrl+Z takes it back.
- **You keep the whole project.** Export the song as WAV, separate stems or MIDI,
  or finish it by hand.
- **No extra music subscription.** Music Maker is free to download and has no
  credits to buy. It uses the Claude or ChatGPT account you already have, within
  that plan's limits.

## Someone to ask, too

You don't have to hand over the writing. Keep the song yours and use the AI like
a producer sitting next to you. It can see what you have written, so its advice
is about your song:

- **Chord progressions:** "What chords am I using, and where could they go after
  bar 8?" · "Give me three ways to make this loop less predictable."
- **Theory, on your own notes:** "Why does bar 12 sound sour?" · "What makes this
  sound Lydian?"
- **Arrangement:** "The build falls flat. What is it missing?" · "What should
  drop out in the second verse?"
- **Sound and mix:** "Why is the low end muddy?" · "Which sound would suit this
  melody?"

Take the advice and play it yourself, or say "show me" and it writes the idea in
for you to keep or undo.

## Connect your AI

You set this up once, and it takes a couple of minutes. There is nothing else to
install and no settings file to edit.

1. **Install Music Maker** from the
   [latest release](https://github.com/kylerharris730-source/music-maker/releases/latest)
   and open it. Choose **Setup**: it keeps itself up to date and works with every
   AI app below. (It isn't signed, so Windows may say *Windows protected your PC*:
   click **More info**, then **Run anyway**.)
2. **Click Connect AI**, at the right of the panel tabs. It shows the steps for
   your AI app, with a **Copy** button beside everything you need to paste.
3. **Keep Music Maker open** while you chat.

You need your AI's desktop app: a chat in a browser tab can't reach programs on
your computer.

<details open>
<summary><b>Claude desktop app</b></summary>

1. Open **Settings → Desktop app** and click **Manage** next to Extensions. (In
   older versions: **Settings → Extensions**.)
2. Click **Advanced settings**, then **Install Extension…**
3. Paste the file's path from Music Maker into the *File name* box and click
   **Open**.
4. Click **Install**, then start a new chat.
</details>

<details open>
<summary><b>ChatGPT desktop app</b></summary>

1. Open **Settings → MCP servers → Add server** and choose **STDIO**.
2. Copy the values across from Music Maker, including the environment variable.
3. Save, then choose **Restart**.

If you also use Codex in a terminal, its one-line command (below) does the same
job: the two share their setup.
</details>

<details>
<summary><b>Claude Code or Codex in a terminal</b></summary>

Copy the command from the **Claude Code or Codex** tab in Music Maker and run it
once.
</details>

The portable version of Music Maker works with the Claude desktop app only. If an
AI app loses Music Maker after an update, restart that app.

**Then try:**

> Look at the song open in Music Maker. Write me a mellow 8-bar loop at 85 BPM
> with electric piano, bass and soft drums, and avoid the usual four chords.

Then say what you like and what you don't, the way you would to a bandmate, and
it reworks the song.

## A full studio, with or without the AI

Music Maker is a complete music program (a DAW). Everything the AI does, you can
do by hand, and none of it needs an AI or an account.

![Figure Eight open in Music Maker: colour-coded tracks above a sample cut across 16 pads](docs/images/figure-eight.png)

| Part | What it has |
| --- | --- |
| **Instruments** | 160 FM synth sounds (the M-VAVE FM-1's 128 and Yamaha's DX7 set) with a full sound editor, an 808 drum machine, and nine more drum kits, five of them recorded |
| **Sampler** | Chop any recording across 16 pads, or pitch one across the keyboard. Each pad has its own pitch, envelope, filter and choke group. Waveform and spectrogram views |
| **Recording** | Several tracks at once, notes and audio together. Loop to stack up takes and swipe together the best parts, or punch in over one spot. A crash doesn't lose the recording |
| **Audio clips** | Drop in WAV, MP3, FLAC, OGG, M4A or AIFF. Clips can follow the song's tempo, change pitch, and be warped onto the beat |
| **Writing** | Piano roll with chord names, scale lock, ghost notes, ready-made chord progressions, an arpeggiator, strum, humanize and grooves, and a step grid for drums |
| **Arranging** | Song sections you can drag around, linked copies, tempo and time-signature changes, markers and folders |
| **Mixing** | Effects in any order, a six-band EQ, buses, sends, sidechain compression, and a master with limiter and loudness meter |
| **Automation** | Draw a curve for almost any knob, or record yourself turning it |
| **Playing** | MIDI keyboards and knobs, your computer's keys, MIDI out to other synths, and Capture for the take you forgot to record |
| **Sample browser** | Search your own folders by name, tempo and key, and drag sounds into the song |
| **Export** | WAV, seamless loops, stems and MIDI, and MIDI import |

Songs save themselves as you work, in `Documents\Music Maker`, as folders of plain
files with the last 20 versions kept.

The [guide](docs/guide.md) covers all of it, with every
[keyboard shortcut](docs/guide.md#keys).

## More

- [What's new](CHANGELOG.md) and [what's planned](PLAN.md)
- [Development](docs/development.md): run it from the source, the tests, and how
  the code is laid out
- Music Maker began as the way to score a game, Cinderlift, so it can also write
  a seamless loop straight into the game's folder.
- Recorded drum kits are CC0:
  [credits](app/public/kits/CREDITS.md). Where the synth came from:
  [engine notices](engine/licenses/NOTICE.md) and [sound banks](banks/README.md).
