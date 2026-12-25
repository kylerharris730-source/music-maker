// The engine's C interface, used by the WebAssembly build and native tools.
// A fixed bank of tracks, each an FM synth, the 808 kit, a sampler or a bus,
// then a chain of effect slots, volume, pan, sends and a reverb send; a shared
// plate; the master limiter and loudness meter. Nothing is allocated while
// rendering: an effect's state is made when it is first switched on.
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

// Each track's mixer settings, in the order app/src/audio/params.ts lists
// them, then its effect slots: kSlots of kSlotParams each, the first being
// the slot's on switch. A slot holds one effect of any type, so a chain can
// be in any order and use an effect more than once.
enum { P_TRIM, P_VOLUME, P_PAN, P_MUTE, P_REVERB, P_SEND1, P_SEND2, P_SEND3, P_SEND4, P_MIX };
static const int kSlots = 12, kSlotParams = 32, kSends = 4;
static const int P_COUNT = P_MIX + kSlots * kSlotParams;
struct ParamInfo { const char* key; float def; };
static const ParamInfo kMix[P_MIX] = {
    {"trim", 0}, {"volume", 0}, {"pan", 0}, {"mute", 0}, {"reverb", 0}, {"send1", 0}, {"send2", 0}, {"send3", 0}, {"send4", 0},
};

// Effect types and their settings, in the order params.ts lists them.
enum { FX_NONE, FX_EQ, FX_FILTER, FX_DRIVE, FX_COMP, FX_CHORUS, FX_PHASER, FX_DELAY, FX_PEQ, FX_REVERB, FX_UTILITY, FX_COUNT };
struct FxInfo { const char* name; int count; ParamInfo p[kSlotParams]; };
static const FxInfo kFx[FX_COUNT] = {
    {"", 0, {}},
    {"eq", 9, {{"on", 0}, {"lowcut", 20}, {"low", 0}, {"lowFreq", 120}, {"mid", 0}, {"midFreq", 1000}, {"midQ", 1}, {"high", 0}, {"highFreq", 6000}}},
    {"filter", 4, {{"on", 0}, {"type", 0}, {"cutoff", 2000}, {"resonance", 0.2f}}},
    {"drive", 6, {{"on", 0}, {"amount", 12}, {"type", 0}, {"tone", 12000}, {"output", -6}, {"mix", 1}}},
    {"comp", 7, {{"on", 0}, {"threshold", -18}, {"ratio", 4}, {"attack", 10}, {"release", 120}, {"makeup", 0}, {"sidechain", 0}}},
    {"chorus", 6, {{"on", 0}, {"rate", 0.27f}, {"depth", 2.8f}, {"delay", 15}, {"wet", 0.23f}, {"dry", 0.83f}}},
    {"phaser", 5, {{"on", 0}, {"rate", 0.4f}, {"depth", 0.7f}, {"feedback", 0.4f}, {"mix", 0.5f}}},
    {"delay", 7, {{"on", 0}, {"time", 0.75f}, {"feedback", 0.35f}, {"mix", 0.25f}, {"pingpong", 0}, {"tone", 6000}, {"dry", 1}}},
    {"peq", 31, {{"on", 0},
        {"b1On", 0}, {"b1Type", 0}, {"b1Freq", 40}, {"b1Gain", 0}, {"b1Q", 0.71f},
        {"b2On", 1}, {"b2Type", 2}, {"b2Freq", 120}, {"b2Gain", 0}, {"b2Q", 0.71f},
        {"b3On", 1}, {"b3Type", 3}, {"b3Freq", 500}, {"b3Gain", 0}, {"b3Q", 1},
        {"b4On", 1}, {"b4Type", 3}, {"b4Freq", 2500}, {"b4Gain", 0}, {"b4Q", 1},
        {"b5On", 1}, {"b5Type", 5}, {"b5Freq", 8000}, {"b5Gain", 0}, {"b5Q", 0.71f},
        {"b6On", 0}, {"b6Type", 6}, {"b6Freq", 16000}, {"b6Gain", 0}, {"b6Q", 0.71f}}},
    {"reverb", 8, {{"on", 0}, {"decay", 0.6f}, {"size", 1}, {"predelay", 20}, {"damping", 6000}, {"lowcut", 200}, {"mix", 0.3f}, {"dry", 1}}},
    {"utility", 5, {{"on", 0}, {"gain", 0}, {"width", 1}, {"invert", 0}, {"monoBelow", 20}}},
};
static const int kClassic = 7;    // a new track's chain: EQ, filter, drive, compressor, chorus, phaser, delay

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

