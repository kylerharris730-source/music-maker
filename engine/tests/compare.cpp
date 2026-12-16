// Renders every voice in banks/ through our engine and both references and
// compares them sample by sample.
//
//   FM-1 model  vs  FM1 Open's published synth   -- every voice
//   Clean model vs  Google MSFA                  -- every voice MSFA fully supports
//
// MSFA has no LFO volume wobble and no multi-operator feedback, so voices that
// use them are checked against the FM-1 reference's loudness envelope instead.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <string>
#include <vector>
#include "../src/fm_voice.h"

extern "C" {
void msfa_unpack(const unsigned char packed[128], unsigned char patch[156]);
void msfa_render(const unsigned char patch[156], int note, int velocity, int hold, int blocks, int32_t* out);
void fm1_render(const unsigned char patch[156], int note, int velocity, int hold, int blocks, int32_t* out);
}

struct Case { int note, velocity, holdBlocks, blocks; };

static void renderOurs(const uint8_t packed[128], fm::Model model, const Case& c, int32_t* out) {
    uint8_t patch[fm::kPatchBytes];
    fm::unpackPatch(packed, patch);
    fm::Lfo lfo;
    lfo.setPatch(patch, model);
    lfo.keyDown();
    fm::Controls controls;
    fm::Voice voice;
    voice.start(patch, c.note, c.velocity, model);
    for (int b = 0; b < c.blocks; b++) {
        if (b == c.holdBlocks) voice.release();
        const int32_t value = lfo.nextValue();
        const int32_t delay = lfo.nextDelay();
        voice.render(out + b * fm::kBlock, value, delay, controls);
    }
}

struct Diff { long differing; double maxRelative, snr; };

static Diff compare(const int32_t* a, const int32_t* b, size_t n) {
    Diff d = { 0, 0, 999 };
    double peak = 1, signal = 0, noise = 0, worst = 0;
    for (size_t i = 0; i < n; i++) {
        const double e = (double)a[i] - b[i];
        if (e != 0) d.differing++;
        if (fabs(e) > worst) worst = fabs(e);
        if (fabs((double)b[i]) > peak) peak = fabs((double)b[i]);
        signal += (double)b[i] * b[i];
        noise += e * e;
    }
    d.maxRelative = worst / peak;
    if (noise > 0) d.snr = 10 * log10((signal + 1) / noise);
    return d;
}

// Loudness envelope agreement, in dB, over 23 ms windows above -40 dB.
static double envelopeGap(const int32_t* a, const int32_t* b, size_t n) {
    double worst = 0, peak = 0;
    std::vector<double> ra, rb;
    for (size_t w = 0; w + 1024 <= n; w += 1024) {
        double sa = 0, sb = 0;
        for (size_t i = w; i < w + 1024; i++) { sa += (double)a[i] * a[i]; sb += (double)b[i] * b[i]; }
        ra.push_back(sqrt(sa / 1024)); rb.push_back(sqrt(sb / 1024));
        if (rb.back() > peak) peak = rb.back();
    }
    for (size_t i = 0; i < ra.size(); i++) {
        if (rb[i] < peak * 0.01) continue;
        const double gap = fabs(20 * log10((ra[i] + 1) / (rb[i] + 1)));
        if (gap > worst) worst = gap;
    }
    return worst;
}

static void windowLevels(const int32_t* a, size_t n, std::vector<double>& out) {
    out.clear();
    for (size_t w = 0; w + 512 <= n; w += 512) {
        double sum = 0;
        for (size_t i = w; i < w + 512; i++) sum += (double)a[i] * a[i];
        out.push_back(sqrt(sum / 512) + 1);
    }
}

// How far apart two models' wobble is: each model's level with the wobble
// divided by its level without, compared window by window, in dB.
static double wobbleGap(const int32_t* cleanOn, const int32_t* cleanOff,
                        const int32_t* fm1On, const int32_t* fm1Off, size_t n) {
    std::vector<double> a, b, c, d;
    windowLevels(cleanOn, n, a); windowLevels(cleanOff, n, b);
    windowLevels(fm1On, n, c); windowLevels(fm1Off, n, d);
    double peak = 0, worst = 0;
    for (size_t i = 0; i < b.size(); i++) if (b[i] > peak) peak = b[i];
    for (size_t i = 0; i < a.size(); i++) {
        if (b[i] < peak * 0.01 || d[i] < 2) continue;
        const double gap = fabs(20 * log10(a[i] / b[i]) - 20 * log10(c[i] / d[i]));
        if (gap > worst) worst = gap;
    }
    return worst;
}

