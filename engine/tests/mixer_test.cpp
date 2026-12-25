// Checks the mixer: drum levels, every effect at its extremes, the limiter's
// ceiling, the loudness meter against EBU's reference, and how fast a busy
// song renders. Prints one line per check and exits non-zero on a failure.
#include "../src/fx.h"
#include <chrono>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <stdint.h>

extern "C" {
uint8_t* mm_patch_buffer(); void mm_load_patch(int); void mm_note_on(int, int, int); void mm_note_off(int, int);
void mm_panic(); float mm_render(int); float* mm_left(); float* mm_right(); float* mm_meters(); void mm_meters_reset();
void mm_track_kind(int, int); void mm_param(int, int, float); void mm_master(int, float); void mm_tempo(float);
int mm_param_count(); const char* mm_param_key(int); float mm_param_default(int);
int mm_drum_param_count(int); const char* mm_drum_param_name(int, int); void mm_volume(float);
void mm_fx_type(int, int, int); int mm_mix_count(); int mm_fx_slot_params(); void mm_output(int, int); void mm_send(int, int, int, int);
const char* mm_fx_name(int); int mm_fx_param_count(int); const char* mm_fx_param_key(int, int); float mm_fx_param_default(int, int);
float* mm_input_buffer(); void mm_input(int, int);
}

// A setting in effect slot `slot`, by its key in that slot's effect type.
static void slotSet(int t, int slot, int type, const char* key, float v) {
    for (int i = 0; i < mm_fx_param_count(type); i++)
        if (!strcmp(mm_fx_param_key(type, i), key)) { mm_param(t, mm_mix_count() + slot * mm_fx_slot_params() + i, v); return; }
    printf("no %s parameter %s\n", mm_fx_name(type), key);
    exit(2);
}
static float rms(const float* x, int n) { double e = 0; for (int i = 0; i < n; i++) e += (double)x[i] * x[i]; return (float)sqrt(e / n); }

static int failures = 0;
static void check(bool ok, const char* what) {
    printf("%s %s\n", ok ? "  ok  " : "  FAIL", what);
    if (!ok) failures++;
}
static int param(const char* key) {
    for (int i = 0; i < mm_param_count(); i++) if (!strcmp(mm_param_key(i), key)) return i;
    printf("no parameter %s\n", key);
    exit(2);
}
static void set(int t, const char* key, float v) { mm_param(t, param(key), v); }

// Renders seconds of audio; returns the peak, and whether every sample was finite.
static float render(double seconds, bool* finite) {
    float peak = 0;
    long n = (long)(seconds * 44100);
    while (n > 0) {
        const int f = n > 128 ? 128 : (int)n;
        mm_render(f);
        const float* l = mm_left();
        const float* r = mm_right();
        for (int i = 0; i < f; i++) {
            if (!(fabsf(l[i]) < 1e6f) || !(fabsf(r[i]) < 1e6f)) *finite = false;
            if (fabsf(l[i]) > peak) peak = fabsf(l[i]);
            if (fabsf(r[i]) > peak) peak = fabsf(r[i]);
        }
        n -= f;
    }
    return peak;
}

static void resetTrack(int t) {
    for (int i = 0; i < mm_param_count(); i++) mm_param(t, i, mm_param_default(i));
}

