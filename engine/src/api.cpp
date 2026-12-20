// The engine's C interface, used by the WebAssembly build and native tools.
// A fixed bank of tracks, each an FM synth, the 808 kit or a sampler, then an effects
// chain, volume, pan and a reverb send; a shared plate; the master limiter
// and loudness meter. Nothing is allocated while playing.
#include "fm_synth.h"
#include "drums.h"
#include "sampler.h"
#include "fx.h"
#include <math.h>
#include <string.h>

#ifdef __EMSCRIPTEN__
#define API extern "C" __attribute__((used, visibility("default")))
#else
#define API extern "C"
#endif

static const int kTracks = 64;
static const int kBlock = 128;               // render calls are cut into blocks of this
static const float kDrumGain = 0.5f;         // the kit, level with the FM voices

// Track parameters, in the order app/src/audio/params.ts lists them.
enum {
    P_TRIM, P_VOLUME, P_PAN, P_MUTE, P_REVERB,
    P_EQ_ON, P_EQ_LOWCUT, P_EQ_LOW, P_EQ_LOW_FREQ, P_EQ_MID, P_EQ_MID_FREQ, P_EQ_MID_Q, P_EQ_HIGH, P_EQ_HIGH_FREQ,
    P_FILTER_ON, P_FILTER_TYPE, P_FILTER_CUTOFF, P_FILTER_RESONANCE,
    P_DRIVE_ON, P_DRIVE_AMOUNT, P_DRIVE_TYPE, P_DRIVE_TONE, P_DRIVE_OUTPUT, P_DRIVE_MIX,
    P_COMP_ON, P_COMP_THRESHOLD, P_COMP_RATIO, P_COMP_ATTACK, P_COMP_RELEASE, P_COMP_MAKEUP,
    P_CHORUS_ON, P_CHORUS_RATE, P_CHORUS_DEPTH, P_CHORUS_DELAY, P_CHORUS_WET, P_CHORUS_DRY,
    P_PHASER_ON, P_PHASER_RATE, P_PHASER_DEPTH, P_PHASER_FEEDBACK, P_PHASER_MIX,
    P_DELAY_ON, P_DELAY_TIME, P_DELAY_FEEDBACK, P_DELAY_MIX, P_DELAY_PINGPONG, P_DELAY_TONE,
    P_COUNT
};
struct ParamInfo { const char* key; float def; };
static const ParamInfo kParams[P_COUNT] = {
    {"trim", 0}, {"volume", 0}, {"pan", 0}, {"mute", 0}, {"reverb", 0},
    {"eq.on", 0}, {"eq.lowcut", 20}, {"eq.low", 0}, {"eq.lowFreq", 120}, {"eq.mid", 0}, {"eq.midFreq", 1000}, {"eq.midQ", 1},
    {"eq.high", 0}, {"eq.highFreq", 6000},
    {"filter.on", 0}, {"filter.type", 0}, {"filter.cutoff", 2000}, {"filter.resonance", 0.2f},
    {"drive.on", 0}, {"drive.amount", 12}, {"drive.type", 0}, {"drive.tone", 12000}, {"drive.output", -6}, {"drive.mix", 1},
    {"comp.on", 0}, {"comp.threshold", -18}, {"comp.ratio", 4}, {"comp.attack", 10}, {"comp.release", 120}, {"comp.makeup", 0},
    {"chorus.on", 0}, {"chorus.rate", 0.27f}, {"chorus.depth", 2.8f}, {"chorus.delay", 15}, {"chorus.wet", 0.23f}, {"chorus.dry", 0.83f},
    {"phaser.on", 0}, {"phaser.rate", 0.4f}, {"phaser.depth", 0.7f}, {"phaser.feedback", 0.4f}, {"phaser.mix", 0.5f},
    {"delay.on", 0}, {"delay.time", 0.75f}, {"delay.feedback", 0.35f}, {"delay.mix", 0.25f}, {"delay.pingpong", 0}, {"delay.tone", 6000},
};

