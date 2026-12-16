// See fm_core.h for origin and licence (Apache-2.0).
#include "fm_voice.h"
#include <math.h>
#include <string.h>

namespace fm {

static inline int clampInt(int v, int lo, int hi) { return v < lo ? lo : v > hi ? hi : v; }

// Bytes are kept as stored, even past the DX7's 0..99, because the FM-1 plays
// them that way (BASS 4 has an LFO pitch depth of 127). Only values that would
// index past a table, or shift by a negative amount, are limited.
void unpackPatch(const uint8_t p[kPackedBytes], uint8_t out[kPatchBytes]) {
    for (int op = 0; op < kOps; op++) {
        const uint8_t* in = p + op * 17;
        uint8_t* o = out + op * 21;
        for (int i = 0; i < 11; i++) o[i] = in[i] & 127;
        o[11] = in[11] & 3;
        o[12] = (in[11] >> 2) & 3;
        o[13] = in[12] & 7;
        o[14] = in[13] & 3;
        o[15] = (in[13] >> 2) & 7;
        o[16] = in[14] & 127;
        o[17] = in[15] & 1;
        o[18] = (in[15] >> 1) & 31;
        o[19] = in[16] & 127;
        o[20] = (in[12] >> 3) & 15;
    }
    for (int i = 0; i < 8; i++) out[126 + i] = (uint8_t)clampInt(p[102 + i] & 127, 0, 99);
    out[134] = p[110] & 31;
    out[135] = p[111] & 7;
    out[136] = (p[111] >> 3) & 1;
    out[137] = p[112] & 127;
    out[138] = (uint8_t)clampInt(p[113] & 127, 0, 99);
    out[139] = p[114] & 127;
    out[140] = p[115] & 127;
    out[141] = p[116] & 1;
    out[142] = (p[116] >> 1) & 7;
    out[143] = (p[116] >> 4) & 7;
    out[144] = (uint8_t)clampInt(p[117] & 127, 0, 48);
    for (int i = 0; i < 10; i++) out[145 + i] = p[118 + i] & 127;
    out[155] = 63;
}

// --- LFO -------------------------------------------------------------------

Lfo::Lfo() : phase_(0), step_(0), delay_(0), delayStep_(~0u), delayStep2_(~0u),
             wave_(0), random_(0), sync_(false), model_(MODEL_FM1) {}

void Lfo::setPatch(const uint8_t patch[kPatchBytes], Model model) {
    model_ = model;
    const uint8_t* q = patch + 137;
    // 2^32 / 15.5 s / 11 per sample, times the block. MSFA rounds, the FM-1 truncates.
    const uint32_t unit = model == MODEL_FM1 ? (uint32_t)(kBlock * 25190424 / kSampleRate)
                                             : (uint32_t)(kBlock * 25190424.0 / kSampleRate + 0.5);
    int rate = q[0] == 0 ? 1 : (165 * q[0]) >> 6;
    rate *= rate < 160 ? 11 : 11 + ((rate - 160) >> 4);
    step_ = unit * rate;
    int a = 99 - q[1];
    if (a == 99) {
        delayStep_ = delayStep2_ = ~0u;
    } else {
        a = (16 + (a & 15)) << (1 + (a >> 4));
        delayStep_ = unit * a;
        a &= 0xff80;
        if (a < 0x80) a = 0x80;
        delayStep2_ = unit * a;
    }
    sync_ = patch[141] != 0;
    wave_ = patch[142];
}

void Lfo::keyDown() {
    if (sync_) phase_ = (1u << 31) - 1;
    delay_ = 0;
}

int32_t Lfo::nextValue() {
    phase_ += step_;
    switch (wave_) {
    case 0: return (int32_t)(((phase_ >> 7) ^ (0u - (phase_ >> 31))) & 0xffffff);
    case 1: return (int32_t)((~phase_ ^ (1u << 31)) >> 8);
    case 2: return (int32_t)((phase_ ^ (1u << 31)) >> 8);
    case 3: return (int32_t)((~phase_ >> 7) & (1u << 24));
    case 4: return (1 << 23) + ((model_ == MODEL_FM1 ? sineQ24Fm1(phase_ >> 8)
                                                     : sineQ24(phase_ >> 8)) >> 1);
    case 5:
        if (phase_ < step_) random_ = (uint8_t)(random_ * 179 + 17);
        return ((random_ ^ 0x80) + 1) << 16;
    }
    return 1 << 23;
}

int32_t Lfo::nextDelay() {
    const uint32_t d = delay_ + (delay_ < (1u << 31) ? delayStep_ : delayStep2_);
    if (d < delayStep_) return 1 << 24;
    delay_ = d;
    return d < (1u << 31) ? 0 : (int32_t)((d >> 7) & 0xffffff);
}

// --- Envelopes ---------------------------------------------------------------

static int scaleOutLevel(int level) {
    static const uint8_t low[20] = { 0, 5, 9, 13, 17, 20, 23, 25, 27, 29,
                                     31, 33, 35, 37, 39, 41, 42, 43, 45, 46 };
    return level >= 20 ? 28 + level : low[level];
}

void Voice::Env::start(const uint8_t* q, int out, int scaling) {
    memcpy(rates, q, 4);
    memcpy(levels, q + 4, 4);
    outLevel = out;
    rateScaling = scaling;
    level = 0;
    down = true;
    advance(0);
}

void Voice::Env::advance(int next) {
    stage = next;
    if (stage >= 4) return;
    int l = ((scaleOutLevel(levels[stage]) >> 1) << 6) + outLevel - 4256;
    target = (l < 16 ? 16 : l) << 16;
    rising = target > level;
    int rate = ((rates[stage] * 41) >> 6) + rateScaling;
    if (rate > 63) rate = 63;
    inc = (4 + (rate & 3)) << (8 + (rate >> 2));
}

int32_t Voice::Env::next() {
    if (stage < 3 || (stage < 4 && !down)) {
        if (rising) {
            if (level < (1716 << 16)) level = 1716 << 16;
            level += (((17 << 24) - level) >> 24) * inc;
            if (level >= target) { level = target; advance(stage + 1); }
        } else {
            level -= inc;
            if (level <= target) { level = target; advance(stage + 1); }
        }
    }
    return level;
}

void Voice::Env::release() {
    if (down) { down = false; advance(3); }
}

static const uint8_t kPitchRates[100] = {
    1, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12,
    12, 13, 13, 14, 14, 15, 16, 16, 17, 18, 18, 19, 20, 21, 22, 23, 24,
    25, 26, 27, 28, 30, 31, 33, 34, 36, 37, 38, 39, 41, 42, 44, 46, 47,
    49, 51, 53, 54, 56, 58, 60, 62, 64, 66, 68, 70, 72, 74, 76, 79, 82,
    85, 88, 91, 94, 98, 102, 106, 110, 115, 120, 125, 130, 135, 141, 147,
    153, 159, 165, 171, 178, 185, 193, 202, 211, 232, 243, 254, 255
};
static const int8_t kPitchLevels[100] = {
    -128, -116, -104, -95, -85, -76, -68, -61, -56, -52, -49, -46, -43,
    -41, -39, -37, -35, -33, -32, -31, -30, -29, -28, -27, -26, -25, -24,
    -23, -22, -21, -20, -19, -18, -17, -16, -15, -14, -13, -12, -11, -10,
    -9, -8, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27,
    28, 29, 30, 31, 32, 33, 34, 35, 38, 40, 43, 46, 49, 53, 58, 65, 73,
    82, 92, 103, 115, 127
};

void Voice::PitchEnv::start(const uint8_t* q) {
    memcpy(rates, q, 4);
    memcpy(levels, q + 4, 4);
    level = kPitchLevels[levels[3]] * (1 << 19);
    down = true;
    advance(0);
}

void Voice::PitchEnv::advance(int next) {
    stage = next;
    if (stage >= 4) return;
    target = kPitchLevels[levels[stage]] * (1 << 19);
    rising = target > level;
    inc = kPitchRates[rates[stage]] * (int)(kBlock * 16777216.0 / (21.3 * kSampleRate) + 0.5);
}

int32_t Voice::PitchEnv::next() {
    if (stage < 3 || (stage < 4 && !down)) {
        level += rising ? inc : -inc;
        if (rising ? level >= target : level <= target) { level = target; advance(stage + 1); }
    }
    return level;
}

void Voice::PitchEnv::release() {
    if (down) { down = false; advance(3); }
}

// --- Keyboard and velocity scaling -------------------------------------------

static int scaleVelocity(int velocity, int sensitivity) {
    static const uint8_t curve[64] = {
        0, 70, 86, 97, 106, 114, 121, 126, 132, 138, 142, 148, 152, 156, 160, 163,
        166, 170, 173, 174, 178, 181, 184, 186, 189, 190, 194, 196, 198, 200, 202,
        205, 206, 209, 211, 214, 216, 218, 220, 222, 224, 225, 227, 229, 230, 232,
        233, 235, 237, 238, 240, 241, 242, 243, 244, 246, 246, 248, 249, 250, 251,
        252, 253, 254
    };
    return ((sensitivity * (curve[clampInt(velocity, 0, 127) >> 1] - 239) + 7) >> 3) * 16;
}

static int scaleRate(int note, int sensitivity, Model model) {
    const int x = clampInt(note / 3 - 7, 0, 31);
    int delta = (sensitivity * x) >> 3;
    if (model == MODEL_FM1) {
        const int rem = x & 7;
        if (sensitivity == 3 && rem == 3) delta -= 1;
        else if (sensitivity == 7 && rem > 0 && rem < 4) delta += 1;
    }
    return delta;
}

static int scaleCurve(int group, int depth, int curve) {
    static const uint8_t expo[33] = {
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 14, 16, 19, 23, 27, 33, 39, 47, 56, 66,
        80, 94, 110, 126, 142, 158, 174, 190, 206, 222, 238, 250
    };
    const int scale = curve == 0 || curve == 3 ? (group * depth * 329) >> 12
                                               : (expo[group < 32 ? group : 32] * depth * 329) >> 15;
    return curve < 2 ? -scale : scale;
}

// q points at: break point, left depth, right depth, left curve, right curve.
static int scaleLevel(int note, const uint8_t* q, Model model) {
    const int offset = note - q[0] - 17;
    const int nudge = model == MODEL_FM1 ? 1 : 0;   // Dexed's hardware correction
    if (offset >= 0) return scaleCurve((offset + nudge) / 3, q[2], q[4]);
    return scaleCurve((-offset + nudge) / 3, q[1], q[3]);
}

static int32_t operatorPitch(const uint8_t* op, int note, Model model) {
    static const int32_t coarse[32] = {
        -16777216, 0, 16777216, 26591258, 33554432, 38955489, 43368474, 47099600,
        50331648, 53182516, 55732705, 58039632, 60145690, 62083076, 63876816,
        65546747, 67108864, 68576247, 69959732, 71268397, 72509921, 73690858,
        74816848, 75892776, 76922906, 77910978, 78860292, 79773775, 80654032,
        81503396, 82323963, 83117622
    };
    const int fine = op[19], detune = op[20] - 7;
    if (op[17]) {
        const int32_t f = (4458616 * ((op[18] & 3) * 100 + fine)) >> 3;
        return f + (detune > 0 ? 13457 * detune : 0);
    }
    if (model == MODEL_CLEAN) {
        int32_t f = 50857777 + ((1 << 24) / 12) * note + coarse[op[18]];
        if (fine) f += (int32_t)floor(24204406.323123 * log(1 + 0.01 * fine) + 0.5);
        return f + 12606 * detune;
    }
    int32_t f = 50857777 + (note * (1 << 24)) / 12;
    if (detune) {
        // Detune narrows as pitch rises, as measured on a DX7 by Dexed.
        const int32_t ex = -(int32_t)(((int64_t)f * 425201762) >> 30);
        const uint32_t decay = exp2Fixed((int32_t)(((int64_t)ex * 1549082005) >> 30), 30);
        const int32_t ratio = (int32_t)(((int64_t)decay * 3205886) >> 30);
        f += (int32_t)((int64_t)ratio * f * detune / (1 << 30));
    }
    f += coarse[op[18]];
    if (fine) f += log2Fm1(167772 * fine);
    return f;
}

// --- Voice -------------------------------------------------------------------

Voice::Voice() { memset(this, 0, sizeof *this); }

void Voice::setPitches(const uint8_t patch[kPatchBytes], int note) {
    for (int op = 0; op < kOps; op++) {
        basePitch_[op] = operatorPitch(patch + op * 21, note, model_);
        fixed_[op] = patch[op * 21 + 17] != 0;
    }
}

void Voice::start(const uint8_t patch[kPatchBytes], int note, int velocity, Model model) {
    static const uint8_t pitchSens[8] = { 0, 10, 20, 33, 55, 92, 153, 255 };
    model_ = model;
    for (int op = 0; op < kOps; op++) {
        const uint8_t* q = patch + op * 21;
        int out = scaleOutLevel(q[16]) + scaleLevel(note, q + 8, model);
        if (out > 127) out = 127;
        out = out * 32 + scaleVelocity(velocity, q[15]);
        env_[op].start(q, out < 0 ? 0 : out, scaleRate(note, q[13], model));
        ampSens_[op] = q[14];
        ops_[op].phase = 0;
        ops_[op].gain = silentGain(model);
    }
    setPitches(patch, note);
    pitchEnv_.start(patch + 126);
    algorithm_ = patch[134];
    feedbackShift_ = patch[135] ? 8 - patch[135] : 16;
    feedback_[0] = feedback_[1] = 0;
    pitchDepth_ = (patch[139] * 165) >> 6;
    ampDepth_ = (patch[140] * 165) >> 6;
    pitchSens_ = pitchSens[patch[143]];
    opMask_ = patch[155];
    glide_ = glideStep_ = 0;
    down_ = true;
}

void Voice::repitch(const uint8_t patch[kPatchBytes], int note) { setPitches(patch, note); }

void Voice::glideFrom(int32_t offset, int32_t step) {
    glide_ = step > 0 ? offset : 0;
    glideStep_ = step;
}

void Voice::release() {
    for (int op = 0; op < kOps; op++) env_[op].release();
    pitchEnv_.release();
    down_ = false;
}

bool Voice::finished() const {
    for (int op = 0; op < kOps; op++)
        if (isCarrier(algorithm_, op) && env_[op].stage < 4) return false;
    return !down_;
}

bool Voice::droning() const {
    for (int op = 0; op < kOps; op++)
        if (isCarrier(algorithm_, op) && env_[op].levels[3] > 0) return true;
    return false;
}

bool Voice::fadingAway() const {
    if (down_) return false;
    for (int op = 0; op < kOps; op++)
        if (isCarrier(algorithm_, op) && env_[op].stage < 4 && (env_[op].stage < 3 || env_[op].rising))
            return false;
    return true;
}

static inline int32_t absolute(int32_t v) { return v < 0 ? -v : v; }

void Voice::render(int32_t* out, int32_t lfo, int32_t lfoDelay, const Controls& controls) {
    const uint32_t depth = (uint32_t)pitchDepth_ * (uint32_t)lfoDelay;
    const int32_t centred = lfo - (1 << 23);
    const int32_t programmed = (int32_t)(((int64_t)depth * (pitchSens_ * centred)) >> 39);
    int32_t pitch = pitchEnv_.next();
    if (model_ == MODEL_CLEAN && controls.vibrato == 0) {
        pitch += programmed;
    } else {
        // The wheel still works on patches that have LFO pitch switched off.
        const int32_t wheel = (pitchSens_ ? pitchSens_ : 10) * centred;
        const int32_t a = absolute(programmed);
        const int32_t b = absolute((int32_t)(((int64_t)controls.vibrato * wheel) >> 14));
        const int32_t swing = a > b ? a : b;
        pitch += wheel < 0 ? -swing : swing;
    }
    const int32_t bend = (int32_t)((int64_t)controls.bend * 2048 * controls.bendRange / 12);
    pitch += bend + glide_;
    if (glide_ > 0) glide_ = glide_ > glideStep_ ? glide_ - glideStep_ : 0;
    else if (glide_ < 0) glide_ = -glide_ > glideStep_ ? glide_ + glideStep_ : 0;

    // LFO volume wobble. MSFA leaves this out; the maths is Dexed's, as the FM-1 runs it.
    uint32_t tremolo = (uint32_t)(((int64_t)ampDepth_ * lfoDelay) >> 8);
    tremolo = (uint32_t)(((int64_t)tremolo * ((1 << 24) - lfo)) >> 24);

    for (int op = 0; op < kOps; op++) {
        int32_t level = env_[op].next();
        if (!(opMask_ & (1 << op))) {
            level = 0;
        } else if (ampSens_[op] && (model_ == MODEL_FM1 || ampDepth_)) {
            // The FM-1's formula trims a sensitive operator by about 1 dB even
            // at zero depth. MSFA has no wobble, so Clean leaves those patches alone.
            static const uint32_t sens[4] = { 0, 4342338, 7171437, 16777216 };
            const uint32_t s = (uint32_t)(((uint64_t)tremolo * sens[ampSens_[op]]) >> 24);
            const int32_t ex = 204682035 + (int32_t)(s * 112u / 25u);
            const uint32_t cut = exp2Fixed((int32_t)(((int64_t)ex * 1549082005) >> 30), 0);
            level -= (int32_t)(((uint64_t)level * ((uint64_t)cut << 4)) >> 28);
        }
        ops_[op].level = level;
        // The FM-1 keeps fixed-frequency operators out of vibrato; MSFA does not.
        const bool steady = fixed_[op] && model_ == MODEL_FM1;
        ops_[op].freq = phaseStep(basePitch_[op] + (steady ? bend : pitch));
    }
    renderOps(model_, out, ops_, algorithm_, feedback_, feedbackShift_);
}

}  // namespace fm
