// Mixer effects. Stereo, 44.1 kHz, no allocation: every buffer is a member.
// Parameters arrive in natural units (Hz, dB, ms, 0..1) once per block.
#pragma once
#include <math.h>
#include <string.h>

namespace fx {

const float kRate = 44100.0f;
const float kPi = 3.14159265358979f;

inline float dbToGain(float db) { return db <= -96 ? 0 : powf(10.0f, db / 20); }
inline float clampf(float x, float a, float b) { return x < a ? a : x > b ? b : x; }

// One biquad, run on both channels (transposed direct form II).
struct Biquad {
    float b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    float z1[2] = {0, 0}, z2[2] = {0, 0};
    enum Kind { LOWPASS, HIGHPASS, PEAK, LOWSHELF, HIGHSHELF, NOTCH };
    // Robert Bristow-Johnson's cookbook.
    void set(Kind kind, float hz, float q, float db = 0) {
        hz = clampf(hz, 10, kRate * 0.49f);
        const float w = 2 * kPi * hz / kRate, c = cosf(w), s = sinf(w);
        const float alpha = s / (2 * q), A = powf(10.0f, db / 40);
        float n0, n1, n2, d0, d1, d2;
        switch (kind) {
        case LOWPASS: n0 = (1 - c) / 2; n1 = 1 - c; n2 = n0; d0 = 1 + alpha; d1 = -2 * c; d2 = 1 - alpha; break;
        case HIGHPASS: n0 = (1 + c) / 2; n1 = -(1 + c); n2 = n0; d0 = 1 + alpha; d1 = -2 * c; d2 = 1 - alpha; break;
        case NOTCH: n0 = 1; n1 = -2 * c; n2 = 1; d0 = 1 + alpha; d1 = -2 * c; d2 = 1 - alpha; break;
        case PEAK: n0 = 1 + alpha * A; n1 = -2 * c; n2 = 1 - alpha * A; d0 = 1 + alpha / A; d1 = -2 * c; d2 = 1 - alpha / A; break;
        case LOWSHELF: {
            const float r = 2 * sqrtf(A) * alpha;
            n0 = A * ((A + 1) - (A - 1) * c + r); n1 = 2 * A * ((A - 1) - (A + 1) * c); n2 = A * ((A + 1) - (A - 1) * c - r);
            d0 = (A + 1) + (A - 1) * c + r; d1 = -2 * ((A - 1) + (A + 1) * c); d2 = (A + 1) + (A - 1) * c - r;
            break;
        }
        default: {
            const float r = 2 * sqrtf(A) * alpha;
            n0 = A * ((A + 1) + (A - 1) * c + r); n1 = -2 * A * ((A - 1) + (A + 1) * c); n2 = A * ((A + 1) + (A - 1) * c - r);
            d0 = (A + 1) - (A - 1) * c + r; d1 = 2 * ((A - 1) - (A + 1) * c); d2 = (A + 1) - (A - 1) * c - r;
            break;
        }
        }
        b0 = n0 / d0; b1 = n1 / d0; b2 = n2 / d0; a1 = d1 / d0; a2 = d2 / d0;
    }
    inline float run(int ch, float x) {
        const float y = b0 * x + z1[ch];
        z1[ch] = b1 * x - a1 * y + z2[ch];
        z2[ch] = b2 * x - a2 * y;
        return y;
    }
    void reset() { z1[0] = z1[1] = z2[0] = z2[1] = 0; }
};

// Low cut, low shelf, mid peak, high shelf.
struct Eq {
    Biquad cut, low, mid, high;
    bool useCut = false, useLow = false, useMid = false, useHigh = false;
    void set(float cutHz, float lowDb, float lowHz, float midDb, float midHz, float midQ, float highDb, float highHz) {
        useCut = cutHz > 21; useLow = fabsf(lowDb) > 0.01f; useMid = fabsf(midDb) > 0.01f; useHigh = fabsf(highDb) > 0.01f;
        if (useCut) cut.set(Biquad::HIGHPASS, cutHz, 0.7071f);
        if (useLow) low.set(Biquad::LOWSHELF, lowHz, 0.7071f, lowDb);
        if (useMid) mid.set(Biquad::PEAK, midHz, midQ, midDb);
        if (useHigh) high.set(Biquad::HIGHSHELF, highHz, 0.7071f, highDb);
    }
    void run(float* l, float* r, int n) {
        for (int i = 0; i < n; i++) {
            float a = l[i], b = r[i];
            if (useCut) { a = cut.run(0, a); b = cut.run(1, b); }
            if (useLow) { a = low.run(0, a); b = low.run(1, b); }
            if (useMid) { a = mid.run(0, a); b = mid.run(1, b); }
            if (useHigh) { a = high.run(0, a); b = high.run(1, b); }
            l[i] = a; r[i] = b;
        }
    }
};

// Resonant state-variable filter (trapezoidal). The cutoff glides across a
// block, so automating it does not step.
struct Filter {
    float g = 0, k = 1, gWas = -1;
    float s1[2] = {0, 0}, s2[2] = {0, 0};
    int type = 0;     // 0 low-pass, 1 high-pass, 2 band-pass
    void run(float* l, float* r, int n, int kind, float hz, float resonance) {
        type = kind;
        const float target = tanf(kPi * clampf(hz, 20, 20000) / kRate);
        k = 2 - 1.96f * clampf(resonance, 0, 1);      // damping: 2 (none) .. 0.04 (near self-oscillation)
        if (gWas < 0) gWas = target;
        const float step = (target - gWas) / n;
        float gg = gWas;
        for (int i = 0; i < n; i++) {
            gg += step;
            const float a1 = 1 / (1 + gg * (gg + k)), a2 = gg * a1, a3 = gg * a2;
            for (int ch = 0; ch < 2; ch++) {
                float* x = ch ? r : l;
                const float v0 = x[i];
                const float v3 = v0 - s2[ch];
                const float v1 = a1 * s1[ch] + a2 * v3;
                const float v2 = s2[ch] + a2 * s1[ch] + a3 * v3;
                s1[ch] = 2 * v1 - s1[ch];
                s2[ch] = 2 * v2 - s2[ch];
                x[i] = type == 0 ? v2 : type == 1 ? v0 - k * v1 - v2 : v1 * k;
            }
        }
        gWas = target;
    }
};

// Saturation with a tone control after it.
struct Drive {
    Biquad tone;
    float toneHz = -1;
    static inline float shape(int type, float x, float step) {
        switch (type) {
        case 1: { const float y = x + 0.25f; const float t = y / (1 + fabsf(y)); return t - 0.2f; }  // tube: uneven
        case 2: return clampf(x, -1, 1);                                                             // hard clip
        case 3: return sinf(x);                                                                      // fold
        case 4: return roundf(clampf(x, -1, 1) / step) * step;                                       // crush
        default: { x = clampf(x, -3, 3); return x * (27 + x * x) / (27 + 9 * x * x); }              // soft
        }
    }
    void run(float* l, float* r, int n, float amountDb, int type, float hz, float outDb, float mix) {
        if (hz != toneHz) { toneHz = hz; tone.set(Biquad::LOWPASS, hz, 0.7071f); }
        const float pre = dbToGain(amountDb), post = dbToGain(outDb), dry = 1 - mix;
        const float step = 1.0f / (1 + 64 * (1 - amountDb / 36));
        for (int i = 0; i < n; i++) {
            const float a = tone.run(0, shape(type, l[i] * pre, step)) * post;
            const float b = tone.run(1, shape(type, r[i] * pre, step)) * post;
            l[i] = l[i] * dry + a * mix;
            r[i] = r[i] * dry + b * mix;
        }
    }
};

// Feed-forward compressor, stereo linked, 6 dB soft knee. The detector runs
// every sample; the gain is worked out every 16 and glides between.
struct Compressor {
    float env = 0;        // detector level, linear
    float gain = 1;
    float reduction = 0;  // last block's gain reduction, dB (positive)
    float gainFor(float level, float threshold, float slope, float knee) const {
        const float db = level > 1e-6f ? 20 * log10f(level) : -120;
        const float over = db - threshold;
        float cut;
        if (over <= -knee / 2) cut = 0;
        else if (over >= knee / 2) cut = slope * over;
        else { const float x = over + knee / 2; cut = slope * x * x / (2 * knee); }
        return cut;
    }
    // keyL/keyR: the signal the detector listens to instead (a sidechain), or null.
    void run(float* l, float* r, int n, float threshold, float ratio, float attackMs, float releaseMs, float makeupDb,
             const float* keyL = 0, const float* keyR = 0) {
        const float* dl = keyL ? keyL : l;
        const float* dr = keyR ? keyR : r;
        const float att = expf(-1 / (kRate * clampf(attackMs, 0.05f, 500) / 1000));
        const float rel = expf(-1 / (kRate * clampf(releaseMs, 5, 3000) / 1000));
        const float slope = 1 - 1 / clampf(ratio, 1, 50);
        const float makeup = dbToGain(makeupDb);
        float most = 0;
        for (int i = 0; i < n; i += 16) {
            const int m = n - i < 16 ? n - i : 16;
            for (int j = i; j < i + m; j++) {
                const float peak = fmaxf(fabsf(dl[j]), fabsf(dr[j]));
                env = peak > env ? att * env + (1 - att) * peak : rel * env + (1 - rel) * peak;
            }
            const float cut = gainFor(env, threshold, slope, 6);
            if (cut > most) most = cut;
            const float target = dbToGain(-cut) * makeup;
            const float step = (target - gain) / m;
            for (int j = i; j < i + m; j++) {
                gain += step;
                l[j] *= gain;
                r[j] *= gain;
            }
        }
        reduction = most;
    }
};

// A delay line read with linear interpolation.
template <int N>
struct Line {
    float buf[N];
    int at = 0;
    Line() { memset(buf, 0, sizeof buf); }
    inline void write(float x) { buf[at] = x; if (++at == N) at = 0; }
    // The sample written `delay` samples ago (fractional).
    inline float read(float delay) const {
        float pos = at - 1 - delay;
        while (pos < 0) pos += N;
        const int i = (int)pos;
        const float f = pos - i;
        const float a = buf[i], b = buf[i + 1 == N ? 0 : i + 1];
        return a + (b - a) * f;
    }
    inline float tap(int delay) const { int i = at - 1 - delay; while (i < 0) i += N; return buf[i]; }
    void clear() { memset(buf, 0, sizeof buf); }
};

// Two slow sine LFOs sweep a short delay per side: the e-piano study's chorus
// is rate 0.27 Hz, delay 15 ms, depth 2.8 ms, dry 0.83, wet 0.23.
struct Chorus {
    Line<2048> line[2];
    double phase[2] = {0, 0.73 * 0.5};   // cycles; the right side starts 0.73 pi later
    float sweep[2] = {0, 0};             // the LFO's value now; it glides to the next every 16 samples
    bool started = false;
    void run(float* l, float* r, int n, float rateHz, float depthMs, float delayMs, float wet, float dry) {
        const double rates[2] = { rateHz / kRate, rateHz * (0.293 / 0.270) / kRate };
        const float base = clampf(delayMs, 1, 30) * kRate / 1000, depth = clampf(depthMs, 0, 8) * kRate / 1000;
        if (!started) {
            started = true;
            for (int ch = 0; ch < 2; ch++) sweep[ch] = sinf((float)(2 * 3.14159265358979 * phase[ch]));
        }
        for (int i = 0; i < n; i += 16) {
            const int m = n - i < 16 ? n - i : 16;
            for (int ch = 0; ch < 2; ch++) {
                phase[ch] += rates[ch] * m;
                if (phase[ch] >= 1) phase[ch] -= 1;
                const float next = sinf((float)(2 * 3.14159265358979 * phase[ch]));
                const float step = (next - sweep[ch]) / m;
                float s = sweep[ch];
                float* x = ch ? r : l;
                for (int j = i; j < i + m; j++) {
                    s += step;
                    line[ch].write(x[j]);
                    x[j] = dry * x[j] + wet * line[ch].read(base + depth * s);
                }
                sweep[ch] = next;
            }
        }
    }
};

// Six all-pass stages swept by a sine, with feedback.
struct Phaser {
    float z[2][6] = {{0}}, fb[2] = {0, 0};
    double phase = 0;
    void run(float* l, float* r, int n, float rateHz, float depth, float feedback, float mix) {
        const float lo = 180, span = 1 + 5 * clampf(depth, 0, 1);    // octaves swept
        for (int i = 0; i < n; i += 16) {
            const int m = n - i < 16 ? n - i : 16;
            float coef[2];
            for (int ch = 0; ch < 2; ch++) {
                const float s = sinf((float)(2 * 3.14159265358979 * (phase + ch * 0.25)));
                const float hz = lo * powf(2.0f, span * (0.5f + 0.5f * s));
                const float t = tanf(kPi * clampf(hz, 20, 18000) / kRate);
                coef[ch] = (t - 1) / (t + 1);
            }
            phase += rateHz * m / kRate;
            if (phase >= 1) phase -= 1;
            for (int j = i; j < i + m; j++) {
                for (int ch = 0; ch < 2; ch++) {
                    float* x = ch ? r : l;
                    float y = x[j] + feedback * fb[ch];
                    for (int s = 0; s < 6; s++) {
                        const float out = coef[ch] * y + z[ch][s];
                        z[ch][s] = y - coef[ch] * out;
                        y = out;
                    }
                    fb[ch] = y;
                    x[j] = x[j] * (1 - mix * 0.5f) + y * mix * 0.5f;
                }
            }
        }
    }
};

// Tempo-synced echo, up to two seconds, with a darkening feedback path.
struct Delay {
    static const int N = 88200;
    Line<N> line[2];
    float time = -1;      // samples, gliding to the target so tempo changes do not click
    float lp[2] = {0, 0};
    void run(float* l, float* r, int n, float samples, float feedback, float mix, bool pingPong, float toneHz, float dry = 1) {
        samples = clampf(samples, 16, N - 4);
        if (time < 0) time = samples;
        const float damp = 1 - expf(-2 * kPi * clampf(toneHz, 200, 20000) / kRate);
        for (int i = 0; i < n; i++) {
            time += (samples - time) * 0.0005f;
            const float a = line[0].read(time), b = line[1].read(time);
            lp[0] += (a - lp[0]) * damp;
            lp[1] += (b - lp[1]) * damp;
            if (pingPong) {
                line[0].write((l[i] + r[i]) * 0.5f + lp[1] * feedback);
                line[1].write(lp[0] * feedback);
            } else {
                line[0].write(l[i] + lp[0] * feedback);
                line[1].write(r[i] + lp[1] * feedback);
            }
            l[i] = l[i] * dry + a * mix;
            r[i] = r[i] * dry + b * mix;
        }
    }
};

// Jon Dattorro's plate ("Effect Design, Part 1", JAES 1997), delays scaled
// from his 29,761 Hz to 44.1 kHz and by the size control.
struct Plate {
    static const int kMax = 10240;        // longest tank line at the largest size
    Line<9000> pre;
    Line<1024> in1, in2, in3, in4;
    Line<kMax> ap1, d1, ap2, d2, ap3, d3, ap4, d4;
    Biquad lowCut;
    float bandwidth = 0, damp1 = 0, damp2 = 0;
    double lfo = 0;
    float scale = 1;
    int len[12];
    float cutHz = -1;