enum {
    M_GAIN, M_REVERB_DECAY, M_REVERB_SIZE, M_REVERB_PREDELAY, M_REVERB_DAMPING, M_REVERB_LOWCUT, M_REVERB_LEVEL,
    M_LIMITER_ON, M_LIMITER_CEILING, M_LIMITER_RELEASE, M_LIMITER_DRIVE,
    M_COUNT
};
static const ParamInfo kMaster[M_COUNT] = {
    {"master.gain", 0}, {"reverb.decay", 0.6f}, {"reverb.size", 1}, {"reverb.predelay", 20}, {"reverb.damping", 6000},
    {"reverb.lowcut", 200}, {"reverb.level", 1}, {"limiter.on", 1}, {"limiter.ceiling", -1}, {"limiter.release", 150},
    {"limiter.drive", 0},
};

struct Track {
    fm::Synth synth;
    drums::Kit kit;
    smp::Sampler sampler;
    bool drums;
    bool sampled;                // a sampler or audio track
    float p[P_COUNT];
    bool eqDirty;
    fx::Eq eq;
    fx::Filter filter;
    fx::Drive drive;
    fx::Compressor comp;
    fx::Chorus chorus;
    fx::Phaser phaser;
    fx::Delay delay;
    float left, right, send;     // gains now; they ramp to the targets over one block
    bool awake;                  // sounding, or its effects still ringing
    bool snap;                   // just woken: take the gains at once, no ramp from stale ones
    int quiet;                   // samples of silence since the source stopped
    float peak;
};
static Track tracks[kTracks];
static float master[M_COUNT];
static fx::Plate plate;
static fx::Limiter limiter;
static fx::Loudness loudness;
static bool plateAwake = false;
static int plateQuiet = 0;
static float tempo = 120;

static uint8_t patchIn[fm::kPackedBytes];
static float outLeft[1024], outRight[1024];
static float busL[kBlock], busR[kBlock], busRev[kBlock];
static float tl[kBlock], tr2[kBlock], mono[kBlock], drumRev[kBlock];
static float trackPeaks[kTracks];
// peakL, peakR, limiter reduction dB, momentary, short-term, integrated LUFS,
// highest peak dBFS since reset, samples over full scale since reset.
static float meters[8];
static float volume = 0.8f;
static bool started = false;

static void start() {
    if (started) return;
    started = true;
    for (int t = 0; t < kTracks; t++) {
        Track& tr = tracks[t];
        for (int i = 0; i < P_COUNT; i++) tr.p[i] = kParams[i].def;
        tr.eqDirty = true;
        tr.left = tr.right = 1;
        tr.send = 0;
        drums::init(tr.kit);
    }
    for (int i = 0; i < M_COUNT; i++) master[i] = kMaster[i].def;
    plate.setSize(1);
    meters[6] = -120;
}
static Track* track(int t) {
    start();
    return t >= 0 && t < kTracks ? &tracks[t] : 0;
}
#define WITH_TRACK(t, body) do { Track* tr = track(t); if (tr) { body; } } while (0)

API int mm_sample_rate() { return fm::kSampleRate; }
API int mm_max_tracks() { return kTracks; }
API uint8_t* mm_patch_buffer() { return patchIn; }
API void mm_load_patch(int t) { WITH_TRACK(t, tr->synth.setPatch(patchIn)); }
API void mm_op_mask(int t, int mask) { WITH_TRACK(t, tr->synth.setOpMask(mask)); }
API void mm_set_model(int t, int model) { WITH_TRACK(t, tr->synth.setModel(model ? fm::MODEL_CLEAN : fm::MODEL_FM1)); }

