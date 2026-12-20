// Sample playback: a shared pool of recorded sounds, and a 16-voice sampler
// that plays them. One sampler serves both kinds of sample track: a sampler
// track plays zones from notes (a sound pitched across the keyboard, or 16
// chopped slices on 16 notes), and an audio track plays clips from the timeline.
// Our own work.
#pragma once
#include <stdint.h>

namespace smp {

const int kRate = 44100;          // samples are stored at the engine's rate
const int kMaxSamples = 1024;

// Planar: frames of the left (or only) channel, then frames of the right.
struct Sample {
    float* data;
    int frames;
    int channels;
};

// Space for a sample's audio, to be filled by the caller. Replaces any sample
// with the same id. Returns 0 if out of memory.
float* allocate(int id, int frames, int channels);
void release(int id);
const Sample* get(int id);

enum ZoneFlags { ONE_SHOT = 1, LOOP = 2, REVERSE = 4 };

// A stretch of a sample and the notes that play it.
struct Zone {
    int sample;
    int start, end;               // frames; end is exclusive
    int keyLo, keyHi;
    int root;                     // the note that plays it at its own pitch
    float tune;                   // semitones added on top
    float gain;                   // linear
    int flags;
    int loopStart, loopEnd;
    // Set by setZoneExtra; setZone resets them to these defaults.
    int velLo = 0, velHi = 127;   // velocities that play it (layers)
    int choke = 0;                // a note in a choke group cuts the others in it; 0: none
    float attack = -1, decay = -1, sustain = -1, release = -1;   // own envelope; negative: the sampler's
    int filter = 0;               // 0 none, 1 low-pass, 2 high-pass
    float cutoff = 20000, resonance = 0;   // Hz; 0..1
};

class Sampler {
public:
    static const int kVoices = 16;
    static const int kZones = 128;

    Sampler();
    void clearZones() { zoneCount_ = 0; }
    void setZone(int index, const Zone& z);
    void setZoneCount(int n);
    void setZoneExtra(int index, int velLo, int velHi, int choke, float attack, float decay, float sustain, float release,
                      int filter, float cutoff, float resonance);
    // Seconds, seconds, level 0..1, seconds.
    void setEnvelope(float attack, float decay, float sustain, float release);
    // A new note cuts every other one, as on a Pocket Operator.
    void setChoke(bool on) { choke_ = on; }

    void noteOn(int note, int velocity);
    void noteOff(int note);
    void sustain(bool down);
    void pitchBend(int value);           // -8192..8191
    void setBendRange(int semitones) { bendRange_ = semitones; }

    // A clip on the timeline: plays sample from frame `from` at its own pitch
    // until clipStop with the same key, or the sample's end.
    void clipPlay(int key, int sample, int from, float gain);
    void clipStop(int key);
    // Fades for the playing clip with this key, as read positions in its
    // sample: in over [inFrom, inTo), out over [outFrom, outTo). An empty
    // range is no fade. Equal-power curves, so overlapping clips crossfade.
    void clipFade(int key, double inFrom, double inTo, double outFrom, double outTo);

    void allNotesOff();
    void panic();
    // Voices playing this sample stop at once: it is about to be replaced.
    void forget(int sample);

    // Adds n frames to left and right.
    void render(float* left, float* right, int n);
    int activeVoices() const;
    bool idle() const { return activeVoices() == 0; }

private:
    enum Stage { OFF, ATTACK, DECAY, SUSTAIN, RELEASE, KILL };
    struct Voice {
        Stage stage;
        bool clip, held, sustained;
        int note, key, sample;
        int start, end, loopStart, loopEnd, flags;
        double pos, ratio;            // read position; speed before bend
        double fadeInFrom, fadeInTo, fadeOutFrom, fadeOutTo;   // clips only
        float gain, env;
        int choke;
        bool ownEnv;                  // the zone's own envelope rather than the sampler's
        float attackStep, decayCoef, sustainLevel, releaseCoef;
        int filter;                   // a state-variable filter, both channels
        float fa1, fa2, fa3, fk, s1L, s2L, s1R, s2R;
        uint32_t age;
    };
    Voice* allocate();
    void kill(Voice& v);
    void letGo(Voice& v);

    Zone zones_[kZones];
    int zoneCount_;
    Voice voices_[kVoices];
    float attack_, decay_, sustain_, release_;
    bool choke_, pedal_;
    int bendRange_;
    float bend_;                      // semitones
    uint32_t clock_;
};

}  // namespace smp
