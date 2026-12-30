// Checks the modular rack and the effects of fx_more.h: tuning, notes that
// end, patches put together at random, the convolution against a plain one,
// pitch correction, the master's own effects, and speed.
#include "../src/fx_more.h"
#include "../src/rack.h"
#include <chrono>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <vector>

extern "C" {
void mm_note_on(int, int, int); void mm_note_off(int, int); void mm_panic(); float mm_render(int); float* mm_left(); float* mm_right();
void mm_track_kind(int, int); void mm_param(int, int, float); void mm_master(int, float); void mm_volume(float); int mm_track_voices(int);
void mm_fx_type(int, int, int); int mm_mix_count(); int mm_fx_type_count(); const char* mm_fx_name(int);
int mm_fx_param_count(int); const char* mm_fx_param_key(int, int);
float* mm_rack_buffer(); void mm_rack_load(int, int); float* mm_input_buffer(); void mm_input(int, int); void mm_hold(int, int); int mm_latency();
}

static int failures = 0;
static void check(bool ok, const char* what) { printf("%s %s\n", ok ? "  ok  " : "  FAIL", what); if (!ok) failures++; }
static char text[300];

struct Patch {
    std::vector<int> types; std::vector<std::vector<float> > values; std::vector<int> cables;
    int add(int type) {
        types.push_back(type);
        std::vector<float> v(rack::kParams, 0);
        for (int i = 0; i < rack::info(type).params; i++) v[i] = rack::info(type).p[i].def;
        values.push_back(v);
        return (int)types.size() - 1;
    }
    Patch& set(int m, const char* key, float v) {
        for (int i = 0; i < rack::info(types[m]).params; i++) if (!strcmp(rack::info(types[m]).p[i].key, key)) { values[m][i] = v; return *this; }
        printf("no %s\n", key); exit(2);
    }
    Patch& wire(int from, int out, int to, int in) { cables.push_back(from); cables.push_back(out); cables.push_back(to); cables.push_back(in); return *this; }
    void write(float* d) const {
        *d++ = (float)types.size(); *d++ = (float)(cables.size() / 4);
        for (size_t m = 0; m < types.size(); m++) { *d++ = (float)types[m]; for (int k = 0; k < rack::kParams; k++) *d++ = values[m][k]; }
        for (size_t c = 0; c < cables.size(); c++) *d++ = (float)cables[c];
    }
};
static float buffer[rack::kPatchFloats];

static void play(rack::Rack& r, std::vector<float>& out, double seconds, std::vector<float>* right = 0) {
    for (int left = (int)(seconds * 44100); left > 0; left -= 128) {
        float l[128] = {0}, q[128] = {0};
        const int n = left < 128 ? left : 128;
        r.render(l, q, n);
        out.insert(out.end(), l, l + n);
        if (right) right->insert(right->end(), q, q + n);
    }
}
static float peakOf(const std::vector<float>& x, size_t from = 0) { float p = 0; for (size_t i = from; i < x.size(); i++) { if (!(fabsf(x[i]) < 1e6f)) return 1e9f; p = fmaxf(p, fabsf(x[i])); } return p; }
static float rmsOf(const std::vector<float>& x, size_t from, size_t to) { double e = 0; for (size_t i = from; i < to; i++) e += (double)x[i] * x[i]; return (float)sqrt(e / (to - from)); }
// The strongest frequency near a guess, by trying them.
static double pitchOf(const std::vector<float>& x, size_t from, double guess) {
    const int n = 32768;
    double best = 0, at = 0;
    for (double c = -60; c <= 60; c += 0.5) {
        const double w = 2 * 3.14159265358979 * guess * pow(2, c / 1200) / 44100;
        double re = 0, im = 0;
        for (int i = 0; i < n; i += 1) { const double h = 0.5 - 0.5 * cos(2 * 3.14159265358979 * i / n); re += x[from + i] * h * cos(w * i); im += x[from + i] * h * sin(w * i); }
        const double m = re * re + im * im;
        if (m > best) { best = m; at = c; }
    }
    return at;      // cents from the guess
}