API void mm_note_on(int t, int note, int velocity) {
    WITH_TRACK(t, {
        if (!tr->awake) tr->snap = true;
        tr->awake = true;
        tr->quiet = 0;
        if (tr->drums) {
            const int part = drums::partForNote(note);
            if (part >= 0) drums::trigger(tr->kit, part, velocity / 127.0f);
        } else if (tr->sampled) {
            tr->sampler.noteOn(note, velocity);
        } else {
            tr->synth.noteOn(note, velocity);
        }
    });
}
API void mm_note_off(int t, int note) { WITH_TRACK(t, if (tr->sampled) tr->sampler.noteOff(note); else if (!tr->drums) tr->synth.noteOff(note)); }
API void mm_sustain(int t, int down) { WITH_TRACK(t, { tr->synth.sustain(down != 0); tr->sampler.sustain(down != 0); }); }
API void mm_pitch_bend(int t, int value) { WITH_TRACK(t, { tr->synth.pitchBend(value); tr->sampler.pitchBend(value); }); }
API void mm_bend_range(int t, int semitones) { WITH_TRACK(t, { tr->synth.setBendRange(semitones); tr->sampler.setBendRange(semitones); }); }
API void mm_mod_wheel(int t, int value) { WITH_TRACK(t, tr->synth.modWheel(value)); }
API void mm_mono(int t, int on) { WITH_TRACK(t, tr->synth.setMono(on != 0)); }
API void mm_glide(int t, int amount) { WITH_TRACK(t, tr->synth.setGlide(amount)); }
API void mm_all_notes_off(int t) { WITH_TRACK(t, { tr->synth.allNotesOff(); tr->sampler.allNotesOff(); }); }
API int mm_track_voices(int t) {
    Track* tr = track(t);
    if (!tr) return 0;
    if (tr->drums) return drums::active(tr->kit) ? 1 : 0;
    return tr->sampled ? tr->sampler.activeVoices() : tr->synth.activeVoices();
}

// 0: FM synth, 1: 808 kit, 2: sampler (sampler and audio tracks).
API void mm_track_kind(int t, int kind) {
    WITH_TRACK(t, {
        tr->synth.panic();
        drums::panic(tr->kit);
        tr->sampler.panic();
        tr->drums = kind == 1;
        tr->sampled = kind == 2;
    });
}

// Samples: space for one, which the caller fills (planar float, left then
// right), and its release. Voices still playing an old sample stop first.
API float* mm_sample_alloc(int id, int frames, int channels) {
    start();
    for (int t = 0; t < kTracks; t++) tracks[t].sampler.forget(id);
    return smp::allocate(id, frames, channels);
}
API void mm_sample_free(int id) {
    start();
    for (int t = 0; t < kTracks; t++) tracks[t].sampler.forget(id);
    smp::release(id);
}
API int mm_sample_frames(int id) { const smp::Sample* s = smp::get(id); return s ? s->frames : 0; }
// A sampler track's zones: which notes play which stretch of which sample.
API void mm_zone_count(int t, int n) { WITH_TRACK(t, tr->sampler.setZoneCount(n)); }
API void mm_zone(int t, int index, int sample, int startFrame, int endFrame, int keyLo, int keyHi, int root,
                 float tune, float gainDb, int flags, int loopStart, int loopEnd) {
    WITH_TRACK(t, {
        smp::Zone z;
        z.sample = sample; z.start = startFrame; z.end = endFrame; z.keyLo = keyLo; z.keyHi = keyHi; z.root = root;
        z.tune = tune; z.gain = fx::dbToGain(gainDb); z.flags = flags; z.loopStart = loopStart; z.loopEnd = loopEnd;
        tr->sampler.setZone(index, z);
    });
}
// After mm_zone: velocity range, choke group, own envelope (negative values:
// the sampler's), and filter (0 none, 1 low-pass, 2 high-pass; Hz; 0..1).
API void mm_zone_extra(int t, int index, int velLo, int velHi, int choke, float attack, float decay, float sustain,
                       float release, int filter, float cutoff, float resonance) {
    WITH_TRACK(t, tr->sampler.setZoneExtra(index, velLo, velHi, choke, attack, decay, sustain, release, filter, cutoff, resonance));
}
API void mm_sampler_envelope(int t, float attack, float decay, float sustain, float release) {
    WITH_TRACK(t, tr->sampler.setEnvelope(attack, decay, sustain, release));
}
API void mm_sampler_choke(int t, int on) { WITH_TRACK(t, tr->sampler.setChoke(on != 0)); }
// Timeline clips on an audio track, by a key the player picks.
API void mm_clip_play(int t, int key, int sample, int fromFrame, float gainDb) {
    WITH_TRACK(t, {
        if (!tr->awake) tr->snap = true;
        tr->awake = true;
        tr->quiet = 0;
        tr->sampler.clipPlay(key, sample, fromFrame, fx::dbToGain(gainDb));
    });
}
API void mm_clip_stop(int t, int key) { WITH_TRACK(t, tr->sampler.clipStop(key)); }
API void mm_clip_fade(int t, int key, double inFrom, double inTo, double outFrom, double outTo) {
    WITH_TRACK(t, tr->sampler.clipFade(key, inFrom, inTo, outFrom, outTo));
}
API void mm_drum_set(int t, int part, int param, int value) { WITH_TRACK(t, drums::set(tr->kit, part, param, value)); }
API int mm_drum_get(int t, int part, int param) { Track* tr = track(t); return tr ? drums::get(tr->kit, part, param) : 0; }
API void mm_drum_reset(int t) { WITH_TRACK(t, drums::init(tr->kit)); }
API int mm_drum_part_for_note(int note) { return drums::partForNote(note); }
API int mm_drum_param_count(int part) { return drums::paramCount(part); }
API const char* mm_drum_param_name(int part, int param) { return drums::paramName(part, param); }
API int mm_drum_param_max(int part, int param) { return drums::paramMax(part, param); }
API int mm_drum_param_default(int part, int param) { return drums::paramDefault(part, param); }
API const char* mm_drum_option_name(int part, int param, int option) { return drums::optionName(part, param, option); }

