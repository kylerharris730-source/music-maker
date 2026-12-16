// See fm_core.h for origin and licence (Apache-2.0).
#include "fm_core.h"
#include <math.h>

namespace fm {

enum { OUT_ADD = 4, FB_SELF = 0xc0 };

static const uint8_t kAlgorithms[32][kOps] = {
    { 0xc1, 0x11, 0x11, 0x14, 0x01, 0x14 }, { 0x01, 0x11, 0x11, 0x14, 0xc1, 0x14 },
    { 0xc1, 0x11, 0x14, 0x01, 0x11, 0x14 }, { 0x41, 0x11, 0x94, 0x01, 0x11, 0x14 },
    { 0xc1, 0x14, 0x01, 0x14, 0x01, 0x14 }, { 0x41, 0x94, 0x01, 0x14, 0x01, 0x14 },
    { 0xc1, 0x11, 0x05, 0x14, 0x01, 0x14 }, { 0x01, 0x11, 0xc5, 0x14, 0x01, 0x14 },
    { 0x01, 0x11, 0x05, 0x14, 0xc1, 0x14 }, { 0x01, 0x05, 0x14, 0xc1, 0x11, 0x14 },
    { 0xc1, 0x05, 0x14, 0x01, 0x11, 0x14 }, { 0x01, 0x05, 0x05, 0x14, 0xc1, 0x14 },
    { 0xc1, 0x05, 0x05, 0x14, 0x01, 0x14 }, { 0xc1, 0x05, 0x11, 0x14, 0x01, 0x14 },
    { 0x01, 0x05, 0x11, 0x14, 0xc1, 0x14 }, { 0xc1, 0x11, 0x02, 0x25, 0x05, 0x14 },
    { 0x01, 0x11, 0x02, 0x25, 0xc5, 0x14 }, { 0x01, 0x11, 0x11, 0xc5, 0x05, 0x14 },
    { 0xc1, 0x14, 0x14, 0x01, 0x11, 0x14 }, { 0x01, 0x05, 0x14, 0xc1, 0x14, 0x14 },
    { 0x01, 0x14, 0x14, 0xc1, 0x14, 0x14 }, { 0xc1, 0x14, 0x14, 0x14, 0x01, 0x14 },
    { 0xc1, 0x14, 0x14, 0x01, 0x14, 0x04 }, { 0xc1, 0x14, 0x14, 0x14, 0x04, 0x04 },
    { 0xc1, 0x14, 0x14, 0x04, 0x04, 0x04 }, { 0xc1, 0x05, 0x14, 0x01, 0x14, 0x04 },
    { 0x01, 0x05, 0x14, 0xc1, 0x14, 0x04 }, { 0x04, 0xc1, 0x11, 0x14, 0x01, 0x14 },
    { 0xc1, 0x14, 0x01, 0x14, 0x04, 0x04 }, { 0x04, 0xc1, 0x11, 0x14, 0x04, 0x04 },
    { 0xc1, 0x14, 0x04, 0x04, 0x04, 0x04 }, { 0xc4, 0x04, 0x04, 0x04, 0x04, 0x04 }
};

// Algorithms 4 and 6 feed back around a chain of operators, not just one.
static int loopLength(int algorithm) {
    return algorithm == 3 ? 3 : algorithm == 5 ? 2 : 1;
}

bool isCarrier(int algorithm, int op) {
    return (kAlgorithms[algorithm & 31][op] & 7) == OUT_ADD;
}

static const double kPi = 3.14159265358979323846;

static int32_t freqTab[1025];
static int32_t sinTab[1024 * 2];   // (delta, value) pairs
static int32_t expTab[1024 * 2];
static int32_t quarterTab[257];
static int32_t logTab[257];
static uint16_t logSinTab[1024];
static uint16_t logExpTab[1024];

void initTables() {
    static bool done = false;
    if (done) return;
    done = true;

    double y = (double)(1LL << 44) / kSampleRate;
    double inc = pow(2.0, 1.0 / 1024);
    for (int i = 0; i < 1025; i++) {
        freqTab[i] = (int32_t)floor(y + 0.5);
        y *= inc;
    }

    const int32_t c = (int32_t)floor(cos(2 * kPi / 1024) * (1 << 30) + 0.5);
    const int32_t s = (int32_t)floor(sin(2 * kPi / 1024) * (1 << 30) + 0.5);
    const int32_t half = 1 << 29;
    int32_t u = 1 << 30, v = 0;
    for (int i = 0; i < 512; i++) {
        sinTab[i * 2 + 1] = (v + 32) >> 6;
        sinTab[(i + 512) * 2 + 1] = -((v + 32) >> 6);
        int32_t t = (int32_t)(((int64_t)u * s + (int64_t)v * c + half) >> 30);
        u = (int32_t)(((int64_t)u * c - (int64_t)v * s + half) >> 30);
        v = t;
    }
    for (int i = 0; i < 1023; i++) sinTab[i * 2] = sinTab[i * 2 + 3] - sinTab[i * 2 + 1];
    sinTab[1023 * 2] = -sinTab[1023 * 2 + 1];

    y = 1 << 30;
    for (int i = 0; i < 1024; i++) {
        expTab[i * 2 + 1] = (int32_t)floor(y + 0.5);
        y *= inc;
    }
    for (int i = 0; i < 1023; i++) expTab[i * 2] = expTab[i * 2 + 3] - expTab[i * 2 + 1];
    expTab[1023 * 2] = (int32_t)((1U << 31) - (uint32_t)expTab[1023 * 2 + 1]);

    for (int i = 0; i < 256; i++) quarterTab[i] = (int32_t)(sin(i * kPi / 512) * (1 << 24));
    quarterTab[256] = 1 << 24;
    for (int i = 0; i < 256; i++)
        logTab[i] = (int32_t)(log(1 + i / 256.0) / log(2.0) * (1 << 24));
    logTab[256] = 1 << 24;

    for (int i = 0; i < 1024; i++) {
        logSinTab[i] = (uint16_t)floor(
            -log(sin((i + 0.5) / 1024 * kPi / 2)) / log(2.0) * 1024 + 0.5);
        logExpTab[i] = (uint16_t)floor((pow(2.0, i / 1024.0) - 1) * 4096 + 0.5);
    }
}

int32_t phaseStep(int32_t logFreq) {
    int octave = logFreq >> 24;
    if (octave > 20) { octave = 20; logFreq = (21 << 24) - 1; }
    if (octave < -10) return 0;
    const int ix = (logFreq & 0xffffff) >> 14;
    const int32_t y0 = freqTab[ix];
    const int32_t y = y0 + (int32_t)(((int64_t)(freqTab[ix + 1] - y0) * (logFreq & 16383)) >> 14);
    return y >> (20 - octave);
}

static inline int32_t sine(uint32_t phase) {
    const int ix = (phase >> 13) & 2046;
    return sinTab[ix + 1] + (int32_t)(((int64_t)sinTab[ix] * (int32_t)(phase & 16383)) >> 14);
}
int32_t sineQ24(uint32_t phase) { return sine(phase); }

int32_t sineQ24Fm1(uint32_t phase) {
    const int quadrant = (phase >> 22) & 3;
    uint32_t p = phase & 0x3fffff;
    if (quadrant & 1) p = 0x400000 - p;
    const int ix = p >> 14;
    int32_t y = quarterTab[ix];
    if (ix < 256)
        y += (int32_t)(((int64_t)(quarterTab[ix + 1] - y) * (int32_t)(p & 16383)) >> 14);
    return quadrant & 2 ? -y : y;
}

int32_t log2Fm1(int32_t x) {
    // Fine frequency above 99 reaches past one octave.
    int32_t octaves = 0;
    while (x >= (1 << 24)) { x = (x - (1 << 24)) >> 1; octaves += 1 << 24; }
    const int ix = x >> 16;
    return logTab[ix] + (int32_t)(((int64_t)(logTab[ix + 1] - logTab[ix]) * (x & 65535)) >> 16) + octaves;
}

uint32_t exp2Fixed(int32_t xQ24, int fraction) {
    return (uint32_t)(pow(2.0, xQ24 / 16777216.0 + fraction));
}

static inline int32_t levelToGain(int32_t level) {
    const int32_t x = level - (14 << 24);
    const int shift = 6 - (x >> 24);
    if (shift > 31) return 0;
    const int ix = (x >> 13) & 2046;
    return (expTab[ix + 1] + (int32_t)(((int64_t)expTab[ix] * (x & 16383)) >> 14)) >> shift;
}

// Each renderer supplies: gain units, the audible threshold, and one sample.
struct Fm1Maths {
    static int32_t silent() { return 16383; }
    static int32_t target(int32_t level) { return 16384 - (level >> 14); }  // attenuation
    static bool audible(int32_t gain) { return gain <= 16284; }
    // Algorithm 32's lone feedback operator is an output, so it gets less.
    static int extraShift(int algorithm) { return algorithm == 31 ? 2 : 0; }
    static int32_t sample(uint32_t phase, int32_t attenuation) {
        const unsigned p = phase >> 12;
        const unsigned ix = p & 1024 ? (p & 1023) ^ 1023 : p & 1023;
        const unsigned e = logSinTab[ix] + (unsigned)attenuation;
        const uint32_t r = (4096u + logExpTab[(e & 1023) ^ 1023]) >> (e >> 10);
        return (int32_t)((p & 2048 ? ~r : r) << 13);
    }
};

struct CleanMaths {
    static int32_t silent() { return 0; }
    static int32_t target(int32_t level) { return levelToGain(level); }
    static bool audible(int32_t gain) { return gain >= 1120; }
    static int extraShift(int) { return 0; }
    static int32_t sample(uint32_t phase, int32_t gain) {
        return (int32_t)(((int64_t)sine(phase) * gain) >> 24);
    }
};

static inline int32_t wrapAdd(int32_t a, int32_t b) { return (int32_t)((uint32_t)a + (uint32_t)b); }

template <class Maths>
static void renderWith(int32_t* out, OpState ops[kOps], int algorithm,
                       int32_t feedback[2], int feedbackShift) {
    int32_t buses[2][kBlock];
    bool used[3] = { false, false, false };
    algorithm &= 31;
    const bool hasFeedback = feedbackShift < 16;
    const int loop = hasFeedback ? loopLength(algorithm) : 1;

    int32_t from[kOps], step[kOps];
    for (int i = 0; i < kOps; i++) {
        from[i] = ops[i].gain;
        ops[i].gain = Maths::target(ops[i].level);
        step[i] = (ops[i].gain - from[i] + kBlock / 2) >> 6;
    }

    for (int op = 0; op < kOps; op++) {
        const int flags = op == 0 && loop > 1 ? FB_SELF | OUT_ADD : kAlgorithms[algorithm][op];
        const int inBus = (flags >> 4) & 3;
        const int outBus = flags & 3;
        bool add = (flags & OUT_ADD) != 0;
        int32_t* dst = outBus == 0 ? out : buses[outBus - 1];
        int produced = 1;

        if (Maths::audible(from[op]) || Maths::audible(ops[op].gain)) {
            if (!used[outBus]) add = false;
            uint32_t phase = (uint32_t)ops[op].phase;
            const uint32_t freq = (uint32_t)ops[op].freq;
            int32_t gain = from[op];

            if (inBus != 0 && used[inBus]) {
                const int32_t* in = buses[inBus - 1];
                for (int i = 0; i < kBlock; i++, phase += freq) {
                    gain += step[op];
                    const int32_t y = Maths::sample(phase + (uint32_t)in[i], gain);
                    dst[i] = add ? wrapAdd(dst[i], y) : y;
                }
            } else if ((flags & FB_SELF) == FB_SELF && hasFeedback) {
                int32_t y0 = feedback[0], y = feedback[1];
                if (loop > 1) {
                    int shift = feedbackShift + 2;
                    if (shift > 16) shift = 16;
                    uint32_t ph[3];
                    int32_t g[3];
                    for (int k = 0; k < loop; k++) { ph[k] = (uint32_t)ops[k].phase; g[k] = from[k]; }
                    for (int i = 0; i < kBlock; i++) {
                        int32_t mod = wrapAdd(y0, y) >> (shift + 1);
                        y0 = y;
                        for (int k = 0; k < loop; k++) {
                            g[k] += step[k];
                            mod = Maths::sample(ph[k] + (uint32_t)mod, g[k]);
                            ph[k] += (uint32_t)ops[k].freq;
                        }
                        y = mod;
                        dst[i] = y;
                    }
                    produced = loop;
                } else {
                    int shift = feedbackShift + Maths::extraShift(algorithm);
                    if (shift > 16) shift = 16;
                    for (int i = 0; i < kBlock; i++, phase += freq) {
                        gain += step[op];
                        const int32_t mod = wrapAdd(y0, y) >> (shift + 1);
                        y0 = y;
                        y = Maths::sample(phase + (uint32_t)mod, gain);
                        dst[i] = add ? wrapAdd(dst[i], y) : y;
                    }
                }
                feedback[0] = y0;
                feedback[1] = y;
            } else {
                for (int i = 0; i < kBlock; i++, phase += freq) {
                    gain += step[op];
                    const int32_t y = Maths::sample(phase, gain);
                    dst[i] = add ? wrapAdd(dst[i], y) : y;
                }
            }
            used[outBus] = true;
        } else if (!add) {
            used[outBus] = false;
        }

        for (int k = 0; k < produced; k++)
            ops[op + k].phase = (int32_t)((uint32_t)ops[op + k].phase +
                                          (uint32_t)ops[op + k].freq * kBlock);
        op += produced - 1;
    }

    if (!used[0])
        for (int i = 0; i < kBlock; i++) out[i] = 0;
}

void renderOps(Model model, int32_t* out, OpState ops[kOps], int algorithm,
               int32_t feedback[2], int feedbackShift) {
    if (model == MODEL_FM1) renderWith<Fm1Maths>(out, ops, algorithm, feedback, feedbackShift);
    else renderWith<CleanMaths>(out, ops, algorithm, feedback, feedbackShift);
}

int32_t silentGain(Model model) {
    return model == MODEL_FM1 ? Fm1Maths::silent() : CleanMaths::silent();
}

}  // namespace fm