// One effect slot. Its state is made the first time the effect is switched
// on (a delay holds 0.7 MB), not while rendering.
struct Slot {
    int type;
    float* p;
    void* state;
    bool dirty;
};
static void* newState(int type) {
    switch (type) {
    case FX_EQ: return new fx::Eq();
    case FX_FILTER: return new fx::Filter();
    case FX_DRIVE: return new fx::Drive();
    case FX_COMP: return new fx::Compressor();
    case FX_CHORUS: return new fx::Chorus();
    case FX_PHASER: return new fx::Phaser();
    case FX_DELAY: return new fx::Delay();
    case FX_PEQ: return new fx::ParametricEq();
    case FX_REVERB: return new fx::Reverb();
    case FX_UTILITY: return new fx::Utility();
    }
    return 0;
}
static void freeState(int type, void* s) {
    if (!s) return;
    switch (type) {
    case FX_EQ: delete (fx::Eq*)s; break;
    case FX_FILTER: delete (fx::Filter*)s; break;
    case FX_DRIVE: delete (fx::Drive*)s; break;
    case FX_COMP: delete (fx::Compressor*)s; break;
    case FX_CHORUS: delete (fx::Chorus*)s; break;
    case FX_PHASER: delete (fx::Phaser*)s; break;
    case FX_DELAY: delete (fx::Delay*)s; break;
    case FX_PEQ: delete (fx::ParametricEq*)s; break;
    case FX_REVERB: delete (fx::Reverb*)s; break;
    case FX_UTILITY: delete (fx::Utility*)s; break;
    }
}

struct Track {
    fm::Synth synth;
    drums::Kit kit;
    smp::Sampler sampler;
    bool drums;
    bool sampled;                // a sampler or audio track
    bool bus;                    // plays only what other tracks route or send to it
    float p[P_COUNT];
    Slot slots[kSlots];
    int out;                     // the bus it plays into, or -1 for the master
    int sendTo[kSends];          // buses its sends feed, or -1
    bool sendPre[kSends];        // before the fader
    float left, right, send;     // gains now; they ramp to the targets over one block
    float sendGain[kSends];
    float inL[kBlock], inR[kBlock];   // what comes in for this block: a bus's tracks, or a live input
    bool hasInput;
    float keyL[kBlock], keyR[kBlock]; // after the effects, before the fader: what a sidechain hears
    bool keyLive;                // rendered in this block
    bool awake;                  // sounding, or its effects still ringing
    bool snap;                   // just woken: take the gains at once, no ramp from stale ones
    int quiet;                   // samples of silence since the source stopped
    float peak;
    float reduction;             // most compression in its chain this render call, dB
};
static Track tracks[kTracks];
static int order[kTracks];       // the order tracks render in: sources before the buses they feed
static int orderCount = 0;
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
static float tl[kBlock], tr2[kBlock], mono[kBlock], drumRev[kBlock], silence[kBlock];
static float trackPeaks[kTracks], trackReductions[kTracks];
// peakL, peakR, limiter reduction dB, momentary, short-term, integrated LUFS,
// highest peak dBFS since reset, samples over full scale since reset.
static float meters[8];
static float volume = 0.8f;
static bool started = false;
// The analyser's tap: one track after its effects (-2: the master), mono.
static const int kScope = 4096;
static float scope[kScope];
static int scopeTrack = -1, scopeAt = 0;

static void setType(Track& tr, int s, int type) {
    Slot& sl = tr.slots[s];
    if (type < 0 || type >= FX_COUNT) type = FX_NONE;
    if (sl.type == type) return;
    freeState(sl.type, sl.state);
    sl.state = 0;
    sl.type = type;
    sl.dirty = true;
    for (int i = 0; i < kSlotParams; i++) sl.p[i] = i < kFx[type].count ? kFx[type].p[i].def : 0;
}