API int mm_param_count() { return P_COUNT; }
API const char* mm_param_key(int i) { return i >= 0 && i < P_COUNT ? kParams[i].key : ""; }
API float mm_param_default(int i) { return i >= 0 && i < P_COUNT ? kParams[i].def : 0; }
API void mm_param(int t, int id, float value) {
    WITH_TRACK(t, {
        if (id < 0 || id >= P_COUNT || tr->p[id] == value) break;
        tr->p[id] = value;
        if (id >= P_EQ_LOWCUT && id <= P_EQ_HIGH_FREQ) tr->eqDirty = true;
    });
}
API int mm_master_count() { return M_COUNT; }
API const char* mm_master_key(int i) { return i >= 0 && i < M_COUNT ? kMaster[i].key : ""; }
API float mm_master_default(int i) { return i >= 0 && i < M_COUNT ? kMaster[i].def : 0; }
API void mm_master(int id, float value) {
    start();
    if (id < 0 || id >= M_COUNT) return;
    master[id] = value;
    if (id == M_REVERB_SIZE) plate.setSize(value);
}
// Frames between a note starting and it leaving mm_render: the limiter's look-ahead.
API int mm_latency() { return fx::Limiter::W; }
API void mm_tempo(float bpm) { if (bpm >= 20 && bpm <= 400) tempo = bpm; }

API void mm_panic() {
    start();
    for (int t = 0; t < kTracks; t++) { tracks[t].synth.panic(); drums::panic(tracks[t].kit); tracks[t].sampler.panic(); }
}
API void mm_volume(float v) { volume = v < 0 ? 0 : v > 2 ? 2 : v; }
API int mm_active_voices() {
    start();
    int n = 0;
    for (int t = 0; t < kTracks; t++) n += mm_track_voices(t);
    return n;
}
API float* mm_left() { return outLeft; }
API float* mm_right() { return outRight; }
// Each track's peak in the last render call, after its fader.
API float* mm_track_peaks() { return trackPeaks; }
API float* mm_meters() { meters[5] = loudness.integrated(); return meters; }
API void mm_meters_reset() { start(); loudness.reset(); meters[6] = -120; meters[7] = 0; }