int main(int argc, char** argv) {
    const char* dir = argc > 1 ? argv[1] : "banks";
    char path[512];
    snprintf(path, sizeof path, "%s/FM-1_factory_bank1.syx", dir);
    static unsigned char bank[4104];
    FILE* f = fopen(path, "rb");
    if (!f || fread(bank, 1, 4104, f) != 4104) { printf("cannot read %s\n", path); return 2; }
    fclose(f);
    mm_volume(1);

    // 1. Drums: every part sounds, none too hot, none buried.
    printf("Drums (peak per part at full velocity, limiter off)\n");
    mm_master(7, 0);
    mm_track_kind(1, 1);
    const int notes[] = { 36, 38, 41, 45, 48, 37, 39, 56, 49, 46, 42 };
    const char* names[] = { "kick", "snare", "low tom", "mid tom", "high tom", "rim", "clap", "cowbell", "cymbal", "open hat", "closed hat" };
    float loudest = 0, quietest = 1;
    for (int k = 0; k < 11; k++) {
        bool finite = true;
        mm_note_on(1, notes[k], 127);
        const float peak = render(1.5, &finite);
        printf("    %-10s %6.1f dBFS\n", names[k], 20 * log10f(peak + 1e-9f));
        if (peak > loudest) loudest = peak;
        if (peak < quietest) quietest = peak;
        check(finite, names[k]);
        render(1, &finite);
    }
    check(loudest < 0.9f, "no drum clips at full velocity");
    check(quietest > 0.01f, "every drum is audible (above -40 dBFS)");

    // 2. Each effect at its extremes, on a held chord: finite, bounded.
    printf("Effects at their extremes\n");
    memcpy(mm_patch_buffer(), bank + 6, 128);
    mm_load_patch(0);
    struct Case { const char* name; const char* keys[8]; float values[8]; };
    const Case cases[] = {
        { "EQ, all bands +15 dB", { "eq.on", "eq.low", "eq.mid", "eq.high", "eq.lowcut" }, { 1, 15, 15, 15, 1000 } },
        { "filter, full resonance low-pass", { "filter.on", "filter.type", "filter.cutoff", "filter.resonance" }, { 1, 0, 300, 1 } },
        { "filter, full resonance band-pass", { "filter.on", "filter.type", "filter.cutoff", "filter.resonance" }, { 1, 2, 5000, 1 } },
        { "drive, 36 dB fold", { "drive.on", "drive.amount", "drive.type", "drive.output" }, { 1, 36, 3, 0 } },
        { "drive, crush", { "drive.on", "drive.amount", "drive.type" }, { 1, 30, 4 } },
        { "compressor, 20:1 at -48 dB, +24 makeup", { "comp.on", "comp.threshold", "comp.ratio", "comp.makeup", "comp.attack" }, { 1, -48, 20, 24, 0.1f } },
        { "chorus, deepest", { "chorus.on", "chorus.depth", "chorus.delay", "chorus.rate", "chorus.wet" }, { 1, 8, 30, 5, 1 } },
        { "phaser, most feedback", { "phaser.on", "phaser.feedback", "phaser.depth", "phaser.rate", "phaser.mix" }, { 1, 0.95f, 1, 5, 1 } },
        { "delay, 0.95 feedback ping-pong", { "delay.on", "delay.feedback", "delay.time", "delay.pingpong", "delay.mix" }, { 1, 0.95f, 0.25f, 1, 1 } },
        { "reverb send full", { "reverb" }, { 1 } },
    };
    mm_master(7, 0);
    for (const Case& c : cases) {
        resetTrack(0);
        for (int k = 0; k < 8 && c.keys[k]; k++) set(0, c.keys[k], c.values[k]);
        bool finite = true;
        const int chord[] = { 48, 55, 60, 64, 67 };
        for (int n : chord) mm_note_on(0, n, 127);
        float peak = render(2, &finite);
        for (int n : chord) mm_note_off(0, n);
        peak = fmaxf(peak, render(3, &finite));
        char what[200];
        snprintf(what, sizeof what, "%s (peak %.1f dBFS)", c.name, 20 * log10f(peak + 1e-9f));
        check(finite && peak < 30, what);
        mm_panic();
        render(4, &finite);
    }
    resetTrack(0);

    // 2b. The newer effects, in slots after the classic chain, at their extremes.
    printf("Effects in any slot\n");
    {
        enum { PEQ = 8, REVERB = 9, UTILITY = 10, COMP = 4, DELAY = 7 };
        struct Slotted { const char* name; int type; const char* keys[8]; float values[8]; };
        const Slotted cases[] = {
            { "parametric EQ, every band +18 dB", PEQ, { "on", "b1On", "b1Type", "b3Gain", "b4Gain", "b5Gain", "b2Gain" }, { 1, 1, 1, 18, 18, 18, 18 } },
            { "parametric EQ, notch and 24 dB cuts", PEQ, { "on", "b1On", "b1Type", "b6On", "b6Type", "b3Type", "b3Q" }, { 1, 1, 1, 1, 7, 4, 18 } },
            { "reverb, longest, all wet", REVERB, { "on", "decay", "size", "mix", "dry" }, { 1, 1, 1.5f, 1, 0 } },
            { "utility, widest, both sides inverted", UTILITY, { "on", "width", "invert", "monoBelow", "gain" }, { 1, 2, 3, 200, 12 } },
            { "a second compressor", COMP, { "on", "threshold", "ratio", "makeup" }, { 1, -40, 20, 12 } },
            { "a second delay, dry off", DELAY, { "on", "feedback", "mix", "dry" }, { 1, 0.9f, 1, 0 } },
        };
        for (const Slotted& c : cases) {
            resetTrack(0);
            mm_fx_type(0, 7, c.type);
            for (int k = 0; k < 8 && c.keys[k]; k++) slotSet(0, 7, c.type, c.keys[k], c.values[k]);
            bool finite = true;
            const int chord[] = { 48, 55, 60, 64, 67 };
            for (int n : chord) mm_note_on(0, n, 127);
            float peak = render(2, &finite);
            for (int n : chord) mm_note_off(0, n);
            peak = fmaxf(peak, render(3, &finite));
            char what[200];
            snprintf(what, sizeof what, "%s (peak %.1f dBFS)", c.name, 20 * log10f(peak + 1e-9f));
            check(finite && peak < 30 && peak > 1e-4f, what);
            mm_panic();
            render(8, &finite);
            mm_fx_type(0, 7, 0);
        }
        resetTrack(0);
    }

    // 2c. Buses: a track routed into a bus is heard through the bus's fader;
    //     a send reaches a bus too.
    printf("Buses and sends\n");
    {
        bool finite = true;
        mm_track_kind(5, 3);
        resetTrack(5);
        mm_output(0, 5);
        mm_note_on(0, 60, 110);
        const float through = render(0.5, &finite);
        set(5, "volume", -60);
        render(0.1, &finite);
        const float silenced = render(0.4, &finite);
        mm_note_off(0, 60); mm_panic(); render(3, &finite);
        char what[200];
        snprintf(what, sizeof what, "routed into a bus: %.1f dBFS, bus faded out: %.1f dBFS", 20 * log10f(through + 1e-9f), 20 * log10f(silenced + 1e-9f));
        check(finite && through > 0.01f && silenced < 1e-4f, what);
        mm_output(0, -1);
        set(0, "volume", -60);
        set(5, "volume", 0);
        mm_send(0, 0, 5, 1);
        set(0, "send1", 1);
        mm_note_on(0, 60, 110);
        const float sent = render(0.5, &finite);
        mm_note_off(0, 60); mm_panic(); render(3, &finite);
        snprintf(what, sizeof what, "a pre-fader send with the fader down still reaches the bus: %.1f dBFS", 20 * log10f(sent + 1e-9f));
        check(finite && sent > 0.01f, what);
        mm_send(0, 0, -1, 0);
        resetTrack(0);
        mm_track_kind(5, 0);
    }

    // A live input goes through its track's fader and effects, only while it is fed.
    printf("Live input\n");
    {
        bool finite = true;
        resetTrack(0);
        render(3, &finite);
        float* in = mm_input_buffer();
        double phase = 0;
        // `level` of a 440 Hz sine on the left only; returns each side's level after it settles.
        auto feed = [&](float level, float* left, float* right) {
            double l = 0, r = 0;
            for (int b = 0; b < 400; b++) {
                for (int i = 0; i < 64; i++, phase += 2 * 3.14159265358979 * 440 / 44100) { in[i] = level * (float)sin(phase); in[128 + i] = 0; }
                mm_input(0, 64);
                mm_render(64);
                if (b >= 200) for (int i = 0; i < 64; i++) { l += mm_left()[i] * mm_left()[i]; r += mm_right()[i] * mm_right()[i]; }
            }
            *left = (float)sqrt(l / 12800); *right = (float)sqrt(r / 12800);
        };
        float l, r, faded, unused;
        feed(0.2f, &l, &r);
        set(0, "volume", -20);
        feed(0.2f, &faded, &unused);
        render(1, &finite);
        const float after = render(0.2, &finite);
        char what[200];
        snprintf(what, sizeof what, "heard on its own side (%.3f, %.4f), through the fader (%.3f), and gone when it stops (%.6f)", l, r, faded, after);
        check(finite && l > 0.05f && r < l * 0.05f && fabsf(faded / l - 0.1f) < 0.02f && after < 1e-4f, what);
        resetTrack(0);
    }

    // 2d. Sidechain: a compressor keyed by the kick turns the chord down when
    //     the kick hits, even with the kick's own fader down.
    printf("Sidechain\n");
    {
        bool finite = true;
        resetTrack(1);
        set(1, "volume", -60);
        resetTrack(0);
        set(0, "comp.on", 1); set(0, "comp.threshold", -40); set(0, "comp.ratio", 20); set(0, "comp.attack", 1); set(0, "comp.release", 200);
        set(0, "comp.sidechain", 2);     // track 1, plus one
        const int chord[] = { 48, 55, 60, 64, 67 };
        for (int n : chord) mm_note_on(0, n, 100);
        render(1, &finite);
        const float* l = mm_left();
        mm_render(1024);
        const float before = rms(l, 1024);
        mm_note_on(1, 36, 127);
        mm_render(512);
        mm_render(1024);
        const float during = rms(l, 1024);
        for (int n : chord) mm_note_off(0, n);
        mm_panic(); render(3, &finite);
        char what[200];
        snprintf(what, sizeof what, "the chord ducks %.1f dB under the kick", 20 * log10f((during + 1e-9f) / (before + 1e-9f)));
        check(finite && during < before * 0.5f, what);
        resetTrack(0);
        resetTrack(1);
    }

    // 3. The limiter holds its ceiling on a deliberately overdriven mix.
    printf("Limiter\n");
    mm_master(7, 1);
    mm_master(8, -1);
    mm_master(10, 18);
    mm_meters_reset();
    {
        bool finite = true;
        const int chord[] = { 36, 48, 55, 60, 64, 67, 72 };
        for (int n : chord) mm_note_on(0, n, 127);
        mm_note_on(1, 36, 127);
        const float peak = render(3, &finite);
        for (int n : chord) mm_note_off(0, n);
        const float ceiling = powf(10.0f, -1 / 20.0f);
        char what[200];
        snprintf(what, sizeof what, "18 dB into a -1 dBFS ceiling peaks at %.3f dBFS", 20 * log10f(peak));
        check(finite && peak <= ceiling * 1.0001f, what);
        check(mm_meters()[7] == 0, "no samples over full scale");
        mm_panic();
        render(4, &finite);
    }
    mm_master(10, 0);

    // 4. Loudness: EBU Tech 3341's reference, a 1 kHz sine at -23 dBFS in both
    //    channels, reads -23.0 LUFS (within 0.1).
    printf("Loudness meter\n");
    {
        fx::Loudness meter;
        static float l[44100], r[44100];
        const float a = powf(10.0f, -23 / 20.0f);
        for (int s = 0; s < 10; s++) {
            for (int i = 0; i < 44100; i++) l[i] = r[i] = a * sinf(2 * 3.14159265f * 1000 * (s * 44100 + i) / 44100.0f);
            meter.run(l, r, 44100);
        }
        char what[200];
        snprintf(what, sizeof what, "momentary %.2f, short-term %.2f, integrated %.2f LUFS", meter.momentary, meter.shortTerm, meter.integrated());
        check(fabsf(meter.momentary + 23) < 0.1f && fabsf(meter.shortTerm + 23) < 0.1f && fabsf(meter.integrated() + 23) < 0.1f, what);
    }

    // 5. A busy song: 12 FM tracks with four-note chords, every effect on, and
    //    a drum track playing sixteenths, for 60 seconds.
    printf("Speed\n");
    {
        mm_master(7, 1);
        for (int t = 0; t < 12; t++) {
            memcpy(mm_patch_buffer(), bank + 6 + (t * 9 % 32) * 128, 128);
            mm_load_patch(t + 2);
            const char* on[] = { "eq.on", "filter.on", "drive.on", "comp.on", "chorus.on", "phaser.on", "delay.on" };
            for (const char* k : on) if (!getenv("ONLY") || strstr(k, getenv("ONLY"))) set(t + 2, k, 1);
            set(t + 2, "reverb", 0.3f);
            set(t + 2, "volume", -12);
        }
        mm_tempo(120);
        bool finite = true;
        const auto start = std::chrono::steady_clock::now();
        const int step = 5512;    // a sixteenth at 120 BPM
        for (int s = 0; s < 480; s++) {
            if (s % 4 == 0) mm_note_on(1, 36, 120);
            if (s % 8 == 4) mm_note_on(1, 38, 110);
            mm_note_on(1, 42, 70 + 30 * (s % 2));
            if (s % 8 == 0) {
                for (int t = 0; t < 12; t++) {
                    const int root = 36 + ((s / 8 + t) % 12) * 2;
                    for (int k = 0; k < 4; k++) mm_note_off(t + 2, root - 2 + k * 4), mm_note_on(t + 2, root + k * 4, 90);
                }
            }
            render(step / 44100.0, &finite);
        }
        const double took = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
        const double seconds = 480.0 * step / 44100;
        printf("    rendered %.0f s in %.2f s: %.1fx real time\n", seconds, took, seconds / took);
        check(finite, "busy song renders finite audio");
        check(seconds / took > 3, "busy song renders at least 3x faster than real time");
    }

    printf(failures ? "%d failed\n" : "PASS\n", failures);
    return failures ? 1 : 0;
}