static void start() {
    if (started) return;
    started = true;
    for (int t = 0; t < kTracks; t++) {
        Track& tr = tracks[t];
        for (int i = 0; i < P_MIX; i++) tr.p[i] = kMix[i].def;
        for (int s = 0; s < kSlots; s++) {
            tr.slots[s].p = tr.p + P_MIX + s * kSlotParams;
            tr.slots[s].type = -1;
            tr.slots[s].state = 0;
            setType(tr, s, s < kClassic ? s + 1 : FX_NONE);
        }
        tr.out = -1;
        for (int k = 0; k < kSends; k++) { tr.sendTo[k] = -1; tr.sendPre[k] = false; tr.sendGain[k] = 0; }
        tr.left = tr.right = 1;
        tr.send = 0;
        drums::init(tr.kit);
        order[t] = t;
    }
    orderCount = kTracks;
    for (int i = 0; i < M_COUNT; i++) master[i] = kMaster[i].def;
    plate.setSize(1);
    meters[6] = -120;
}
static Track* track(int t) {
    start();
    return t >= 0 && t < kTracks ? &tracks[t] : 0;
}
#define WITH_TRACK(t, body) do { Track* tr = track(t); if (tr) { body; } } while (0)
static void wake(Track& tr) {
    if (!tr.awake) tr.snap = true;
    tr.awake = true;
    tr.quiet = 0;
}

API int mm_sample_rate() { return fm::kSampleRate; }
API int mm_max_tracks() { return kTracks; }
API uint8_t* mm_patch_buffer() { return patchIn; }
API void mm_load_patch(int t) { WITH_TRACK(t, tr->synth.setPatch(patchIn)); }
API void mm_op_mask(int t, int mask) { WITH_TRACK(t, tr->synth.setOpMask(mask)); }
API void mm_set_model(int t, int model) { WITH_TRACK(t, tr->synth.setModel(model ? fm::MODEL_CLEAN : fm::MODEL_FM1)); }