static void renderTrack(Track& tr, int n) {
    const float* p = tr.p;
    memset(tl, 0, n * sizeof(float));
    memset(tr2, 0, n * sizeof(float));
    memset(drumRev, 0, n * sizeof(float));
    bool sourceIdle;
    if (tr.drums) {
        sourceIdle = !drums::active(tr.kit);
        if (!sourceIdle) {
            drums::render(tr.kit, tl, tr2, drumRev, n);
            for (int i = 0; i < n; i++) { tl[i] *= kDrumGain; tr2[i] *= kDrumGain; drumRev[i] *= kDrumGain; }
        }
    } else if (tr.sampled) {
        sourceIdle = tr.sampler.idle();
        if (!sourceIdle) tr.sampler.render(tl, tr2, n);
    } else {
        sourceIdle = tr.synth.idle();
        if (!sourceIdle) {
            memset(mono, 0, n * sizeof(float));
            tr.synth.render(mono, n);
            memcpy(tl, mono, n * sizeof(float));
            memcpy(tr2, mono, n * sizeof(float));
        }
    }

    if (p[P_EQ_ON] > 0.5f) {
        if (tr.eqDirty) {
            tr.eq.set(p[P_EQ_LOWCUT], p[P_EQ_LOW], p[P_EQ_LOW_FREQ], p[P_EQ_MID], p[P_EQ_MID_FREQ], p[P_EQ_MID_Q], p[P_EQ_HIGH], p[P_EQ_HIGH_FREQ]);
            tr.eqDirty = false;
        }
        tr.eq.run(tl, tr2, n);
    }
    if (p[P_FILTER_ON] > 0.5f) tr.filter.run(tl, tr2, n, (int)p[P_FILTER_TYPE], p[P_FILTER_CUTOFF], p[P_FILTER_RESONANCE]);
    if (p[P_DRIVE_ON] > 0.5f) tr.drive.run(tl, tr2, n, p[P_DRIVE_AMOUNT], (int)p[P_DRIVE_TYPE], p[P_DRIVE_TONE], p[P_DRIVE_OUTPUT], p[P_DRIVE_MIX]);
    if (p[P_COMP_ON] > 0.5f) tr.comp.run(tl, tr2, n, p[P_COMP_THRESHOLD], p[P_COMP_RATIO], p[P_COMP_ATTACK], p[P_COMP_RELEASE], p[P_COMP_MAKEUP]);
    if (p[P_CHORUS_ON] > 0.5f) tr.chorus.run(tl, tr2, n, p[P_CHORUS_RATE], p[P_CHORUS_DEPTH], p[P_CHORUS_DELAY], p[P_CHORUS_WET], p[P_CHORUS_DRY]);
    if (p[P_PHASER_ON] > 0.5f) tr.phaser.run(tl, tr2, n, p[P_PHASER_RATE], p[P_PHASER_DEPTH], p[P_PHASER_FEEDBACK], p[P_PHASER_MIX]);
    const bool delayOn = p[P_DELAY_ON] > 0.5f;
    const float delaySamples = p[P_DELAY_TIME] * 60 / tempo * fx::kRate;
    if (delayOn) tr.delay.run(tl, tr2, n, delaySamples, p[P_DELAY_FEEDBACK], p[P_DELAY_MIX], p[P_DELAY_PINGPONG] > 0.5f, p[P_DELAY_TONE]);

    // Fader and pan (constant power, unity at centre), then the reverb send.
    float gain = p[P_MUTE] > 0.5f || p[P_VOLUME] <= -60 ? 0 : fx::dbToGain(p[P_VOLUME] + p[P_TRIM]);
    if (gain > 4) gain = 4;
    const float pan = fx::clampf(p[P_PAN], -1, 1);
    float wantL = gain, wantR = gain;
    if (pan != 0) {
        const float angle = (pan + 1) * 0.78539816f;
        wantL = gain * 1.41421356f * cosf(angle);
        wantR = gain * 1.41421356f * sinf(angle);
    }
    const float wantSend = fx::clampf(p[P_REVERB], 0, 1) * gain;
    if (tr.snap) { tr.left = wantL; tr.right = wantR; tr.send = wantSend; tr.snap = false; }
    const float stepL = (wantL - tr.left) / n, stepR = (wantR - tr.right) / n, stepS = (wantSend - tr.send) / n;
    float gl = tr.left, gr = tr.right, gs = tr.send, peak = 0, raw = 0;
    for (int i = 0; i < n; i++) {
        gl += stepL; gr += stepR; gs += stepS;
        const float a = tl[i], b = tr2[i];
        const float ra = fabsf(a) > fabsf(b) ? fabsf(a) : fabsf(b);
        if (ra > raw) raw = ra;
        const float l = a * gl, r = b * gr;
        busL[i] += l;
        busR[i] += r;
        busRev[i] += (a + b) * 0.5f * gs + drumRev[i] * gain;
        const float m = fabsf(l) > fabsf(r) ? fabsf(l) : fabsf(r);
        if (m > peak) peak = m;
    }
    tr.left = wantL; tr.right = wantR; tr.send = wantSend;
    if (peak > tr.peak) tr.peak = peak;

    // Sleep once the source has stopped and the effects have rung out.
    if (sourceIdle && raw < 1e-5f) {
        tr.quiet += n;
        const int limit = 13230 + (delayOn ? (int)(delaySamples * 2) : 0);
        if (tr.quiet > limit) tr.awake = false;
    } else {
        tr.quiet = 0;
    }
}

