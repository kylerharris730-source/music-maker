// More mixer effects, in the manner of fx.h: stereo, 44.1 kHz, every buffer a
// member, nothing allocated while they run. All our own work.
#pragma once
#include "fx.h"
#include "sampler.h"

namespace fx {

// How far apart two smoothing times are, per sample.
inline float smoothing(float ms) { return expf(-1 / (kRate * (ms < 0.02f ? 0.02f : ms) / 1000)); }
inline float follow(float env, float x, float att, float rel) { return x > env ? att * env + (1 - att) * x : rel * env + (1 - rel) * x; }
inline float toDb(float x) { return x > 1e-6f ? 20 * log10f(x) : -120; }
inline float noise(uint32_t& r) { r = r * 1664525u + 1013904223u; return (float)(r >> 8) / 8388608.0f - 1; }

// Two Butterworth stages: a Linkwitz-Riley crossover's halves add up flat.
struct Crossover {
    Biquad lo1, lo2, hi1, hi2;
    float hz = -1;
    void set(float f) {
        if (f == hz) return;
        hz = f;
        lo1.set(Biquad::LOWPASS, f, 0.70711f); lo2.set(Biquad::LOWPASS, f, 0.70711f);
        hi1.set(Biquad::HIGHPASS, f, 0.70711f); hi2.set(Biquad::HIGHPASS, f, 0.70711f);
    }
    inline void run(int ch, float x, float& lo, float& hi) { lo = lo2.run(ch, lo1.run(ch, x)); hi = hi2.run(ch, hi1.run(ch, x)); }
};

// Three compressors, each on its own part of the sound.
struct Multiband {
    Crossover split1, split2, align;      // align turns the low band's phase as split2 turns the others'
    float env[3] = {0, 0, 0}, gain[3] = {1, 1, 1};
    float reduction = 0;
    void run(float* l, float* r, int n, float lowHz, float highHz, const float* threshold, const float* gainDb, float ratio, float attackMs, float releaseMs, float mix) {
        split1.set(lowHz); split2.set(fmaxf(highHz, lowHz * 1.5f)); align.set(fmaxf(highHz, lowHz * 1.5f));
        const float att = smoothing(attackMs), rel = smoothing(releaseMs), slope = 1 - 1 / clampf(ratio, 1, 50);
        float make[3], most = 0;
        for (int b = 0; b < 3; b++) make[b] = dbToGain(gainDb[b]);
        for (int i = 0; i < n; i += 16) {
            const int m = n - i < 16 ? n - i : 16;
            float band[3][2][16];
            for (int j = 0; j < m; j++) for (int ch = 0; ch < 2; ch++) {
                float lo, rest, a, b;
                split1.run(ch, ch ? r[i + j] : l[i + j], lo, rest);
                split2.run(ch, rest, band[1][ch][j], band[2][ch][j]);
                align.run(ch, lo, a, b);
                band[0][ch][j] = a + b;
            }
            for (int b = 0; b < 3; b++) {
                for (int j = 0; j < m; j++) env[b] = follow(env[b], fmaxf(fabsf(band[b][0][j]), fabsf(band[b][1][j])), att, rel);
                const float over = toDb(env[b]) - threshold[b];
                const float cut = over <= -3 ? 0 : over >= 3 ? slope * over : slope * (over + 3) * (over + 3) / 12;
                if (cut > most) most = cut;
                const float target = dbToGain(-cut) * make[b], step = (target - gain[b]) / m;
                for (int j = 0; j < m; j++) { gain[b] += step; band[b][0][j] *= gain[b]; band[b][1][j] *= gain[b]; }
            }
            // The dry part goes through the same crossovers, or mixing the two would comb.
            for (int j = 0; j < m; j++) {
                const float a = band[0][0][j] + band[1][0][j] + band[2][0][j], b = band[0][1][j] + band[1][1][j] + band[2][1][j];
                if (mix >= 0.999f) { l[i + j] = a; r[i + j] = b; continue; }
                l[i + j] = l[i + j] * (1 - mix) + a * mix; r[i + j] = r[i + j] * (1 - mix) + b * mix;
            }
        }
        reduction = most;
    }
};

// A band-pass whose peak is 1, so x + (g - 1) * band is a bell of gain g.
struct Bell {
    float g = 0, k = 1, a1 = 0, a2 = 0, hz = -1, q = -1;
    float s1[2] = {0, 0}, s2[2] = {0, 0};
    void set(float f, float width) {
        if (f == hz && width == q) return;
        hz = f; q = width;
        g = tanf(kPi * clampf(f, 20, 20000) / kRate); k = 1 / clampf(width, 0.1f, 18);
        a1 = 1 / (1 + g * (g + k)); a2 = g * a1;
    }
    inline float run(int ch, float x) {
        const float v3 = x - s2[ch], v1 = a1 * s1[ch] + a2 * v3, v2 = s2[ch] + a2 * s1[ch] + g * a2 * v3;
        s1[ch] = 2 * v1 - s1[ch]; s2[ch] = 2 * v2 - s2[ch];
        return v1 * k;
    }
};

// Two EQ bells that only move while their own band is loud.
struct DynamicEq {
    Bell bell[2];
    float env[2] = {0, 0}, gain[2] = {1, 1};
    float reduction = 0;
    // p per band: freq, q, threshold, range.
    void run(float* l, float* r, int n, const float* p, float attackMs, float releaseMs) {
        const float att = smoothing(attackMs), rel = smoothing(releaseMs);
        float most = 0;
        for (int b = 0; b < 2; b++) {
            const float* q = p + b * 4;
            if (fabsf(q[3]) < 0.05f) continue;
            bell[b].set(q[0], q[1]);
            for (int i = 0; i < n; i += 16) {
                const int m = n - i < 16 ? n - i : 16;
                float band[2][16];
                for (int j = 0; j < m; j++) {
                    band[0][j] = bell[b].run(0, l[i + j]); band[1][j] = bell[b].run(1, r[i + j]);
                    env[b] = follow(env[b], fmaxf(fabsf(band[0][j]), fabsf(band[1][j])), att, rel);
                }
                // The whole range is reached 12 dB over the threshold.
                const float db = q[3] * clampf((toDb(env[b]) - q[2]) / 12, 0, 1);
                if (-db > most) most = -db;
                const float step = (dbToGain(db) - gain[b]) / m;
                for (int j = 0; j < m; j++) { gain[b] += step; l[i + j] += band[0][j] * (gain[b] - 1); r[i + j] += band[1][j] * (gain[b] - 1); }
            }
        }
        reduction = most;
    }
};

// Turns down the top only while an S or a T is louder than the threshold.
struct DeEsser {
    Biquad high;
    float hz = -1, env = 0, gain = 1, reduction = 0;
    void run(float* l, float* r, int n, float freq, float threshold, float range, bool listen) {
        if (freq != hz) { hz = freq; high.set(Biquad::HIGHPASS, freq, 0.7071f); }
        const float att = smoothing(0.5f), rel = smoothing(60);
        float most = 0;
        for (int i = 0; i < n; i++) {
            const float a = high.run(0, l[i]), b = high.run(1, r[i]);
            env = follow(env, fmaxf(fabsf(a), fabsf(b)), att, rel);
            if ((i & 7) == 0) {
                const float cut = clampf(toDb(env) - threshold, 0, range);
                if (cut > most) most = cut;
                want = dbToGain(-cut);
            }
            gain += (want - gain) * 0.06f;
            if (listen) { l[i] = a * (1 - gain); r[i] = b * (1 - gain); }     // only what it takes away
            else { l[i] += a * (gain - 1); r[i] += b * (gain - 1); }
        }
        reduction = most;
    }
    float want = 1;
};

// Shuts below the threshold: opens at once, waits, then closes.
struct Gate {
    float env = 0, gain = 0;
    int hold = 0;
    bool open = false;
    float reduction = 0;
    void run(float* l, float* r, int n, float threshold, float range, float attackMs, float holdMs, float releaseMs, const float* keyL, const float* keyR) {
        const float up = dbToGain(threshold), down = dbToGain(threshold - 4), floor_ = range >= 79 ? 0 : dbToGain(-range);
        const float att = 1 - smoothing(attackMs), rel = 1 - smoothing(releaseMs), fall = smoothing(12);
        const int wait = (int)(holdMs * kRate / 1000);
        for (int i = 0; i < n; i++) {
            const float x = keyL ? fmaxf(fabsf(keyL[i]), fabsf(keyR[i])) : fmaxf(fabsf(l[i]), fabsf(r[i]));
            env = x > env ? x : env * fall;
            if (env >= up) { open = true; hold = wait; }
            else if (env < down && open && --hold <= 0) open = false;
            gain += open ? (1 - gain) * att : (floor_ - gain) * rel;
            l[i] *= gain; r[i] *= gain;
        }
        reduction = fminf(-toDb(fmaxf(gain, 1e-4f)), 60);
    }
};

// Tape: it saturates softly (more where it was already magnetised), swells
// near the bottom, loses the top, drifts in speed and hisses.
struct Tape {
    Line<2048> line[2];
    Biquad bump, loss, dc;
    float toneHz = -1, mag[2] = {0, 0}, drift = 0, driftTo = 0;
    double wow = 0, flutter = 0;
    uint32_t rng = 12345;
    float depth = 0;
    Tape() { bump.set(Biquad::PEAK, 75, 0.8f, 2.2f); dc.set(Biquad::HIGHPASS, 18, 0.7071f); }
    void run(float* l, float* r, int n, float driveDb, float wowAmt, float flutterAmt, float tone, float hiss, float outDb) {
        if (tone != toneHz) { toneHz = tone; loss.set(Biquad::LOWPASS, tone, 0.6f); }
        const float pre = dbToGain(driveDb), post = dbToGain(outDb) / powf(pre, 0.72f), h = hiss * hiss * 0.012f;
        const float want = (wowAmt * 3.2f + flutterAmt * 0.5f) * kRate / 1000 + (wowAmt + flutterAmt > 0 ? 4 : 0);
        for (int i = 0; i < n; i++) {
            if ((i & 63) == 0) driftTo += (noise(rng) - driftTo) * 0.02f;
            drift += (driftTo - drift) * 0.001f;
            wow += 0.62 / kRate; if (wow >= 1) wow -= 1;
            flutter += 7.3 / kRate; if (flutter >= 1) flutter -= 1;
            depth += (want - depth) * 0.0004f;
            const float w = (wowAmt * 2.2f * (0.7f * sinf((float)(wow * 2 * 3.14159265358979)) + 3 * drift) + flutterAmt * 0.35f * sinf((float)(flutter * 2 * 3.14159265358979))) * kRate / 1000;
            const float d = clampf(depth + w, 0, 2000);
            for (int ch = 0; ch < 2; ch++) {
                float* x = ch ? r : l;
                line[ch].write(x[i]);
                float y = (depth < 0.01f ? x[i] : line[ch].read(d)) * pre + mag[ch] * 0.12f;
                y = y / sqrtf(1 + y * y);
                mag[ch] += (y - mag[ch]) * 0.35f;
                y = loss.run(ch, bump.run(ch, dc.run(ch, y)));
                x[i] = (y + noise(rng) * h * pre) * post;
            }
        }
    }
};

// A short delay swept through itself, with the comb's teeth fed back.
struct Flanger {
    Line<1024> line[2];
    double phase = 0;
    float fb[2] = {0, 0};
    void run(float* l, float* r, int n, float rateHz, float depthMs, float delayMs, float feedback, float mix) {
        for (int i = 0; i < n; i++) {
            phase += rateHz / kRate; if (phase >= 1) phase -= 1;
            for (int ch = 0; ch < 2; ch++) {
                float* x = ch ? r : l;
                float p = (float)phase + ch * 0.25f; if (p >= 1) p -= 1;
                const float tri = p < 0.5f ? 2 * p : 2 - 2 * p, sweep = tri * tri * (3 - 2 * tri);
                line[ch].write(x[i] + fb[ch] * feedback);
                const float y = line[ch].read(clampf((delayMs + depthMs * sweep) * kRate / 1000, 1, 1000));
                fb[ch] = clampf(y, -4, 4);
                x[i] = x[i] * (1 - 0.5f * mix) + y * 0.5f * mix;
            }
        }
    }
};

// Volume in waves; with the two sides apart, it goes from ear to ear.
struct Tremolo {
    double phase = 0;
    float g[2] = {1, 1};
    void run(float* l, float* r, int n, float hz, float depth, int shape, float apart) {
        for (int i = 0; i < n; i++) {
            phase += hz / kRate; if (phase >= 1) phase -= 1;
            for (int ch = 0; ch < 2; ch++) {
                float p = (float)phase + ch * apart * 0.5f; if (p >= 1) p -= 1;
                float y = shape == 1 ? (p < 0.5f ? 1 - 2 * p : 2 * p - 1) : shape == 2 ? (p < 0.5f ? 1.0f : 0) : shape == 3 ? 1 - p : 0.5f + 0.5f * cosf(2 * kPi * p);
                y = 1 - depth * (1 - y);
                g[ch] += (y - g[ch]) * (shape >= 2 ? 0.01f : 1);       // the square's edges take 2 ms
                (ch ? r : l)[i] *= g[ch];
            }
        }
    }
};

// Fewer bits, and fewer samples a second.
struct Crusher {
    float held[2] = {0, 0}, at = 1;
    void run(float* l, float* r, int n, float bits, float rate, float mix) {
        const float steps = powf(2.0f, bits - 1), step = clampf(rate / kRate, 0.001f, 1);
        for (int i = 0; i < n; i++) {
            at += step;
            if (at >= 1) { at -= 1; held[0] = roundf(clampf(l[i], -1, 1) * steps) / steps; held[1] = roundf(clampf(r[i], -1, 1) * steps) / steps; }
            l[i] += (held[0] - l[i]) * mix; r[i] += (held[1] - r[i]) * mix;
        }
    }
};

// Makes the start of each hit louder or softer than what rings after it,
// however loud the hit: it compares a quick meter with a slow one.
struct Transient {
    float fast = 0, slow = 0, longer = 0, gain = 1;
    void run(float* l, float* r, int n, float attackDb, float sustainDb, float outDb) {
        const float fa = smoothing(0.5f), fr = smoothing(35), sa = smoothing(22), lr = smoothing(420), post = dbToGain(outDb);
        for (int i = 0; i < n; i++) {
            const float x = fmaxf(fabsf(l[i]), fabsf(r[i])) + 1e-6f;
            fast = follow(fast, x, fa, fr); slow = follow(slow, x, sa, fr); longer = follow(longer, x, fa, lr);
            if ((i & 7) == 0) {
                const float start = clampf(toDb(fast / (slow + 1e-6f)) / 9, 0, 1), rest = clampf(toDb(longer / (fast + 1e-6f)) / 12, 0, 1);
                want = dbToGain(attackDb * start + sustainDb * rest);
                if (x < 2e-5f && fast < 2e-5f) want = 1;
            }
            gain += (want - gain) * 0.12f;
            l[i] *= gain * post; r[i] *= gain * post;
        }
    }
    float want = 1;
};

// A clipper with a knee, worked out from its integral so its corners alias far
// less than cutting each sample (first-order antiderivative anti-aliasing).
struct Clipper {
    float x1[2] = {0, 0}, reduction = 0;
    static inline float curve(float x, float t) {
        const float a = fabsf(x);
        float y;
        if (a <= t) return x;
        if (a >= 2 - t) y = 1; else y = a - (a - t) * (a - t) / (4 * (1 - t));
        return x < 0 ? -y : y;
    }
    static inline double area(double x, double t) {
        const double a = fabs(x);
        if (a <= t) return a * a / 2;
        const double u = 2 - t, d = 1 - t;
        if (a >= u) return u * u / 2 - (u - t) * (u - t) * (u - t) / (12 * d) + (a - u);
        return a * a / 2 - (a - t) * (a - t) * (a - t) / (12 * d);
    }
    void run(float* l, float* r, int n, float driveDb, float ceilingDb, float soft) {
        const float pre = dbToGain(driveDb - ceilingDb), post = dbToGain(ceilingDb), t = 1 - 0.7f * clampf(soft, 0, 1) - 1e-3f;
        float peak = 0;
        for (int ch = 0; ch < 2; ch++) {
            float* x = ch ? r : l;
            for (int i = 0; i < n; i++) {
                const float a = x[i] * pre, was = x1[ch], d = a - was;
                if (fabsf(a) > peak) peak = fabsf(a);
                const float y = fabsf(d) < 1e-3f ? curve((a + was) * 0.5f, t) : (float)((area(a, t) - area(was, t)) / d);
                x1[ch] = a;
                x[i] = clampf(y, -1, 1) * post;
            }
        }
        reduction = peak > 1 ? toDb(peak) : 0;
    }
};

// Clouds: the last two seconds played back as overlapping crumbs, from
// scattered places, at another pitch; freeze keeps the same two seconds.
struct Granular {
    static const int N = 88200, kGrains = 24;
    float buf[2][N];
    int at = 0;
    struct Grain { bool on; double pos; float step, gl, gr; int age, length; } grain[kGrains];
    float due = 0;
    uint32_t rng = 777;
    Granular() { memset(buf, 0, sizeof buf); memset(grain, 0, sizeof grain); }
    void run(float* l, float* r, int n, float sizeMs, float perSecond, float sprayMs, float semitones, float spread, float feedback, bool freeze, float mix) {
        const int length = (int)(clampf(sizeMs, 10, 800) * kRate / 1000);
        const float step = powf(2.0f, semitones / 12);
        const float overlap = perSecond * sizeMs / 1000, level = 1 / sqrtf(fmaxf(1, overlap * 0.5f));
        for (int i = 0; i < n; i++) {
            due -= perSecond / kRate;
            if (due <= 0) {
                due += 1 + 0.35f * noise(rng);
                for (int g = 0; g < kGrains; g++) if (!grain[g].on) {
                    Grain& c = grain[g];
                    c.on = true; c.age = 0; c.length = length; c.step = step;
                    // Far enough back that a grain read faster than time never meets the writing.
                    const float back = 32 + fmaxf(0, (step - 1) * length) + (0.5f + 0.5f * noise(rng)) * sprayMs * kRate / 1000;
                    c.pos = at - (double)fminf(back + (freeze ? length : 0), N - 64 - length * (step < 1 ? 1 : 0));
                    while (c.pos < 0) c.pos += N;
                    const float a = (noise(rng) * spread + 1) * 0.25f * kPi;
                    c.gl = 1.41421356f * cosf(a) * level; c.gr = 1.41421356f * sinf(a) * level;
                    break;
                }
            }
            float a = 0, b = 0;
            for (int g = 0; g < kGrains; g++) {
                Grain& c = grain[g];
                if (!c.on) continue;
                const float w = sinf(kPi * c.age / c.length), e = w * w;
                const int k = (int)c.pos, k1 = k + 1 == N ? 0 : k + 1;
                const float t = (float)(c.pos - k);
                a += (buf[0][k] + (buf[0][k1] - buf[0][k]) * t) * e * c.gl;
                b += (buf[1][k] + (buf[1][k1] - buf[1][k]) * t) * e * c.gr;
                c.pos += c.step; if (c.pos >= N) c.pos -= N;
                if (++c.age >= c.length) c.on = false;
            }
            if (!freeze) {
                buf[0][at] = clampf(l[i] + a * feedback, -4, 4); buf[1][at] = clampf(r[i] + b * feedback, -4, 4);
                if (++at == N) at = 0;
            }
            l[i] += (a - l[i]) * mix; r[i] += (b - r[i]) * mix;
        }
    }
};

// Pulls a sung or played line onto the notes of a key. It finds the pitch
// from how the sound repeats, then reads it back faster or slower, stepping
// over or repeating whole periods to stay with the time.
struct Tuner {
    static const int N = 4096, kLatency = 640, kDec = 1024;
    float buf[2][N];
    float dec[kDec];                 // the sum of both, at a quarter of the rate
    float lp = 0, lp2 = 0;
    int at = 0, decAt = 0, count = 0;
    float period = 0;                // samples; 0 when there is no pitch
    float ratio = 1, shiftNow = 0;   // semitones applied now
    float delay = kLatency, delay2 = kLatency, fade = 1;
    float reduction = 0;
    float heard = 0, aimed = 0;      // MIDI notes, for the display
    Tuner() { memset(buf, 0, sizeof buf); memset(dec, 0, sizeof dec); }