API void mm_note_on(int t, int note, int velocity) {
    WITH_TRACK(t, {
        if (tr->bus) break;
        wake(*tr);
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
    if (tr->bus) return 0;
    if (tr->drums) return drums::active(tr->kit) ? 1 : 0;
    return tr->sampled ? tr->sampler.activeVoices() : tr->synth.activeVoices();
}

// 0: FM synth, 1: 808 kit, 2: sampler (sampler and audio tracks), 3: bus.
API void mm_track_kind(int t, int kind) {
    WITH_TRACK(t, {
        tr->synth.panic();
        drums::panic(tr->kit);
        tr->sampler.panic();
        tr->drums = kind == 1;
        tr->sampled = kind == 2;
        tr->bus = kind == 3;
        tr->hasInput = false;
        memset(tr->inL, 0, sizeof tr->inL);
        memset(tr->inR, 0, sizeof tr->inR);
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
// Timeline clips on an audio track, by a key the player picks. fromFrame may
// lie before 0, for a clip that starts partway through the block.
API void mm_clip_play(int t, int key, int sample, int fromFrame, float gainDb) {
    WITH_TRACK(t, {
        wake(*tr);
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

// Parameters by id: the mixer's, then each slot's. Keys name the slots as a
// new track has them (the classic chain), for tests and tools.
API int mm_param_count() { return P_COUNT; }
API int mm_mix_count() { return P_MIX; }
API int mm_fx_slots() { return kSlots; }
API int mm_fx_slot_params() { return kSlotParams; }
API int mm_fx_type_count() { return FX_COUNT; }
API const char* mm_fx_name(int type) { return type >= 0 && type < FX_COUNT ? kFx[type].name : ""; }
API int mm_fx_param_count(int type) { return type >= 0 && type < FX_COUNT ? kFx[type].count : 0; }
API const char* mm_fx_param_key(int type, int i) { return type >= 0 && type < FX_COUNT && i >= 0 && i < kFx[type].count ? kFx[type].p[i].key : ""; }
API float mm_fx_param_default(int type, int i) { return type >= 0 && type < FX_COUNT && i >= 0 && i < kFx[type].count ? kFx[type].p[i].def : 0; }
static char keyText[64];
API const char* mm_param_key(int i) {
    if (i < 0 || i >= P_COUNT) return "";
    if (i < P_MIX) return kMix[i].key;
    const int s = (i - P_MIX) / kSlotParams, k = (i - P_MIX) % kSlotParams, type = s < kClassic ? s + 1 : 0;
    if (k >= kFx[type].count) return "";
    int n = 0;
    for (const char* c = kFx[type].name; *c && n < 30; c++) keyText[n++] = *c;
    keyText[n++] = '.';
    for (const char* c = kFx[type].p[k].key; *c && n < 62; c++) keyText[n++] = *c;
    keyText[n] = 0;
    return keyText;
}
API float mm_param_default(int i) {
    if (i < 0 || i >= P_COUNT) return 0;
    if (i < P_MIX) return kMix[i].def;
    const int s = (i - P_MIX) / kSlotParams, k = (i - P_MIX) % kSlotParams, type = s < kClassic ? s + 1 : 0;
    return k < kFx[type].count ? kFx[type].p[k].def : 0;
}
API void mm_param(int t, int id, float value) {
    WITH_TRACK(t, {
        if (id < 0 || id >= P_COUNT || tr->p[id] == value) break;
        tr->p[id] = value;
        if (id < P_MIX) break;
        Slot& sl = tr->slots[(id - P_MIX) / kSlotParams];
        sl.dirty = true;
        if ((id - P_MIX) % kSlotParams == 0 && value > 0.5f && !sl.state) sl.state = newState(sl.type);
    });
}
// A slot's effect type; its settings go back to that type's defaults.
API void mm_fx_type(int t, int slot, int type) {
    WITH_TRACK(t, {
        if (slot < 0 || slot >= kSlots) break;
        setType(*tr, slot, type);
    });
}
// Routing: the bus a track plays into (-1: the master), and its sends.
API void mm_output(int t, int bus) { WITH_TRACK(t, tr->out = bus >= 0 && bus < kTracks && bus != t ? bus : -1); }
API void mm_send(int t, int k, int bus, int pre) {
    WITH_TRACK(t, {
        if (k < 0 || k >= kSends) break;
        tr->sendTo[k] = bus >= 0 && bus < kTracks && bus != t ? bus : -1;
        tr->sendPre[k] = pre != 0;
    });
}
// The order tracks render in, so a bus hears this block's sources and a
// sidechain this block's key: mm_order_count(n), then mm_order(i, track).
API void mm_order_count(int n) { start(); orderCount = n < 0 ? 0 : n > kTracks ? kTracks : n; }
API void mm_order(int i, int t) { start(); if (i >= 0 && i < kTracks && t >= 0 && t < kTracks) order[i] = t; }
// The analyser: a track after its effects, -2 for the master, -1 for none.
API void mm_scope(int t) { start(); scopeTrack = t; }
API float* mm_scope_buffer() { return scope; }
API int mm_scope_at() { return scopeAt; }
API int mm_scope_size() { return kScope; }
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
// Each track's most compression (dB) in the last render call.
API float* mm_track_reductions() { return trackReductions; }
API float* mm_meters() { meters[5] = loudness.integrated(); return meters; }
API void mm_meters_reset() { start(); loudness.reset(); meters[6] = -120; meters[7] = 0; }

static void toScope(const float* l, const float* r, int n) {
    for (int i = 0; i < n; i++) {
        scope[scopeAt] = (l[i] + r[i]) * 0.5f;
        if (++scopeAt == kScope) scopeAt = 0;
    }
}

// Runs a track's effects on tl and tr2. Returns how long they ring on, in samples.
static int runChain(Track& tr, int n) {
    int tail = 0;
    float most = 0;
    for (int s = 0; s < kSlots; s++) {
        Slot& sl = tr.slots[s];
        const float* q = sl.p;
        if (!sl.type || q[0] <= 0.5f || !sl.state) continue;
        switch (sl.type) {
        case FX_EQ: {
            fx::Eq& eq = *(fx::Eq*)sl.state;
            if (sl.dirty) { eq.set(q[1], q[2], q[3], q[4], q[5], q[6], q[7], q[8]); sl.dirty = false; }
            eq.run(tl, tr2, n);
            break;
        }
        case FX_FILTER: ((fx::Filter*)sl.state)->run(tl, tr2, n, (int)q[1], q[2], q[3]); break;
        case FX_DRIVE: ((fx::Drive*)sl.state)->run(tl, tr2, n, q[1], (int)q[2], q[3], q[4], q[5]); break;
        case FX_COMP: {
            fx::Compressor& c = *(fx::Compressor*)sl.state;
            const int key = (int)q[6] - 1;
            const float* kl = 0; const float* kr = 0;
            if (key >= 0 && key < kTracks) {
                const Track& src = tracks[key];
                // Not rendered yet this block (it comes later in the order):
                // its last block, 3 ms late, unless it has gone quiet.
                const bool live = src.keyLive || src.awake;
                kl = live ? src.keyL : silence;
                kr = live ? src.keyR : silence;
            }
            c.run(tl, tr2, n, q[1], q[2], q[3], q[4], q[5], kl, kr);
            if (c.reduction > most) most = c.reduction;
            break;
        }
        case FX_CHORUS: ((fx::Chorus*)sl.state)->run(tl, tr2, n, q[1], q[2], q[3], q[4], q[5]); break;
        case FX_PHASER: ((fx::Phaser*)sl.state)->run(tl, tr2, n, q[1], q[2], q[3], q[4]); break;
        case FX_DELAY: {
            const float samples = q[1] * 60 / tempo * fx::kRate;
            ((fx::Delay*)sl.state)->run(tl, tr2, n, samples, q[2], q[3], q[4] > 0.5f, q[5], q[6]);
            tail += (int)(samples * (2 + 20 * q[2]));
            break;
        }
        case FX_PEQ: {
            fx::ParametricEq& eq = *(fx::ParametricEq*)sl.state;
            if (sl.dirty) { eq.set(q + 1); sl.dirty = false; }
            eq.run(tl, tr2, n);
            break;
        }
        case FX_REVERB:
            ((fx::Reverb*)sl.state)->run(tl, tr2, n, q[1], q[2], q[3], q[4], q[5], q[6], q[7]);
            tail += 6 * 44100;
            break;
        case FX_UTILITY: ((fx::Utility*)sl.state)->run(tl, tr2, n, q[1], q[2], (int)q[3], q[4]); break;
        }
    }
    if (most > tr.reduction) tr.reduction = most;
    return tail;
}

static void into(Track& bus, const float* l, const float* r, float from, float to, int n) {
    if (from == 0 && to == 0) return;
    const float step = (to - from) / n;
    float g = from;
    for (int i = 0; i < n; i++) { g += step; bus.inL[i] += l[i] * g; bus.inR[i] += r[i] * g; }
    if (!bus.hasInput) { bus.hasInput = true; wake(bus); }
}

static void renderTrack(int index, int n) {
    Track& tr = tracks[index];
    const float* p = tr.p;
    memset(tl, 0, n * sizeof(float));
    memset(tr2, 0, n * sizeof(float));
    memset(drumRev, 0, n * sizeof(float));
    bool sourceIdle;
    if (tr.bus) {
        sourceIdle = !tr.hasInput;
        if (tr.hasInput) {
            memcpy(tl, tr.inL, n * sizeof(float));
            memcpy(tr2, tr.inR, n * sizeof(float));
            memset(tr.inL, 0, sizeof tr.inL);
            memset(tr.inR, 0, sizeof tr.inR);
            tr.hasInput = false;
        }
    } else if (tr.drums) {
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
    // A microphone or instrument being listened to through this track's effects.
    if (!tr.bus && tr.hasInput) {
        sourceIdle = false;
        for (int i = 0; i < n; i++) { tl[i] += tr.inL[i]; tr2[i] += tr.inR[i]; }
        memset(tr.inL, 0, sizeof tr.inL);
        memset(tr.inR, 0, sizeof tr.inR);
        tr.hasInput = false;
    }

    const int tail = runChain(tr, n);
    memcpy(tr.keyL, tl, n * sizeof(float));
    memcpy(tr.keyR, tr2, n * sizeof(float));
    tr.keyLive = true;
    if (scopeTrack == index) toScope(tl, tr2, n);

    // Fader and pan (constant power, unity at centre), then the sends.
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
    const bool muted = p[P_MUTE] > 0.5f;
    float wantSends[kSends];
    for (int k = 0; k < kSends; k++)
        wantSends[k] = tr.sendTo[k] < 0 ? 0 : fx::clampf(p[P_SEND1 + k], 0, 1) * (tr.sendPre[k] ? (muted ? 0 : 1) : gain);
    if (tr.snap) {
        tr.left = wantL; tr.right = wantR; tr.send = wantSend;
        for (int k = 0; k < kSends; k++) tr.sendGain[k] = wantSends[k];
        tr.snap = false;
    }
    // Sends take the signal before the pan.
    for (int k = 0; k < kSends; k++) {
        const int to = tr.sendTo[k];
        if (to >= 0 && to != index && tracks[to].bus) into(tracks[to], tl, tr2, tr.sendGain[k], wantSends[k], n);
        tr.sendGain[k] = wantSends[k];
    }
    Track* dest = tr.out >= 0 && tr.out != index && tracks[tr.out].bus ? &tracks[tr.out] : 0;
    float* outL = dest ? dest->inL : busL;
    float* outR = dest ? dest->inR : busR;
    const float stepL = (wantL - tr.left) / n, stepR = (wantR - tr.right) / n, stepS = (wantSend - tr.send) / n;
    float gl = tr.left, gr = tr.right, gs = tr.send, peak = 0, raw = 0;
    for (int i = 0; i < n; i++) {
        gl += stepL; gr += stepR; gs += stepS;
        const float a = tl[i], b = tr2[i];
        const float ra = fabsf(a) > fabsf(b) ? fabsf(a) : fabsf(b);
        if (ra > raw) raw = ra;
        const float l = a * gl, r = b * gr;
        outL[i] += l;
        outR[i] += r;
        busRev[i] += (a + b) * 0.5f * gs + drumRev[i] * gain;
        const float m = fabsf(l) > fabsf(r) ? fabsf(l) : fabsf(r);
        if (m > peak) peak = m;
    }
    if (dest && peak > 0 && !dest->hasInput) { dest->hasInput = true; wake(*dest); }
    tr.left = wantL; tr.right = wantR; tr.send = wantSend;
    if (peak > tr.peak) tr.peak = peak;

    // Sleep once the source has stopped and the effects have rung out.
    if (sourceIdle && raw < 1e-5f) {
        tr.quiet += n;
        if (tr.quiet > 13230 + tail) tr.awake = false;
    } else {
        tr.quiet = 0;
    }
}

static void renderBlock(float* outL, float* outR, int n) {
    memset(busL, 0, n * sizeof(float));
    memset(busR, 0, n * sizeof(float));
    memset(busRev, 0, n * sizeof(float));
    for (int t = 0; t < kTracks; t++) tracks[t].keyLive = false;
    for (int i = 0; i < orderCount; i++) {
        const int t = order[i];
        if (tracks[t].awake) renderTrack(t, n);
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
    if (scopeTrack == -2) toScope(busL, busR, n);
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

// A live input for a track: write up to a block (128 frames) into the buffer,
// left then right, then hand them to the track before rendering that block.
// They go through its effects, fader and sends.
static float inputBuffer[2 * kBlock];
API float* mm_input_buffer() { return inputBuffer; }
API void mm_input(int track, int frames) {
    if (track < 0 || track >= kTracks || tracks[track].bus) return;
    start();
    Track& tr = tracks[track];
    if (frames > kBlock) frames = kBlock;
    for (int i = 0; i < frames; i++) { tr.inL[i] += inputBuffer[i]; tr.inR[i] += inputBuffer[kBlock + i]; }
    if (!tr.hasInput) { tr.hasInput = true; wake(tr); }
}

// Renders frames (at most 1024) into mm_left and mm_right; returns the peak
// heard (after the volume). Meters keep their highest values until read.
API float mm_render(int frames) {
    start();
    if (frames > 1024) frames = 1024;
    if (frames <= 0) return 0;
    for (int t = 0; t < kTracks; t++) tracks[t].peak = tracks[t].reduction = 0;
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
    for (int t = 0; t < kTracks; t++) { trackPeaks[t] = tracks[t].peak * volume; trackReductions[t] = tracks[t].reduction; }
    return peak * volume;
}