static void renderBlock(float* outL, float* outR, int n) {
    memset(busL, 0, n * sizeof(float));
    memset(busR, 0, n * sizeof(float));
    memset(busRev, 0, n * sizeof(float));
    for (int t = 0; t < kTracks; t++) {
        Track& tr = tracks[t];
        if (tr.awake) renderTrack(tr, n);
    }

    float sent = 0;
    for (int i = 0; i < n; i++) { const float a = fabsf(busRev[i]); if (a > sent) sent = a; }
    if (sent > 1e-7f) { plateAwake = true; plateQuiet = 0; }
    if (plateAwake) {
        memset(tl, 0, n * sizeof(float));
        memset(tr2, 0, n * sizeof(float));
        plate.run(busRev, tl, tr2, n, master[M_REVERB_DECAY], master[M_REVERB_PREDELAY], master[M_REVERB_DAMPING],
                  master[M_REVERB_LOWCUT], fx::clampf(master[M_REVERB_LEVEL], 0, 2));
        float out = 0;
        for (int i = 0; i < n; i++) {
            busL[i] += tl[i];
            busR[i] += tr2[i];
            const float a = fabsf(tl[i]) + fabsf(tr2[i]);
            if (a > out) out = a;
        }
        if (sent <= 1e-7f && out < 1e-6f) {
            plateQuiet += n;
            if (plateQuiet > 22050) plateAwake = false;
        } else {
            plateQuiet = 0;
        }
    }

    const float g = fx::dbToGain(master[M_GAIN]);
    float peakL = meters[0], peakR = meters[1];
    if (master[M_LIMITER_ON] > 0.5f) {
        const float drive = fx::dbToGain(master[M_LIMITER_DRIVE]);
        for (int i = 0; i < n; i++) { busL[i] *= g * drive; busR[i] *= g * drive; }
        limiter.run(busL, busR, n, master[M_LIMITER_CEILING], master[M_LIMITER_RELEASE]);
        if (limiter.reduction > meters[2]) meters[2] = limiter.reduction;
    } else {
        // Off: still through its delay line, so the output is always the same
        // 64 samples late and recorded notes line up either way.
        for (int i = 0; i < n; i++) { busL[i] *= g; busR[i] *= g; }
        limiter.run(busL, busR, n, 60, 100);
    }
    loudness.run(busL, busR, n);
    for (int i = 0; i < n; i++) {
        const float a = fabsf(busL[i]), b = fabsf(busR[i]);
        if (a > peakL) peakL = a;
        if (b > peakR) peakR = b;
        if (a > 1 || b > 1) meters[7] += 1;
        outL[i] = busL[i] * volume;
        outR[i] = busR[i] * volume;
    }
    meters[0] = peakL;
    meters[1] = peakR;
}

// Renders frames (at most 1024) into mm_left and mm_right; returns the peak
// heard (after the volume). Meters keep their highest values until read.
API float mm_render(int frames) {
    start();
    if (frames > 1024) frames = 1024;
    if (frames <= 0) return 0;
    for (int t = 0; t < kTracks; t++) tracks[t].peak = 0;
    meters[0] = meters[1] = meters[2] = 0;
    for (int at = 0; at < frames; at += kBlock) {
        const int n = frames - at < kBlock ? frames - at : kBlock;
        renderBlock(outLeft + at, outRight + at, n);
    }
    float peak = meters[0] > meters[1] ? meters[0] : meters[1];
    const float db = peak > 1e-6f ? 20 * log10f(peak) : -120;
    if (db > meters[6]) meters[6] = db;
    meters[3] = loudness.momentary;
    meters[4] = loudness.shortTerm;
    for (int t = 0; t < kTracks; t++) trackPeaks[t] = tracks[t].peak * volume;
    return peak * volume;
}