int main() {
    using namespace rack;
    printf("Tuning\n");
    {
        const int kinds[] = { OSC, WAVE, CHIP, PLUCK, OP };
        for (int kind : kinds) for (int note = 45; note <= 81; note += 36) {
            Patch p; const int src = p.add(kind), out = p.add(OUT);
            p.wire(src, 0, out, 0);
            if (kind == PLUCK) p.set(src, "decay", 15);
            Rack r; p.write(buffer); r.load(buffer);
            r.noteOn(note, 100);
            std::vector<float> x; play(r, x, 1.2);
            const double cents = pitchOf(x, 8000, 440 * pow(2, (note - 69) / 12.0));
            snprintf(text, sizeof text, "%s plays note %d %+.1f cents off", info(kind).name, note, cents);
            check(fabs(cents) <= 3, text);
        }
    }

    printf("Notes\n");
    {
        Patch p; const int osc = p.add(OSC), flt = p.add(FILTER), env = p.add(ENV), amp = p.add(AMP), out = p.add(OUT);
        p.wire(osc, 0, flt, 0).wire(flt, 0, amp, 0).wire(env, 0, amp, 1).wire(env, 0, flt, 1).wire(amp, 0, out, 0).set(env, "release", 100);
        Rack r; p.write(buffer); r.load(buffer);
        const int chord[] = { 48, 52, 55, 60 };
        for (int n : chord) r.noteOn(n, 100);
        check(r.activeVoices() == 4, "a chord is one voice a note");
        std::vector<float> x; play(r, x, 0.5);
        for (int n : chord) r.noteOff(n);
        play(r, x, 0.6);
        check(r.activeVoices() == 0, "let go, they all end");
        check(peakOf(x) > 0.05f && peakOf(x) < 2, "and were heard");
        for (int i = 0; i < 40; i++) r.noteOn(30 + i, 90);
        play(r, x, 0.1);
        check(r.activeVoices() == kVoices && peakOf(x) < 10, "forty notes make sixteen voices");
        r.sustain(true); r.allNotesOff(); play(r, x, 1);
        check(r.activeVoices() == 0, "all notes off lets go of the pedal too");
        // Settings change under a held note without starting it over.
        r.panic(); r.noteOn(60, 100); x.clear(); play(r, x, 0.3);
        p.set(flt, "cutoff", 500); p.write(buffer); r.load(buffer); play(r, x, 0.3);
        check(r.activeVoices() == 1 && rmsOf(x, 20000, 26000) > 0.005f, "a turned knob keeps the note");
        const int lfo = p.add(LFO); p.wire(lfo, 0, flt, 2); p.write(buffer); r.load(buffer); x.clear(); play(r, x, 0.3);
        check(r.activeVoices() == 1 && rmsOf(x, 6000, 13000) > 0.005f, "and so does a new cable");
        r.setMono(true); r.panic(); r.noteOn(60, 100); r.noteOn(64, 100); play(r, x, 0.1);
        check(r.activeVoices() == 1, "mono is one voice");
        r.noteOff(64); r.noteOff(60); play(r, x, 1);
        check(r.activeVoices() == 0, "that ends");
        // No envelope at all: the key is the envelope.
        Patch q; const int o2 = q.add(OSC), out2 = q.add(OUT); q.wire(o2, 0, out2, 0);
        Rack r2; q.write(buffer); r2.load(buffer); r2.noteOn(60, 100); x.clear(); play(r2, x, 0.2); r2.noteOff(60); play(r2, x, 0.2);
        check(r2.activeVoices() == 0, "a patch without an envelope stops with its key");
    }

    printf("Feedback\n");
    {
        // An operator into itself through a delay and a shaper.
        Patch p; const int op = p.add(OP), dl = p.add(DELAY), sh = p.add(SHAPER), out = p.add(OUT);
        p.wire(op, 0, dl, 0).wire(dl, 0, sh, 0).wire(sh, 0, op, 1).wire(sh, 0, out, 0).set(dl, "feedback", 0.98f).set(sh, "drive", 36).set(op, "index", 12);
        Rack r; p.write(buffer); r.load(buffer); r.noteOn(40, 127); r.noteOn(52, 127);
        std::vector<float> x; play(r, x, 2);
        snprintf(text, sizeof text, "a loop of cables sounds and stays in bounds (peak %.2f)", peakOf(x));
        check(peakOf(x) > 0.01f && peakOf(x) < 9, text);
    }

    printf("Patches put together at random\n");
    {
        srand(7);
        int bad = 0, silent = 0; float loudest = 0;
        const int count = 400;
        for (int i = 0; i < count; i++) {
            Patch p;
            const int modules = 3 + rand() % 18;
            for (int m = 0; m < modules; m++) {
                const int t = 1 + rand() % (TYPES - 1);
                const int at = p.add(t);
                for (int k = 0; k < info(t).params; k++) if (rand() % 2) {
                    const Param& f = info(t).p[k];
                    const float u = rand() % 5 == 0 ? (float)(rand() % 2) : rand() / (float)RAND_MAX;
                    p.values[at][k] = f.step ? roundf(f.min + u * (f.max - f.min)) : f.min + u * (f.max - f.min);
                }
            }
            const int out = p.add(OUT);
            for (int c = 0; c < modules * 2; c++) {
                const int a = rand() % modules, b = rand() % 4 ? rand() % modules : out;
                if (!info(p.types[a]).outs || !info(p.types[b]).ins) continue;
                p.wire(a, rand() % info(p.types[a]).outs, b, rand() % info(p.types[b]).ins);
            }
            Rack r; p.write(buffer); r.load(buffer);
            std::vector<float> x, y;
            for (int n = 0; n < 4; n++) r.noteOn(24 + rand() % 80, 1 + rand() % 127);
            r.pitchBend(rand() % 16384 - 8192); r.modWheel(rand() % 128);
            play(r, x, 0.25, &y);
            const float top = fmaxf(peakOf(x), peakOf(y));
            if (top > 200) bad++;
            if (top < 1e-5f) silent++;
            loudest = fmaxf(loudest, top);
            float l[128], q[128], knobs[4] = {0, 0.5f, 1, 0.2f};
            Rack e; e.load(buffer);
            for (int b = 0; b < 40; b++) { for (int k = 0; k < 128; k++) { l[k] = sinf(b * 128 + k) * 0.8f; q[k] = (rand() % 200 - 100) / 100.0f; } e.process(l, q, 128, knobs, 1); for (int k = 0; k < 128; k++) if (!(fabsf(l[k]) < 200) || !(fabsf(q[k]) < 200)) { bad++; k = 128; b = 40; } }
        }
        snprintf(text, sizeof text, "%d patches, none unbounded (loudest %.1f, %d silent)", count, loudest, silent);
        check(!bad, text);
    }

    printf("New effects at their extremes\n");
    mm_volume(1); mm_master(7, 0);
    mm_track_kind(3, 2);         // a sampler with nothing in it, so only the input is heard
    const int P = mm_mix_count();
    for (int type = 11; type < mm_fx_type_count(); type++) {
        if (!strcmp(mm_fx_name(type), "rack")) continue;
        // Its own settings, then each pushed far down and far up.
        float worst = 0, plain = 0; bool finite = true;
        for (int round = 0; round < 3; round++) {
            mm_fx_type(3, 0, 0); mm_fx_type(3, 0, type); mm_param(3, P, 1);
            for (int k = 1; k < mm_fx_param_count(type); k++) if (round) {
                const char* key = mm_fx_param_key(type, k);
                float v = round == 1 ? 0 : 1;
                if (strstr(key, "hreshold")) v = round == 1 ? -60 : 0;
                else if (strstr(key, "cut") || !strncmp(key, "freq", 4) || strstr(key, "Freq") || !strcmp(key, "tone")) v = round == 1 ? 20 : 20000;
                else if (strstr(key, "Gain") || strstr(key, "range") || !strcmp(key, "drive")) v = round == 1 ? 0 : 18;
                else if (!strcmp(key, "attack") && type != 20) v = round == 1 ? 0.1f : 100;
                else if (!strcmp(key, "size")) v = round == 1 ? 10 : 800;
                else if (!strcmp(key, "sample") || !strcmp(key, "sidechain")) v = 0;
                else if (!strcmp(key, "bits")) v = round == 1 ? 1 : 16;
                else if (!strcmp(key, "ratio")) v = round == 1 ? 1 : 20;
                else if (!strcmp(key, "density")) v = round == 1 ? 1 : 60;
                else if (!strcmp(key, "spray")) v = round == 1 ? 0 : 1500;
                else if (!strcmp(key, "length")) v = round == 1 ? 0.1f : 1;
                else if (!strcmp(key, "feedback")) v = round == 1 ? 0 : 0.95f;
                else if (!strcmp(key, "ceiling")) v = round == 1 ? -24 : 0;
                mm_param(3, P + k, v);
            }
            double ein = 0, eout = 0;
            for (int b = 0; b < 1400; b++) {
                for (int i = 0; i < 128; i++) {
                    const int t = b * 128 + i;
                    const float x = 0.4f * sinf(2 * 3.14159265f * 196 * t / 44100) + (t % 11025 < 2000 ? 0.4f * ((rand() % 2000) / 1000.0f - 1) : 0);
                    mm_input_buffer()[i] = x; mm_input_buffer()[128 + i] = x * 0.8f; ein += x * x;
                }
                mm_input(3, 128); mm_render(128);
                for (int i = 0; i < 128; i++) { const float a = mm_left()[i], c = mm_right()[i]; if (!(fabsf(a) < 1e5f) || !(fabsf(c) < 1e5f)) finite = false; worst = fmaxf(worst, fmaxf(fabsf(a), fabsf(c))); eout += a * a; }
            }
            if (!round) plain = (float)(10 * log10(eout / ein + 1e-12));
        }
        snprintf(text, sizeof text, "%-10s as it comes %+.1f dB, peak %.2f at its extremes", mm_fx_name(type), plain, worst);
        check(finite && worst < 40 && plain > -14 && plain < 7, text);
    }
    mm_fx_type(3, 0, 0);

    printf("Convolution\n");
    {
        // A recording of a space against adding it up by hand.
        const int frames = 9000, total = 14000;
        float* data = smp::allocate(900, frames, 2);
        for (int i = 0; i < frames * 2; i++) data[i] = ((rand() % 2000) / 1000.0f - 1) * expf(-(i % frames) / 2500.0f);
        fx::Convolver* c = new fx::Convolver();
        std::vector<float> in(total), l(total), r(total);
        for (int i = 0; i < 3000; i++) in[i] = (rand() % 2000) / 1000.0f - 1;
        l = in; r = in;
        for (int at = 0; at < total;) { int n = 1 + rand() % 128; if (n > total - at) n = total - at; c->run(&l[at], &r[at], n, 6, 900, 1, 0, 10, 22000, 1, 0); at += n; }
        double e = 0, d = 0; fx::Biquad cut, top; cut.set(fx::Biquad::HIGHPASS, 10, 0.7071f); top.set(fx::Biquad::LOWPASS, 22000, 0.7071f);
        std::vector<float> x(total); for (int i = 0; i < total; i++) x[i] = top.run(0, cut.run(0, in[i]));
        double energy = 0; for (int i = 0; i < frames * 2; i++) energy += data[i] * data[i];
        const double scale = 1 / sqrt(energy / 2);
        for (int i = 128; i < total; i += 7) {
            double y = 0;
            for (int k = 0; k < frames && k <= i - 128; k++) y += x[i - 128 - k] * data[k] * fminf(1, (frames - k) / (frames * 0.2f + 1));
            y *= scale; e += (y - l[i]) * (y - l[i]); d += y * y;
        }
        snprintf(text, sizeof text, "matches a plain convolution, %.0f dB down", 10 * log10(e / d + 1e-20));
        check(e < d * 1e-6, text);
        delete c; smp::release(900);
        const auto t0 = std::chrono::steady_clock::now();
        fx::Convolver* big = new fx::Convolver();
        std::vector<float> a(128), b(128); double slowest = 0;
        for (int i = 0; i < 3445; i++) { const auto s = std::chrono::steady_clock::now(); for (int k = 0; k < 128; k++) a[k] = b[k] = in[(i * 128 + k) % 3000]; big->run(&a[0], &b[0], 128, 3, -1, 1, 0, 20, 20000, 1, 0); if (i > 2) slowest = fmax(slowest, std::chrono::duration<double>(std::chrono::steady_clock::now() - s).count()); }
        const double took = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
        snprintf(text, sizeof text, "a cathedral runs %.0fx real time, its slowest block %.2f ms", 10 / took, slowest * 1000);
        check(took < 1.5, text);
        delete big;
    }

    printf("Pitch correction\n");
    {
        fx::Tuner* t = new fx::Tuner();
        std::vector<float> l(66150), r;
        for (size_t i = 0; i < l.size(); i++) { float x = 0; for (int h = 1; h < 9; h++) x += sinf(2 * 3.14159265f * h * 226.0f * i / 44100) / h; l[i] = 0.2f * x; }
        r = l;
        for (size_t at = 0; at + 128 <= l.size(); at += 128) t->run(&l[at], &r[at], 128, 0, 1, 10, 1, 0);
        double cents = pitchOf(l, 22050, 220);
        snprintf(text, sizeof text, "a flat A at 226 Hz comes out %+.1f cents from 220", cents);
        check(fabs(cents) < 4, text);
        delete t;
    }

    printf("The master's own effects, and holding tracks back\n");
    {
        mm_panic();
        const int utility = 10;
        double before = 0, after = 0;
        for (int round = 0; round < 2; round++) {
            if (round) { mm_fx_type(64, 0, utility); mm_param(64, P, 1); mm_param(64, P + 1, -6); }
            double e = 0;
            for (int b = 0; b < 200; b++) { for (int i = 0; i < 256; i++) mm_input_buffer()[i] = 0.3f * sinf((b * 128 + i % 128) * 0.05f); mm_input(3, 128); mm_render(128); if (b > 50) for (int i = 0; i < 128; i++) e += mm_left()[i] * mm_left()[i]; }
            (round ? after : before) = e;
        }
        snprintf(text, sizeof text, "a utility on the master turns it down %.2f dB", 10 * log10(before / after));
        check(fabs(10 * log10(before / after) - 6) < 0.05, text);
        mm_fx_type(64, 0, 0);
        int at[2] = {-1, -1};
        for (int round = 0; round < 2; round++) {
            mm_hold(3, round ? 500 : 0);
            for (int b = 0; b < 40; b++) mm_render(128);
            for (int b = 0; b < 20; b++) {
                memset(mm_input_buffer(), 0, 256 * sizeof(float));
                if (b == 0) mm_input_buffer()[0] = mm_input_buffer()[128] = 0.5f;
                mm_input(3, 128); mm_render(128);
                for (int i = 0; i < 128; i++) if (at[round] < 0 && fabsf(mm_left()[i]) > 0.1f) at[round] = b * 128 + i;
            }
        }
        snprintf(text, sizeof text, "a track held back 500 samples is %d late", at[1] - at[0]);
        check(at[1] - at[0] == 500, text);
        mm_hold(3, 0);
    }

    printf("Speed\n");
    {
        Patch p; const int keys = p.add(KEYS), a = p.add(OSC), b = p.add(OSC), w = p.add(WAVE), mix = p.add(MIX), flt = p.add(FILTER), e1 = p.add(ENV), e2 = p.add(ENV), lfo = p.add(LFO), amp = p.add(AMP), out = p.add(OUT);
        p.wire(keys, 0, a, 0).wire(a, 0, mix, 0).wire(b, 0, mix, 1).wire(w, 0, mix, 2).wire(mix, 0, flt, 0).wire(e1, 0, flt, 1).wire(lfo, 0, flt, 2).wire(flt, 0, amp, 0).wire(e2, 0, amp, 1).wire(amp, 0, out, 0).set(flt, "type", 2).set(b, "unison", 3);
        Rack r; p.write(buffer); r.load(buffer);
        for (int i = 0; i < 16; i++) r.noteOn(36 + i * 3, 100);
        std::vector<float> x;
        const auto t0 = std::chrono::steady_clock::now();
        play(r, x, 10);
        const double took = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
        snprintf(text, sizeof text, "sixteen notes of an eleven-module patch run %.0fx real time", 10 / took);
        check(10 / took > 8, text);
    }
    printf(failures ? "%d failed\n" : "PASS\n", failures);
    return failures ? 1 : 0;
}
