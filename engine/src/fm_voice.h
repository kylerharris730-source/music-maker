// One DX7 note: patch data, envelopes, LFO and pitch, driving fm_core.
// Origin and licence as fm_core.h (Apache-2.0).
#pragma once
#include "fm_core.h"

namespace fm {

const int kPackedBytes = 128;   // one voice inside a 32-voice bank dump
const int kPatchBytes = 156;    // unpacked, plus the operator on/off mask

// Out-of-range bytes are clamped, so a damaged file cannot index past a table.
void unpackPatch(const uint8_t packed[kPackedBytes], uint8_t patch[kPatchBytes]);

class Lfo {
public:
    Lfo();
    void setPatch(const uint8_t patch[kPatchBytes], Model model);
    void keyDown();
    // Once per block, in this order.
    int32_t nextValue();    // 0..1 in Q24
    int32_t nextDelay();    // 0..1 in Q24, the fade-in after a key press
private:
    uint32_t phase_, step_, delay_, delayStep_, delayStep2_;
    uint8_t wave_, random_;
    bool sync_;
    Model model_;
};

struct Controls {
    int bend;           // -8192..8191
    int bendRange;      // semitones
    int vibrato;        // mod wheel, 0..127
    Controls() : bend(0), bendRange(2), vibrato(0) {}
};

class Voice {
public:
    Voice();
    void start(const uint8_t patch[kPatchBytes], int note, int velocity, Model model);
    void release();
    // Overwrites out[kBlock] with Q24 samples.
    void render(int32_t* out, int32_t lfo, int32_t lfoDelay, const Controls& controls);

    // Slide in from another pitch; step is Q24 octaves per block.
    void glideFrom(int32_t logFreqOffset, int32_t step);
    int32_t glideOffset() const { return glide_; }
    // Change pitch without restarting the envelopes, for mono legato.
    void repitch(const uint8_t patch[kPatchBytes], int note);

    bool released() const { return !down_; }
    // Every output operator has finished its release. Some patches release to a
    // level above zero and would drone forever; `droning` tells them apart.
    bool finished() const;
    bool droning() const;
    // Released, and every output operator is falling, so it can only get quieter.
    bool fadingAway() const;

private:
    struct Env {
        uint8_t rates[4], levels[4];
        int outLevel, rateScaling, level, target, stage, inc;
        bool rising, down;
        void start(const uint8_t* ratesAndLevels, int outLevel, int rateScaling);
        int32_t next();
        void release();
        void advance(int stage);
    };
    struct PitchEnv {
        uint8_t rates[4], levels[4];
        int level, target, stage, inc;
        bool rising, down;
        void start(const uint8_t* ratesAndLevels);
        int32_t next();
        void release();
        void advance(int stage);
    };
    void setPitches(const uint8_t patch[kPatchBytes], int note);

    Model model_;
    Env env_[kOps];
    PitchEnv pitchEnv_;
    OpState ops_[kOps];
    int32_t basePitch_[kOps];
    uint8_t ampSens_[kOps];
    bool fixed_[kOps];
    int32_t feedback_[2];
    int feedbackShift_, algorithm_, opMask_;
    int pitchDepth_, pitchSens_, ampDepth_;
    int32_t glide_, glideStep_;
    bool down_;
};

}  // namespace fm
