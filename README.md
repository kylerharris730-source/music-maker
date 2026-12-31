# Music Maker

**A better way to make AI music: the Claude or ChatGPT you already use, working inside a real music studio.**

Most AI music tools hand you a finished recording. If the chorus is wrong, you
roll again. Music Maker gives an ordinary AI chat the instruments, the mixer and
the piano roll instead. You say what you want in plain words, and it writes the
song in front of you: real notes, on real tracks, that you can change.

[**Download for Windows or Mac**](https://github.com/kylerharris730-source/music-maker/releases/latest) · [Connect your AI](#connect-your-ai) · [The full studio](#a-full-studio-with-or-without-the-ai) · [Guide](docs/guide.md)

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

It takes about a minute, once. There is nothing else to install, no settings file
to edit and nothing to paste.

1. **Install Music Maker** from the
   [latest release](https://github.com/kylerharris730-source/music-maker/releases/latest)
   and open it. On Windows, choose **Setup**. (It isn't signed, so Windows may say
   *Windows protected your PC*: click **More info**, then **Run anyway**.) On a
   Mac, see [below](#on-a-mac).
2. **Click Connect AI**, at the right of the panel tabs, then **Connect** beside
   Claude, ChatGPT, or both. They work side by side on the same song.
3. **Quit that AI app and open it again**, start a new chat, and keep Music Maker
   open while you talk.

You need the AI's desktop app: a chat in a browser tab can't reach programs on
your computer. **Disconnect** in the same window takes Music Maker out again.

<details>
<summary><b>What Connect changes, and other ways to set it up</b></summary>

Connect adds one entry, `music-maker`, to the AI app's own settings file and leaves
the rest as it was. The version from before is kept beside it, with
`.before-music-maker` on the end of its name.

- **Claude:** `claude_desktop_config.json`
- **ChatGPT:** `config.toml` in the `.codex` folder of your user folder. Codex
  shares it, so it is connected too.
- **Claude Code:** open **Set it up by hand, or in a terminal** in the Connect AI
  window, copy its command and run it once. The steps for doing the others by hand
  are there as well.
- **The portable version** has no lasting place on your disk to connect to. It
  works with the Claude app only, through the extension in that same section.
</details>

**Then try:**

> Look at the song open in Music Maker. Write me a mellow 8-bar loop at 85 BPM
> with electric piano, bass and soft drums, and avoid the usual four chords.

Then say what you like and what you don't, the way you would to a bandmate, and
it reworks the song.

## On a Mac

The Mac version is new. It is the same app, built from the same code.

1. Download the `.dmg` for your Mac: **arm64** for Apple silicon (M1 and later),
   **x64** for Intel. **Apple menu → About This Mac** says which you have.
2. Open it and drag **Music Maker** into **Applications**.
3. Open it from there. It isn't signed with an Apple certificate, so macOS stops
   it the first time. Go to **System Settings → Privacy & Security**, scroll down
   and click **Open Anyway**.

It tells you when a new version is out, but can't install it by itself: download
it and drag it into Applications over the old one. Your songs stay where they
are. macOS may ask for the microphone and Documents again after that.

Shortcuts use **Cmd** where this page and the guide say Ctrl, and **Option** for Alt.

## A full studio, with or without the AI

Music Maker is a complete music program (a DAW). Everything the AI does, you can
do by hand, and none of it needs an AI or an account.

![Figure Eight open in Music Maker: colour-coded tracks above a sample cut across 16 pads](docs/images/figure-eight.png)

| Part | What it has |
| --- | --- |
| **Instruments** | 160 FM synth sounds (the M-VAVE FM-1's 128 and Yamaha's DX7 set) with a full sound editor, 19 recorded instruments from grand piano to church organ, an 808 drum machine, and nine more drum kits, five of them recorded |
| **Racks** | Build your own synths and effects from 19 modules and patch cables, or start from 22 ready-made ones: acid bass, plucked strings, chip sounds, wavetable pads |
| **Sampler** | Chop any recording across 16 pads, or pitch one across the keyboard. Each pad has its own pitch, envelope, filter and choke group. Waveform and spectrogram views |
| **Recording** | Several tracks at once, notes and audio together. Loop to stack up takes and swipe together the best parts, or punch in over one spot. A crash doesn't lose the recording |
| **Audio clips** | Drop in WAV, MP3, FLAC, OGG, M4A or AIFF. Clips can follow the song's tempo, change pitch, and be warped onto the beat |
| **Writing** | Piano roll with chord names, scale lock, ghost notes, ready-made chord progressions, an arpeggiator, strum, humanize and grooves, and a step grid for drums |
| **Arranging** | Song sections you can drag around, linked copies, tempo and time-signature changes, markers and folders |
| **Mixing** | 24 effects in any order on tracks and on the whole mix, from EQ and compression to tape, pitch correction and granular; buses, sends, sidechains, loudness and stereo meters, and a reference track to compare with |
| **Automation** | Draw a curve for almost any knob, or record yourself turning it |
| **Playing** | MIDI keyboards and knobs, your computer's keys, MIDI out to other synths, and Capture for the take you forgot to record |
| **Sample browser** | Search your own folders by name, tempo and key, and drag sounds into the song |
| **Export** | WAV, seamless loops, stems, layers for a game to fade between, and MIDI in and out |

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
- Recorded drum kits and instruments are CC0:
  [kits](app/public/kits/CREDITS.md), [instruments](app/public/instruments/CREDITS.md). Where the synth came from:
  [engine notices](engine/licenses/NOTICE.md) and [sound banks](banks/README.md).
