// Six-operator FM rendering: 32 DX7 algorithms, 64 samples at a time.
//
// Adapted from music-synthesizer-for-android (MSFA), Copyright 2012-2013
// Google Inc., its Dexed revision, Copyright 2016-2025 Pascal Gauthier, and
// the FM1 Open C port by M-VAVE, 2026. All three under Apache-2.0; see
// engine/licenses. Changed here: one C++11 file per concern, both renderers
// behind one interface, operator maths generated from formulas.
#pragma once
#include <stdint.h>

namespace fm {

// Envelopes, LFO and the published references all assume this rate.
const int kSampleRate = 44100;
const int kBlock = 64;
const int kOps = 6;

enum Model {
    // The 14-bit log-sine arithmetic of the FM-1's published synth.
    MODEL_FM1 = 0,
    // MSFA's 24-bit linear arithmetic, plus the features MSFA lacks.
    MODEL_CLEAN = 1
};

struct OpState {
    int32_t freq;       // phase step per sample, 2^24 = one cycle
    int32_t phase;
    int32_t level;      // envelope output for this block, 2^24 = one doubling
    int32_t gain;       // renderer-specific gain reached at the last block's end
};

void initTables();

// Overwrites out[kBlock]. ops[0] is OP6 and ops[5] is OP1, as in DX7 data.
void renderOps(Model model, int32_t* out, OpState ops[kOps], int algorithm,
               int32_t feedback[2], int feedbackShift);
int32_t silentGain(Model model);
bool isCarrier(int algorithm, int op);

// Shared control-rate maths.
int32_t phaseStep(int32_t logFreq);              // log2(Hz) in Q24 to phase step
int32_t sineQ24(uint32_t phase);                 // MSFA's table
int32_t sineQ24Fm1(uint32_t phase);              // the FM-1's table
int32_t log2Fm1(int32_t fractionQ24);            // log2(1 + x)
uint32_t exp2Fixed(int32_t xQ24, int fraction);  // 2^x with `fraction` bits

}  // namespace fm