    void detect() {
        // The normalised difference over a 40 ms window, at 11 kHz.
        const int W = 440, lagMin = 10, lagMax = 170;
        float x[W + 172];
        for (int i = 0; i < W + 172; i++) x[i] = dec[(decAt - (W + 172) + i + 2 * kDec) % kDec];
        double e0 = 0;
        for (int i = 0; i < W; i++) e0 += x[i] * x[i];
        if (e0 / W < 1e-7) { period = 0; return; }
        float score[172];
        double e1 = 0;
        for (int i = lagMin - 1; i < lagMin - 1 + W; i++) e1 += x[i] * x[i];
        float best = 0;
        for (int lag = lagMin - 1; lag <= lagMax + 1; lag++) {
            float c = 0;
            for (int i = 0; i < W; i++) c += x[i] * x[i + lag];
            score[lag] = (float)(2 * c / (e0 + e1 + 1e-12));
            if (lag >= lagMin && lag <= lagMax && score[lag] > best) best = score[lag];
            e1 += x[lag + W] * x[lag + W] - x[lag] * x[lag];
        }
        if (best < 0.8f) { period = 0; return; }
        // The first peak nearly as good as the best: a longer one is an octave down.
        for (int lag = lagMin; lag <= lagMax; lag++) if (score[lag] > best * 0.93f && score[lag] >= score[lag - 1] && score[lag] >= score[lag + 1]) {
            const float a = score[lag - 1], b = score[lag], c = score[lag + 1], d = a - 2 * b + c;
            period = 4 * (lag + (fabsf(d) > 1e-9f ? 0.5f * (a - c) / d : 0));
            return;
        }
        period = 0;
    }
    static float nearest(float note, int key, int scale) {
        static const int kScales[5] = {0xfff, 0xab5, 0x5ad, 0x295, 0x4a9};    // chromatic, major, minor, major and minor pentatonic
        const int set = kScales[scale < 0 || scale > 4 ? 0 : scale];
        float best = note, far = 100;
        for (int k = (int)floorf(note) - 3; k <= (int)floorf(note) + 4; k++) {
            if (!(set >> (((k - key) % 12 + 12) % 12) & 1)) continue;
            const float d = fabsf(k - note);
            if (d < far) { far = d; best = (float)k; }
        }
        return best;
    }
    inline float tap(int ch, float d) const {
        float pos = at - 1 - d; if (pos < 0) pos += N;
        const int k = (int)pos;
        const float t = pos - k;
        const float a = buf[ch][(k + N - 1) % N], b = buf[ch][k], c = buf[ch][(k + 1) % N], e = buf[ch][(k + 2) % N];
        const float c1 = 0.5f * (c - a), c2 = a - 2.5f * b + 2 * c - 0.5f * e, c3 = 0.5f * (e - a) + 1.5f * (b - c);
        return ((c3 * t + c2) * t + c1) * t + b;
    }
    void run(float* l, float* r, int n, int key, int scale, float speedMs, float amount, float shift) {
        const float glide = 1 - expf(-1 / (fmaxf(speedMs, 1) / 1000 * kRate));
        const float k = 1 - expf(-2 * kPi * 2200 / kRate);
        float want = shiftNow;
        for (int i = 0; i < n; i++) {
            buf[0][at] = l[i]; buf[1][at] = r[i];
            if (++at == N) at = 0;
            lp += ((l[i] + r[i]) * 0.5f - lp) * k; lp2 += (lp - lp2) * k;
            if ((++count & 3) == 0) { dec[decAt] = lp2; if (++decAt == kDec) decAt = 0; }
            if ((count & 255) == 0) detect();
            if ((i & 15) == 0) {
                want = shift;
                if (period > 0) { heard = 69 + 12 * log2f(kRate / period / 440); aimed = nearest(heard, key, scale); want += (aimed - heard) * amount; }
                else heard = 0;
            }
            shiftNow += (want - shiftNow) * glide;
            if ((i & 15) == 0) ratio = powf(2.0f, shiftNow / 12);
            // Reading at another speed walks the delay away from where it should be;
            // a period's step, crossfaded, brings it back.
            delay += 1 - ratio; delay2 += 1 - ratio;
            const float p = period > 0 ? period : 300;
            if (fade >= 1) {
                float jump = 0;
                if (delay < kLatency - p * 0.5f - 1) jump = p; else if (delay > kLatency + p * 0.5f + 1) jump = -p;
                if (jump != 0) { delay2 = delay; delay = clampf(delay + jump, 8, N - 16); fade = 0; }
            }
            delay = clampf(delay, 4, N - 16); delay2 = clampf(delay2, 4, N - 16);
            if (fade < 1) {
                fade += 1.0f / clampf(p * 0.5f, 48, 220); if (fade > 1) fade = 1;
                l[i] = tap(0, delay) * fade + tap(0, delay2) * (1 - fade);
                r[i] = tap(1, delay) * fade + tap(1, delay2) * (1 - fade);
            } else { l[i] = tap(0, delay); r[i] = tap(1, delay); }
        }
        reduction = 0;
    }
};

// ---- convolution ---------------------------------------------------------------

// A complex FFT of up to 2048 points, in place; its twiddles are shared.
struct Fft {
    static float* cosines() { static float c[1024]; static bool made = false; if (!made) { for (int i = 0; i < 1024; i++) c[i] = cosf(2 * kPi * i / 2048); made = true; } return c; }
    static float* sines() { static float s[1024]; static bool made = false; if (!made) { for (int i = 0; i < 1024; i++) s[i] = sinf(2 * kPi * i / 2048); made = true; } return s; }
    static void run(float* re, float* im, int n, bool back) {
        for (int i = 1, j = 0; i < n; i++) {
            int bit = n >> 1;
            for (; j & bit; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) { float t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
        }
        const float* C = cosines(); const float* S = sines();
        for (int len = 2; len <= n; len <<= 1) {
            const int half = len >> 1, hop = 2048 / len;
            for (int k = 0; k < half; k++) {
                const float c = C[k * hop], s = back ? S[k * hop] : -S[k * hop];
                for (int i = k; i < n; i += len) {
                    const int j = i + half;
                    const float x = re[j] * c - im[j] * s, y = re[j] * s + im[j] * c;
                    re[j] = re[i] - x; im[j] = im[i] - y; re[i] += x; im[i] += y;
                }
            }
        }
    }
};

// Convolution in equal parts of P samples: both sides go through one complex
// FFT, left as the real part and right as the imaginary.
template <int P, int MAX>
struct Partitions {
    static const int F = 2 * P;
    float hre[2][MAX][P + 1], him[2][MAX][P + 1];        // the space, left and right
    float xre[2][MAX][P + 1], xim[2][MAX][P + 1];        // the sound's last MAX parts
    float past[2][P];
    float sre[2][P + 1], sim[2][P + 1];                  // adding up
    int head = 0, used = 0;
    Partitions() { reset(); memset(hre, 0, sizeof hre); memset(him, 0, sizeof him); }
    void reset() { memset(xre, 0, sizeof xre); memset(xim, 0, sizeof xim); memset(past, 0, sizeof past); head = 0; }
    static void apart(const float* re, const float* im, float (&are)[P + 1], float (&aim)[P + 1], float (&bre)[P + 1], float (&bim)[P + 1]) {
        for (int k = 0; k <= P; k++) {
            const int j = (F - k) % F;
            are[k] = 0.5f * (re[k] + re[j]); aim[k] = 0.5f * (im[k] - im[j]);
            bre[k] = 0.5f * (im[k] + im[j]); bim[k] = 0.5f * (re[j] - re[k]);
        }
    }
    void space(int part, const float* l, const float* r) {
        float re[F], im[F];
        memset(re, 0, sizeof re); memset(im, 0, sizeof im);
        memcpy(re, l, P * sizeof(float)); memcpy(im, r, P * sizeof(float));
        Fft::run(re, im, F, false);
        apart(re, im, hre[0][part], him[0][part], hre[1][part], him[1][part]);
    }
    // P new samples a side in.
    void push(const float* l, const float* r) {
        float re[F], im[F];
        memcpy(re, past[0], sizeof past[0]); memcpy(im, past[1], sizeof past[1]);
        memcpy(re + P, l, P * sizeof(float)); memcpy(im + P, r, P * sizeof(float));
        memcpy(past[0], l, P * sizeof(float)); memcpy(past[1], r, P * sizeof(float));
        if (--head < 0) head = MAX - 1;
        Fft::run(re, im, F, false);
        apart(re, im, xre[0][head], xim[0][head], xre[1][head], xim[1][head]);
        memset(sre, 0, sizeof sre); memset(sim, 0, sizeof sim);
    }
    void add(int from, int to) {
        if (to > used) to = used;
        for (int ch = 0; ch < 2; ch++) for (int p = from; p < to; p++) {
            const int at = (head + p) % MAX;
            const float* a = xre[ch][at]; const float* b = xim[ch][at]; const float* c = hre[ch][p]; const float* d = him[ch][p];
            float* x = sre[ch]; float* y = sim[ch];
            for (int k = 0; k <= P; k++) { x[k] += a[k] * c[k] - b[k] * d[k]; y[k] += a[k] * d[k] + b[k] * c[k]; }
        }
    }
    void pull(float* l, float* r) {
        float re[F], im[F];
        for (int k = 0; k <= P; k++) { re[k] = sre[0][k] - sim[1][k]; im[k] = sim[0][k] + sre[1][k]; }
        for (int k = 1; k < P; k++) { re[F - k] = sre[0][k] + sim[1][k]; im[F - k] = sre[1][k] - sim[0][k]; }
        Fft::run(re, im, F, true);
        for (int i = 0; i < P; i++) { l[i] = re[P + i] / F; r[i] = im[P + i] / F; }
    }
};

// The sound of a real or made-up space: every sample of the input sets off
// the whole space again. The first 44 ms come in small parts, at once; the
// rest in large ones, worked out over the time it takes to fill the next.
struct Convolver {
    static const int kSmall = 128, kLarge = 1024, kHead = 15, kTail = 172;     // 4 seconds; the small parts are 128 late, so they end 128 sooner
    Partitions<kSmall, kHead> near_;
    Partitions<kLarge, kTail> far_;
    float inL[kLarge], inR[kLarge], smallL[kSmall], smallR[kSmall];
    float outSmall[2][kSmall], outLarge[2][kLarge], nextLarge[2][kLarge];
    int fill = 0, step = 0;
    int space = -1, sample = -1, frames = 0, built = 0, version = -1;
    float decay = -1;
    float scale = 1;
    uint32_t rng = 1;
    float tone[2] = {0, 0}, low[2] = {0, 0};
    Line<8192> pre[2];
    Biquad cut, top;
    float cutHz = -1, topHz = -1;
    Convolver() {
        memset(inL, 0, sizeof inL); memset(inR, 0, sizeof inR); memset(smallL, 0, sizeof smallL); memset(smallR, 0, sizeof smallR);
        memset(outSmall, 0, sizeof outSmall); memset(outLarge, 0, sizeof outLarge); memset(nextLarge, 0, sizeof nextLarge);
    }
    struct Room { float seconds, start, dark, gap, density; bool backwards; };
    static const Room& room(int s) {
        //                            RT60  starts  dark   first  density
        static const Room rooms[6] = {
            {0.45f, 0.3f, 0.45f, 0.002f, 1, false},      // Small room
            {0.9f, 0.4f, 0.30f, 0.005f, 1, false},       // Chamber
            {2.1f, 0.35f, 0.22f, 0.018f, 1, false},      // Hall
            {4.6f, 0.25f, 0.14f, 0.032f, 1, false},      // Cathedral
            {1.8f, 0.7f, 0.35f, 0.001f, 1, false},       // Spring
            {1.1f, 0.4f, 0.35f, 0, 1, true},             // Reverse
        };
        return rooms[s < 0 || s > 5 ? 2 : s];
    }
    // The space's sound from frame `at`: noise that darkens as it dies away,
    // with a few separate echoes first. Always read in order from 0.
    void piece(int at, int n, float* l, float* r) {
        const smp::Sample* s = space == 6 ? smp::get(sample) : 0;
        if (space == 6) {
            for (int i = 0; i < n; i++) {
                const int k = at + i;
                const float fade = k < frames ? fminf(1, (frames - k) / (frames * 0.2f + 1)) * expf(-6.9f * (1 / decay - 1) * k / fmaxf(frames, 1)) : 0;
                l[i] = s && k < s->frames ? s->data[k] * fade * scale : 0;
                r[i] = s && k < s->frames ? (s->channels > 1 ? s->data[s->frames + k] : s->data[k]) * fade * scale : 0;
            }
            return;
        }
        const Room& o = room(space);
        const float rt = o.seconds * decay * 1.6f, len = (float)frames;
        for (int i = 0; i < n; i++) {
            const int k = at + i;
            if (k >= frames) { l[i] = r[i] = 0; continue; }
            const float t = o.backwards ? (len - k) / kRate : k / kRate;
            const float e = expf(-6.9078f * t / rt), dark = clampf((0.95f * expf(-t / rt * 2.2f) + 0.05f) * (1 - o.dark) + 0.03f, 0.03f, 1);
            float x[2];
            for (int ch = 0; ch < 2; ch++) {
                float y = noise(rng);
                if (space == 4) {
                    // A spring's boing: each trip along it arrives as a falling chirp.
                    const float trip = 0.037f + ch * 0.003f, into = fmodf(t, trip) / trip;
                    y = y * 0.12f + sinf(2 * kPi * (220 + 3200 * (1 - into) * (1 - into)) * into * trip) * (0.4f + 0.6f * into) * 1.5f;
                }
                tone[ch] += (y - tone[ch]) * dark;
                low[ch] += (tone[ch] - low[ch]) * 0.012f;
                x[ch] = (tone[ch] - low[ch]) * e / sqrtf(dark + 0.05f);
            }
            // Before the wash builds up: early echoes, wide apart.
            const float grown = o.backwards ? fminf(1, k / 400.0f) : fminf(1, (k / kRate) / (o.gap * 2 + 0.004f));
            l[i] = x[0] * grown * scale; r[i] = x[1] * grown * scale;
        }
        if (!o.backwards && at < 4096) {
            uint32_t q = 99 + (uint32_t)space * 31;
            for (int e = 0; e < 9; e++) {
                const float when = (o.gap + (0.5f + 0.5f * noise(q)) * (0.012f + o.gap * 2.4f)) * kRate, g = (0.55f + 0.25f * noise(q)) * expf(-6.9078f * when / kRate / rt) * o.start * 9 * scale, side = noise(q);
                const int k = (int)when - at;
                if (k >= 0 && k < n) { l[k] += g * (side < 0 ? 1 : 1 - side); r[k] += g * (side > 0 ? 1 : 1 + side); }
            }
        }
    }
    void choose(int which, int id, float length) {
        const smp::Sample* s = which == 6 ? smp::get(id) : 0;
        const int v = s ? s->frames : 0;
        if (which == space && id == sample && length == decay && v == version) return;
        space = which; sample = id; decay = length; version = v;
        const int most = kHead * kSmall + kTail * kLarge;
        frames = which == 6 ? (v < most ? v : most) : (int)fminf(room(which).seconds * decay * 1.6f * 1.15f * kRate, (float)most);
        if (frames < 0) frames = 0;
        rng = 4242; tone[0] = tone[1] = low[0] = low[1] = 0;
        // As loud, on average, whatever the space.
        if (which == 6) {
            double e = 0;
            if (s) for (int c = 0; c < s->channels; c++) for (int i = 0; i < frames; i++) { const float x = s->data[c * s->frames + i]; e += x * x; }
            scale = e > 1e-9 ? (float)(1 / sqrt(e / (s ? s->channels : 1))) : 0;
        } else scale = 0.62f / sqrtf(room(which).seconds * decay * 1.6f * kRate / 13.8f + 1);
        near_.used = 0; far_.used = 0; built = 0;
        float l[kSmall], r[kSmall];
        for (int p = 0; p < kHead; p++) { piece(p * kSmall, kSmall, l, r); near_.space(p, l, r); }
        near_.used = kHead;
    }
    // The large parts are made two at a time, long before each is first needed.
    void build() {
        for (int k = 0; k < 2 && built < kTail; k++) {
            const int at = kHead * kSmall + built * kLarge;
            if (at >= frames) { built = kTail; return; }
            float l[kLarge], r[kLarge];
            piece(at, kLarge, l, r);
            far_.space(built, l, r);
            built++; far_.used = built;
        }
    }
    void run(float* l, float* r, int n, int which, int id, float length, float preMs, float lowcut, float highcut, float wet, float dry) {
        choose(which, id, length);
        if (lowcut != cutHz) { cutHz = lowcut; cut.set(Biquad::HIGHPASS, lowcut, 0.7071f); }
        if (highcut != topHz) { topHz = highcut; top.set(Biquad::LOWPASS, highcut, 0.7071f); }
        const float d = clampf(preMs, 0, 180) * kRate / 1000;
        for (int i = 0; i < n; i++) {
            const int s = fill % kSmall;
            const float wl = outSmall[0][s] + outLarge[0][fill], wr = outSmall[1][s] + outLarge[1][fill];
            pre[0].write(l[i]); pre[1].write(r[i]);
            const float a = top.run(0, cut.run(0, pre[0].read(d))), b = top.run(1, cut.run(1, pre[1].read(d)));
            smallL[s] = inL[fill] = a; smallR[s] = inR[fill] = b;
            l[i] = l[i] * dry + wl * wet; r[i] = r[i] * dry + wr * wet;
            fill++;
            if (fill % kSmall) continue;
            near_.push(smallL, smallR); near_.add(0, kHead); near_.pull(outSmall[0], outSmall[1]);
            build();
            // An eighth of the large parts each time, ready by the end of this kLarge.
            const int part = fill / kSmall - 1, each = (kTail + 7) / 8;
            far_.add(part * each, (part + 1) * each);
            if (fill == kLarge) {
                far_.pull(nextLarge[0], nextLarge[1]);
                memcpy(outLarge, nextLarge, sizeof outLarge);
                far_.push(inL, inR);
                fill = 0;
            }
        }
    }
    int tail() const { return frames + 8192; }
};

}  // namespace fx
