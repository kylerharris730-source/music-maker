// The modular rack: small sound modules joined by cables, played by notes (an
// instrument) or run on a track's sound (an effect). Every note gets its own
// copy of the whole patch, so one cable carries as many notes as are held.
// Our own work. To add a module, see docs/development.md.
//
// What travels on a cable is a number per sample. Sound runs about -1..1, an
// envelope or a gate 0..1, an LFO -1..1, and pitch counts octaves from C4 (so
// 1/12 is a semitone). Any output may go to any input. A cable is mono, or
// stereo when what feeds it is.
#pragma once
#include <stdint.h>

namespace rack {

const int kModules = 24, kParams = 12, kIns = 4, kOuts = 5, kCables = 64, kVoices = 16;
const int kChunk = 16;            // samples each module makes at a time; 1 when the patch loops back on itself
const int kMaxBlock = 128;

enum Type { NONE, KEYS, INPUT, KNOBS, OSC, WAVE, CHIP, PLUCK, OP, NOISE, FILTER, ENV, LFO, SEQ, AMP, MIX, SHAPER, DELAY, MATH, OUT, TYPES };

// step: a whole number or a choice, which jumps rather than glides.
struct Param { const char* key; float def, min, max; bool step; };
struct Info { const char* name; int ins, outs, params; Param p[kParams]; };
const Info& info(int type);

// A patch as numbers: modules, cables, then per module its type and kParams
// settings, then per cable from, output, to, input.
const int kPatchFloats = 2 + kModules * (1 + kParams) + kCables * 4;

class Rack {
public:
    Rack();
    ~Rack();
    // Changing only settings keeps every note sounding; new modules or cables
    // start their sound over, with the held notes still held.
    void load(const float* patch);
    void setParam(int module, int param, float value);

    void noteOn(int note, int velocity);
    void noteOff(int note);
    void sustain(bool down);
    void pitchBend(int value) { bend_ = value / 8192.0f; }        // -8192..8191
    void setBendRange(int semitones) { bendRange_ = semitones; }
    void modWheel(int value) { mod_ = value / 127.0f; }
    void setMono(bool mono) { mono_ = mono; }
    void setGlide(int amount) { glide_ = amount; }                // 0..99, on top of the Keys module's
    void setTempo(float bpm) { tempo_ = bpm; }
    void allNotesOff();
    void panic();
    int activeVoices() const;
    bool idle() const { return activeVoices() == 0; }

    // Adds n (at most kMaxBlock) samples to left and right.
    void render(float* left, float* right, int n);
    // As an effect: runs on the sound in place. knobs: four values, 0..1.
    void process(float* left, float* right, int n, const float* knobs, float mix);
    // How long it goes on sounding after its input stops, in samples.
    int tail() const { return tailFrames_; }

    // A module whose first output is copied out for the picture on screen, or -1.
    void tap(int module, float* ring, int size, int* at) { tapModule_ = module; tapRing_ = ring; tapSize_ = size; tapAt_ = at; }

private:
    struct Voice {
        bool on, gate, held, sustained, retrigger;
        int note;
        float velocity, pitch, target, random;
        uint32_t age;
        int released, quiet;          // samples since the key came up; samples of silence
        float fade;                   // 1, falling to 0 once it has had its time
        uint32_t rng;
    };
    struct State {                    // what a module remembers for one note
        float a[12];
        float ph[8];
        int i[4];
    };
    struct Signal { const float* l; const float* r; };
    struct Port { float l[kChunk], r[kChunk]; bool stereo; };

    bool same(const float* patch) const;
    void build(const float* patch);
    void free();
    void timing();
    void prepare();
    void start(Voice& v, int note, float velocity, bool fresh);
    void clearVoice(int v);
    void renderVoice(int v, float* left, float* right, int n, const float* inL, const float* inR, const float* knobs);
    void run(int m, int vi, int n, int at, const float* inL, const float* inR, const float* knobs);
    Signal in(int m, int port, int n);
    void runOsc(int m, State& s, Voice& v, int n);
    void runWave(int m, State& s, Voice& v, int n);
    void runChip(int m, State& s, Voice& v, int n);
    void runPluck(int m, State& s, Voice& v, float* mem, int n);
    void runFilter(int m, State& s, Voice& v, int n);
    void runDelay(int m, State& s, float* mem, int n);
    bool mono() const;

    int moduleCount_, cableCount_;
    int type_[kModules], order_[kModules];
    int cable_[kCables][4];
    int firstCable_[kModules][kIns], nextCable_[kCables];
    float target_[kModules][kParams], p_[kModules][kParams];
    float made_[kModules][22];
    bool looped_;                     // some cable feeds back
    int memAt_[kModules], memSize_;   // the long buffers, per note
    State* states_;                   // [voice][module]
    float* mem_;                      // [voice][memSize_]
    float* kept_;                     // [voice][module][output][2]: the last sample, for cables that feed back
    int voicesMade_;
    Port out_[kModules][kOuts];
    Port sum_[kIns];
    double lfo_[kModules];            // free-running LFOs, shared by every note
    float mixL_[kChunk], mixR_[kChunk];

    Voice voices_[kVoices];
    int heldKeys_[kVoices], heldCount_;
    float lastPitch_;
    bool pedal_, mono_, any_;
    int glide_, bendRange_;
    float bend_, mod_, tempo_;
    uint32_t clock_;
    int releaseFrames_, tailFrames_;
    bool gated_;                      // nothing in the patch ends a note, so letting go does
    int tapModule_, tapSize_;
    float* tapRing_;
    int* tapAt_;
    int newest_;
};

}  // namespace rack