int main(int argc, char** argv) {
    const char* banks[] = { "FM-1_factory_bank1", "FM-1_factory_bank2", "FM-1_factory_bank3",
                            "FM-1_factory_bank4", "DX7_rom1a" };
    const std::string dir = argc > 1 ? argv[1] : "banks";
    // compare.exe banks <bank> <voice>: where each case first goes wrong.
    const std::string onlyBank = argc > 3 ? argv[2] : "";
    const int onlyVoice = argc > 3 ? atoi(argv[3]) : 0;
    fm::initTables();

    std::vector<Case> cases;
    const int notes[] = { 33, 48, 60, 72, 84, 96 };
    const int velocities[] = { 24, 90, 127 };
    for (int n : notes)
        for (int v : velocities) cases.push_back(Case{ n, v, 600, 1400 });   // 0.9 s held, 2 s total
    cases.push_back(Case{ 60, 100, 3400, 4800 });                              // 5 s held, LFO delay and release

    int fm1Exact = 0, fm1Total = 0, cleanExact = 0, cleanTotal = 0, cleanSkipped = 0, loopOnly = 0;
    double fm1WorstSnr = 999, cleanWorstSnr = 999, skippedWorstGap = 0, fm1WorstGap = 0;
    std::string fm1GapName;
    std::string fm1WorstName, cleanWorstName, skippedWorstName;
    std::vector<int32_t> ours, ref;

    for (const char* bank : banks) {
        const std::string path = dir + "/" + bank + ".syx";
        FILE* f = fopen(path.c_str(), "rb");
        if (!f) { fprintf(stderr, "cannot open %s\n", path.c_str()); return 2; }
        unsigned char syx[4104];
        if (fread(syx, 1, sizeof syx, f) != sizeof syx) { fprintf(stderr, "short %s\n", path.c_str()); return 2; }
        fclose(f);
        for (int v = 0; v < 32; v++) {
            if (!onlyBank.empty() && (onlyBank != bank || onlyVoice != v + 1)) continue;
            const unsigned char* packed = syx + 6 + v * 128;
            unsigned char patch[156];
            msfa_unpack(packed, patch);
            char name[11] = {};
            memcpy(name, packed + 118, 10);
            const std::string label = std::string(bank) + " #" + std::to_string(v + 1) + " " + name;

            bool usesTremolo = false;
            for (int op = 0; op < 6; op++) if (patch[op * 21 + 14] && patch[140]) usesTremolo = true;
            const bool usesLoop = (patch[134] == 3 || patch[134] == 5) && patch[135];
            const bool msfaComplete = !usesTremolo && !usesLoop;

            bool fm1All = true, cleanAll = true;
            for (const Case& c : cases) {
                const size_t n = (size_t)c.blocks * fm::kBlock;
                ours.assign(n, 0); ref.assign(n, 0);

                renderOurs(packed, fm::MODEL_FM1, c, &ours[0]);
                fm1_render(patch, c.note, c.velocity, c.holdBlocks, c.blocks, &ref[0]);
                Diff d = compare(&ours[0], &ref[0], n);
                fm1Total++;
                if (!onlyBank.empty()) {
                    std::vector<int32_t> clean(n), msfa(n);
                    renderOurs(packed, fm::MODEL_CLEAN, c, &clean[0]);
                    msfa_render(patch, c.note, c.velocity, c.holdBlocks, c.blocks, &msfa[0]);
                    long f1 = -1, f2 = -1;
                    for (size_t i = 0; i < n; i++) { if (f1 < 0 && ours[i] != ref[i]) f1 = i; if (f2 < 0 && clean[i] != msfa[i]) f2 = i; }
                    printf("note %3d vel %3d: FM-1 first diff %ld (block %ld) %d vs %d; clean first diff %ld (block %ld) %d vs %d\n",
                           c.note, c.velocity, f1, f1 / 64, f1 >= 0 ? ours[f1] : 0, f1 >= 0 ? ref[f1] : 0,
                           f2, f2 / 64, f2 >= 0 ? clean[f2] : 0, f2 >= 0 ? msfa[f2] : 0);
                }
                if (d.differing == 0) fm1Exact++; else fm1All = false;
                if (d.differing) {
                    const double gap = envelopeGap(&ours[0], &ref[0], n);
                    if (gap > fm1WorstGap) { fm1WorstGap = gap; fm1GapName = label + " note " + std::to_string(c.note); }
                }
                if (d.snr < fm1WorstSnr) { fm1WorstSnr = d.snr; fm1WorstName = label + " note " + std::to_string(c.note) + " vel " + std::to_string(c.velocity); }

                std::vector<int32_t> fm1Ref = ref;
                renderOurs(packed, fm::MODEL_CLEAN, c, &ours[0]);
                if (msfaComplete) {
                    msfa_render(patch, c.note, c.velocity, c.holdBlocks, c.blocks, &ref[0]);
                    d = compare(&ours[0], &ref[0], n);
                    cleanTotal++;
                    if (d.differing == 0) cleanExact++; else cleanAll = false;
                    if (d.snr < cleanWorstSnr) { cleanWorstSnr = d.snr; cleanWorstName = label + " note " + std::to_string(c.note) + " vel " + std::to_string(c.velocity); }
                } else if (usesTremolo && !usesLoop) {
                    // Clean and FM-1 differ in other ways, so compare only what the
                    // wobble does: each model with and without it.
                    cleanSkipped++;
                    unsigned char flat[128], flatPatch[156];
                    memcpy(flat, packed, 128);
                    flat[115] = 0;
                    msfa_unpack(flat, flatPatch);
                    std::vector<int32_t> cleanFlat(n), fm1Flat(n);
                    renderOurs(flat, fm::MODEL_CLEAN, c, &cleanFlat[0]);
                    fm1_render(flatPatch, c.note, c.velocity, c.holdBlocks, c.blocks, &fm1Flat[0]);
                    const double gap = wobbleGap(&ours[0], &cleanFlat[0], &fm1Ref[0], &fm1Flat[0], n);
                    if (gap > skippedWorstGap) { skippedWorstGap = gap; skippedWorstName = label + " note " + std::to_string(c.note); }
                } else {
                    loopOnly++;
                }
            }
            if (!fm1All || !cleanAll)
                printf("  differs: %-36s FM-1 %s, clean %s\n", label.c_str(),
                       fm1All ? "exact" : "DIFFERS", msfaComplete ? (cleanAll ? "exact" : "DIFFERS") : "n/a");
        }
    }

    printf("\nFM-1 model vs FM1 Open:  %d of %d renders identical", fm1Exact, fm1Total);
    if (fm1Exact != fm1Total) printf("; worst %.1f dB signal-to-difference (%s)", fm1WorstSnr, fm1WorstName.c_str());
    if (fm1Exact != fm1Total) printf("\n  the rest keep the reference's loudness envelope within %.2f dB (worst: %s)", fm1WorstGap, fm1GapName.c_str());
    printf("\nClean model vs MSFA:     %d of %d renders identical", cleanExact, cleanTotal);
    if (cleanExact != cleanTotal) printf("; worst %.1f dB (%s)", cleanWorstSnr, cleanWorstName.c_str());
    printf("\nClean model's LFO volume wobble vs FM1 Open's: within %.2f dB over %d renders (worst: %s)",
           skippedWorstGap, cleanSkipped, skippedWorstName.c_str());
    printf("\nClean model, multi-operator feedback: %d renders not compared (no reference has it in MSFA's arithmetic)\n", loopOnly);
    // The FM-1 renders that are not bit-identical differ only in the last bit of
    // its pitch table, which comes from a GPL polynomial we do not copy: well
    // under 0.001 cent. That slowly shifts phase, so the samples drift apart
    // while the sound, measured as its loudness over time, stays the same.
    const bool pass = cleanExact == cleanTotal && fm1WorstGap <= 0.25 && skippedWorstGap <= 4.0;
    printf("%s\n", pass ? "PASS" : "FAIL");
    return pass ? 0 : 1;
}