    void setSize(float size) {
        scale = clampf(size, 0.5f, 1.5f) * (kRate / 29761.0f);
        static const int base[12] = { 142, 107, 379, 277, 672, 4453, 1800, 3720, 908, 4217, 2656, 3163 };
        for (int i = 0; i < 12; i++) len[i] = (int)(base[i] * (i < 4 ? kRate / 29761.0f : scale));
    }
    Plate() { setSize(1); }

    static inline float allpass(float x, float g, float out, float& write) { const float v = x - g * out; write = v; return out + g * v; }

    // input: the mono send; adds the stereo return, times level, into l and r.
    void run(const float* input, float* l, float* r, int n, float decay, float preMs, float dampHz, float cutHz2, float level) {
        if (cutHz2 != cutHz) { cutHz = cutHz2; lowCut.set(Biquad::HIGHPASS, cutHz, 0.7071f); }
        const float damping = expf(-2 * kPi * clampf(dampHz, 500, 20000) / kRate);
        const float g = clampf(decay, 0, 1) * 0.88f + 0.1f;
        const float preSamples = clampf(preMs, 0, 200) * kRate / 1000;
        const float excursion = 16 * scale;
        const float t = (float)(kRate / 29761.0f) * scale;
        for (int i = 0; i < n; i++) {
            pre.write(input[i]);
            float x = lowCut.run(0, pre.read(preSamples));
            bandwidth += (x - bandwidth) * 0.9995f;
            x = bandwidth;
            float w;
            x = allpass(x, 0.75f, in1.tap(len[0] - 1), w); in1.write(w);
            x = allpass(x, 0.75f, in2.tap(len[1] - 1), w); in2.write(w);
            x = allpass(x, 0.625f, in3.tap(len[2] - 1), w); in3.write(w);
            x = allpass(x, 0.625f, in4.tap(len[3] - 1), w); in4.write(w);

            lfo += 1.0 / kRate;
            if (lfo >= 1) lfo -= 1;
            const float m = sinf((float)(2 * 3.14159265358979 * lfo)) * excursion;

            // Left half of the tank, fed by the end of the right half.
            float a = x + g * d4.tap(len[11] - 1);
            a = allpass(a, -0.7f, ap1.read(len[4] - 1 + m), w); ap1.write(w);
            d1.write(a);
            float b = d1.tap(len[5] - 1);
            damp1 += (b - damp1) * (1 - damping);
            b = damp1 * g;
            b = allpass(b, 0.5f, ap2.tap(len[6] - 1), w); ap2.write(w);
            d2.write(b);

            // Right half, fed by the end of the left.
            float c = x + g * d2.tap(len[7] - 1);
            c = allpass(c, -0.7f, ap3.read(len[8] - 1 - m), w); ap3.write(w);
            d3.write(c);
            float d = d3.tap(len[9] - 1);
            damp2 += (d - damp2) * (1 - damping);
            d = damp2 * g;
            d = allpass(d, 0.5f, ap4.tap(len[10] - 1), w); ap4.write(w);
            d4.write(d);

            const float outL = d3.tap((int)(266 * t)) + d3.tap((int)(2974 * t)) - ap4.tap((int)(1913 * t)) + d4.tap((int)(1996 * t))
                             - d1.tap((int)(1990 * t)) - ap2.tap((int)(187 * t)) - d2.tap((int)(1066 * t));
            const float outR = d1.tap((int)(353 * t)) + d1.tap((int)(3627 * t)) - ap2.tap((int)(1228 * t)) + d2.tap((int)(2673 * t))
                             - d3.tap((int)(2111 * t)) - ap4.tap((int)(335 * t)) - d4.tap((int)(121 * t));
            l[i] += outL * 0.6f * level;
            r[i] += outR * 0.6f * level;
        }
    }
};

// The plate as an effect in a chain: the track's own reverb, or a return's.
struct Reverb {
    Plate plate;
    float size = -1;
    float mono[128], wetL[128], wetR[128];
    void run(float* l, float* r, int n, float decay, float sizeIn, float preMs, float dampHz, float cutHz, float wet, float dry) {
        if (sizeIn != size) { size = sizeIn; plate.setSize(sizeIn); }
        for (int at = 0; at < n; at += 128) {
            const int m = n - at < 128 ? n - at : 128;
            for (int i = 0; i < m; i++) { mono[i] = (l[at + i] + r[at + i]) * 0.5f; wetL[i] = wetR[i] = 0; }
            plate.run(mono, wetL, wetR, m, decay, preMs, dampHz, cutHz, 1);
            for (int i = 0; i < m; i++) { l[at + i] = l[at + i] * dry + wetL[i] * wet; r[at + i] = r[at + i] * dry + wetR[i] * wet; }
        }
    }
};

// Six bands, each a low cut (12 or 24 dB an octave), low shelf, bell, notch,
// high shelf or high cut (12 or 24), switched on or off.
struct ParametricEq {
    static const int kBands = 6;
    enum { LOWCUT, LOWCUT24, LOWSHELF, BELL, NOTCH, HIGHSHELF, HIGHCUT, HIGHCUT24 };
    Biquad band[kBands], second[kBands];
    bool use[kBands], steep[kBands];
    float was[kBands][5];
    ParametricEq() { for (int b = 0; b < kBands; b++) { use[b] = steep[b] = false; was[b][0] = -1; } }
    // p: per band on, type, freq, gain, q.
    void set(const float* p) {
        for (int b = 0; b < kBands; b++) {
            const float* x = p + b * 5;
            if (was[b][0] == x[0] && was[b][1] == x[1] && was[b][2] == x[2] && was[b][3] == x[3] && was[b][4] == x[4]) continue;
            for (int k = 0; k < 5; k++) was[b][k] = x[k];
            const int type = (int)x[1];
            const float hz = x[2], db = x[3], q = clampf(x[4], 0.1f, 18);
            steep[b] = false;
            use[b] = x[0] > 0.5f;
            if (!use[b]) continue;
            switch (type) {
            case LOWCUT: case LOWCUT24:
                band[b].set(Biquad::HIGHPASS, hz, q); steep[b] = type == LOWCUT24; if (steep[b]) second[b].set(Biquad::HIGHPASS, hz, q); break;
            case HIGHCUT: case HIGHCUT24:
                band[b].set(Biquad::LOWPASS, hz, q); steep[b] = type == HIGHCUT24; if (steep[b]) second[b].set(Biquad::LOWPASS, hz, q); break;
            case NOTCH: band[b].set(Biquad::NOTCH, hz, q); break;
            case LOWSHELF: use[b] = fabsf(db) > 0.01f; if (use[b]) band[b].set(Biquad::LOWSHELF, hz, q, db); break;
            case HIGHSHELF: use[b] = fabsf(db) > 0.01f; if (use[b]) band[b].set(Biquad::HIGHSHELF, hz, q, db); break;
            default: use[b] = fabsf(db) > 0.01f; if (use[b]) band[b].set(Biquad::PEAK, hz, q, db); break;
            }
        }
    }
    void run(float* l, float* r, int n) {
        for (int b = 0; b < kBands; b++) {
            if (!use[b]) continue;
            Biquad& f = band[b];
            for (int i = 0; i < n; i++) { l[i] = f.run(0, l[i]); r[i] = f.run(1, r[i]); }
            if (steep[b]) { Biquad& g = second[b]; for (int i = 0; i < n; i++) { l[i] = g.run(0, l[i]); r[i] = g.run(1, r[i]); } }
        }
    }
};

// Gain, stereo width (0 mono .. 2 extra wide), phase invert per side, and
// bass kept in the middle below a frequency.
struct Utility {
    Biquad split;
    float splitHz = -1;
    void run(float* l, float* r, int n, float gainDb, float width, int invert, float monoBelowHz) {
        const float g = dbToGain(gainDb);
        const float gl = invert & 1 ? -g : g, gr = invert & 2 ? -g : g;
        const bool lowMono = monoBelowHz > 21;
        if (lowMono && monoBelowHz != splitHz) { splitHz = monoBelowHz; split.set(Biquad::LOWPASS, monoBelowHz, 0.7071f); }
        for (int i = 0; i < n; i++) {
            const float a = l[i] * gl, b = r[i] * gr;
            const float mid = (a + b) * 0.5f;
            float side = (a - b) * 0.5f;
            if (lowMono) side -= split.run(0, side);
            side *= width;
            l[i] = mid + side;
            r[i] = mid - side;
        }
    }
};

// Look-ahead peak limiter: never lets a sample past the ceiling, and ramps
// its gain down over the look-ahead so it does not crackle.
struct Limiter {
    static const int W = 64;              // 1.45 ms of look-ahead
    float delayL[W], delayR[W], want[W + 1], held[W];
    int at = 0, wantAt = 0, heldAt = 0;
    float heldSum = W, gain = 1;
    float reduction = 0;                  // dB, most in the last block
    Limiter() {
        memset(delayL, 0, sizeof delayL); memset(delayR, 0, sizeof delayR);
        for (int i = 0; i <= W; i++) want[i] = 1;
        for (int i = 0; i < W; i++) held[i] = 1;
    }
    void run(float* l, float* r, int n, float ceilingDb, float releaseMs) {
        const float ceiling = dbToGain(ceilingDb);
        const float rel = 1 - expf(-1 / (kRate * clampf(releaseMs, 5, 2000) / 1000));
        float least = 1;
        for (int i = 0; i < n; i++) {
            const float peak = fmaxf(fabsf(l[i]), fabsf(r[i]));
            want[wantAt] = peak > ceiling ? ceiling / peak : 1;
            if (++wantAt > W) wantAt = 0;
            float lowest = 1;
            for (int j = 0; j <= W; j++) if (want[j] < lowest) lowest = want[j];
            heldSum += lowest - held[heldAt];
            held[heldAt] = lowest;
            if (++heldAt == W) heldAt = 0;
            const float smooth = heldSum / W;
            gain = smooth < gain ? smooth : gain + (smooth - gain) * rel;
            const float a = delayL[at], b = delayR[at];
            delayL[at] = l[i]; delayR[at] = r[i];
            if (++at == W) at = 0;
            l[i] = clampf(a * gain, -ceiling, ceiling);
            r[i] = clampf(b * gain, -ceiling, ceiling);
            if (gain < least) least = gain;
        }
        reduction = -20 * log10f(least);
    }
};

// Loudness as ITU-R BS.1770 / EBU R128 measure it: K-weighted, momentary
// (400 ms), short-term (3 s) and gated integrated since the last reset.
struct Loudness {
    Biquad shelf, high;
    double block = 0;          // energy in the current 100 ms
    int blockFill = 0;
    double ring[30];           // last 3 s, in 100 ms blocks
    int ringAt = 0, ringCount = 0;
    double histEnergy[900];    // integrated: 400 ms blocks binned by loudness, 0.1 LU from -70
    int histCount[900];
    float momentary = -120, shortTerm = -120;
    // The K filter by Brecht De Man's bilinear derivation, which gives back
    // BS.1770's published 48 kHz coefficients to 11 digits (the cookbook
    // shelf with the same constants is 0.26 dB off at 1 kHz).
    Loudness() {
        double K = tan(3.14159265358979 * 1681.974450955533 / kRate), Q = 0.7071752369554196;
        const double Vh = pow(10.0, 3.999843853973347 / 20), Vb = pow(Vh, 0.4996667741545416);
        double a0 = 1 + K / Q + K * K;
        shelf.b0 = (float)((Vh + Vb * K / Q + K * K) / a0); shelf.b1 = (float)(2 * (K * K - Vh) / a0);
        shelf.b2 = (float)((Vh - Vb * K / Q + K * K) / a0); shelf.a1 = (float)(2 * (K * K - 1) / a0); shelf.a2 = (float)((1 - K / Q + K * K) / a0);
        K = tan(3.14159265358979 * 38.13547087602444 / kRate); Q = 0.5003270373238773;
        a0 = 1 + K / Q + K * K;
        high.b0 = 1; high.b1 = -2; high.b2 = 1; high.a1 = (float)(2 * (K * K - 1) / a0); high.a2 = (float)((1 - K / Q + K * K) / a0);
        reset();
    }
    void reset() {
        memset(ring, 0, sizeof ring); memset(histEnergy, 0, sizeof histEnergy); memset(histCount, 0, sizeof histCount);
        ringAt = ringCount = 0; block = 0; blockFill = 0; momentary = shortTerm = -120;
    }
    static float lufs(double energy) { return energy > 1e-12 ? (float)(-0.691 + 10 * log10(energy)) : -120; }
    void run(const float* l, const float* r, int n) {
        for (int i = 0; i < n; i++) {
            const float a = high.run(0, shelf.run(0, l[i])), b = high.run(1, shelf.run(1, r[i]));
            block += (double)a * a + (double)b * b;
            if (++blockFill == 4410) {
                ring[ringAt] = block / 4410;
                ringAt = (ringAt + 1) % 30;
                if (ringCount < 30) ringCount++;
                block = 0; blockFill = 0;
                double m = 0, s = 0;
                const int mm = ringCount < 4 ? ringCount : 4;
                for (int k = 1; k <= ringCount; k++) {
                    const double e = ring[(ringAt - k + 30) % 30];
                    if (k <= mm) m += e;
                    s += e;
                }
                momentary = lufs(m / mm);
                shortTerm = lufs(s / ringCount);
                if (ringCount >= 4) {
                    const float level = momentary;
                    if (level > -70) {
                        int bin = (int)((level + 70) * 10);
                        if (bin > 899) bin = 899;
                        histEnergy[bin] += m / mm;
                        histCount[bin]++;
                    }
                }
            }
        }
    }
    float integrated() const {
        double sum = 0; long count = 0;
        for (int b = 0; b < 900; b++) { sum += histEnergy[b]; count += histCount[b]; }
        if (!count) return -120;
        const float gate = lufs(sum / count) - 10;
        sum = 0; count = 0;
        for (int b = 0; b < 900; b++) if (-70 + b * 0.1f + 0.05f >= gate) { sum += histEnergy[b]; count += histCount[b]; }
        return count ? lufs(sum / count) : -120;
    }
};

}
