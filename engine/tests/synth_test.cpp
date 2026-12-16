// Plays the synth through its C interface: chords, stealing, sustain, mono,
// glide and bend. Checks the output stays finite and bounded, voices are freed,
// and prints a checksum the WebAssembly build must reproduce.
#include <stdio.h>
#include <string.h>
#include <math.h>
#include <stdint.h>
#include <chrono>

extern "C" {
uint8_t* mm_patch_buffer(); void mm_load_patch(int); void mm_set_model(int, int);
void mm_note_on(int, int, int); void mm_note_off(int, int); void mm_sustain(int, int); void mm_pitch_bend(int, int);
void mm_mod_wheel(int, int); void mm_mono(int, int); void mm_glide(int, int); void mm_all_notes_off(int); void mm_panic();
int mm_active_voices(); float* mm_left(); float mm_render(int); void mm_master(int, float);
}

static unsigned char bank[5][4104];
static uint64_t hash = 1469598103934665603ULL;
static double peakAll = 0;
static long frames = 0;
static bool bad = false;

static void run(int n) {
    while (n > 0) {
        const int f = n > 128 ? 128 : n;
        mm_render(f);
        const float* l = mm_left();
        for (int i = 0; i < f; i++) {
            if (!(fabs(l[i]) < 8)) bad = true;   // finite and not running away; the limiter is off here
            if (fabs(l[i]) > peakAll) peakAll = fabs(l[i]);
            int32_t q = (int32_t)lrintf(l[i] * 8388608.0f);
            for (int b = 0; b < 4; b++) { hash ^= (q >> (8 * b)) & 255; hash *= 1099511628211ULL; }
        }
        frames += f;
        n -= f;
    }
}

int main(int argc, char** argv) {
    mm_master(7, 0);   // limiter off: this checks the synth, bit for bit, not libm
    const char* names[] = { "FM-1_factory_bank1", "FM-1_factory_bank2", "FM-1_factory_bank3", "FM-1_factory_bank4", "DX7_rom1a" };
    const char* dir = argc > 1 ? argv[1] : "banks";
    for (int b = 0; b < 5; b++) {
        char path[512];
        snprintf(path, sizeof path, "%s/%s.syx", dir, names[b]);
        FILE* f = fopen(path, "rb");
        if (!f || fread(bank[b], 1, 4104, f) != 4104) { printf("cannot read %s\n", path); return 2; }
        fclose(f);
    }
    const auto start = std::chrono::steady_clock::now();
    int stuck = 0;
    for (int model = 0; model < 2; model++) {
        mm_set_model(0, model);
        for (int b = 0; b < 5; b++)
            for (int v = 0; v < 32; v++) {
                memcpy(mm_patch_buffer(), bank[b] + 6 + v * 128, 128);
                mm_load_patch(0);
                // Eight-note chord, then twenty more notes to force stealing.
                const int chord[8] = { 48, 52, 55, 60, 64, 67, 72, 76 };
                for (int k = 0; k < 8; k++) mm_note_on(0, chord[k], 40 + k * 10);
                run(11025);
                for (int k = 0; k < 20; k++) { mm_note_on(0, 36 + k * 3, 100); run(441); }
                mm_pitch_bend(0, 8191); mm_mod_wheel(0, 127); run(4410);
                mm_pitch_bend(0, 0); mm_mod_wheel(0, 0);
                for (int k = 0; k < 128; k++) mm_note_off(0, k);
                // Sustain pedal, the same key struck repeatedly.
                mm_sustain(0, 1);
                for (int k = 0; k < 6; k++) { mm_note_on(0, 60, 90); run(2205); mm_note_off(0, 60); }
                mm_sustain(0, 0);
                // Mono with glide.
                mm_mono(0, 1); mm_glide(0, 60);
                mm_note_on(0, 48, 100); run(4410); mm_note_on(0, 60, 100); run(4410); mm_note_off(0, 60); run(4410); mm_note_off(0, 48);
                mm_mono(0, 0); mm_glide(0, 0);
                mm_all_notes_off(0);
                // Every voice must free itself within 25 seconds of release.
                int waited = 0;
                while (mm_active_voices() > 0 && waited < 25 * 44100) { run(4410); waited += 4410; }
                if (mm_active_voices() > 0) { printf("voices still active: bank %d voice %d\n", b, v + 1); stuck++; }
                mm_panic();
            }
    }
    const double seconds = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
    printf("rendered %.0f s of audio in %.1f s (%.0fx real time); peak %.3f; checksum %08x%08x\n",
           frames / 44100.0, seconds, frames / 44100.0 / seconds, peakAll, (unsigned)(hash >> 32), (unsigned)hash);
    if (bad) printf("FAIL: output out of range or not finite\n");
    if (stuck) printf("FAIL: %d voices never ended\n", stuck);
    return bad || stuck ? 1 : 0;
}
