#include "rack.h"
#include <math.h>
#include <new>
#include <string.h>

namespace rack {

static const float kRate = 44100.0f, kPi = 3.14159265f;
static const float kC4 = 261.6255653f;
static const int kPluckLine = 2560;            // down to 18 Hz
static const int kDelayLine = 5632;            // 100 ms, and 20 more of modulation

// ---- the modules' settings, in the order app/src/audio/rack.ts lists them --------

static const Info kInfo[TYPES] = {
    {"", 0, 0, 0, {}},
    {"keys", 0, 5, 2, {{"mode", 0, 0, 1, true}, {"glide", 0, 0, 1000, false}}},
    {"input", 0, 1, 0, {}},
    {"knobs", 0, 4, 0, {}},
    {"osc", 3, 1, 9, {{"wave", 2, 0, 3, true}, {"semi", 0, -36, 36, true}, {"fine", 0, -50, 50, false}, {"width", 0.5f, 0.05f, 0.95f, false},
        {"fmAmt", 12, 0, 48, false}, {"widthAmt", 0.3f, 0, 0.5f, false}, {"unison", 1, 1, 7, true}, {"detune", 15, 0, 100, false}, {"spread", 0.7f, 0, 1, false}}},
    {"wave", 3, 1, 9, {{"table", 0, 0, 7, true}, {"semi", 0, -36, 36, true}, {"fine", 0, -50, 50, false}, {"position", 0, 0, 1, false},
        {"posAmt", 0.5f, -1, 1, false}, {"fmAmt", 12, 0, 48, false}, {"unison", 1, 1, 7, true}, {"detune", 15, 0, 100, false}, {"spread", 0.7f, 0, 1, false}}},
    {"chip", 1, 1, 5, {{"wave", 2, 0, 5, true}, {"semi", 0, -36, 36, true}, {"fine", 0, -50, 50, false}, {"arp", 0, 0, 5, true}, {"arpRate", 30, 4, 60, false}}},
    {"pluck", 3, 1, 7, {{"semi", 0, -36, 36, true}, {"fine", 0, -50, 50, false}, {"decay", 3, 0.05f, 20, false}, {"bright", 0.6f, 0, 1, false},
        {"pick", 0.2f, 0.02f, 0.5f, false}, {"soft", 0.2f, 0, 1, false}, {"damp", 200, 10, 5000, false}}},
    {"op", 2, 1, 4, {{"ratio", 1, 0.25f, 16, false}, {"fine", 0, -50, 50, false}, {"index", 2, 0, 12, false}, {"feedback", 0, 0, 1, false}}},
    {"noise", 0, 1, 1, {{"colour", 0, 0, 2, true}}},
    {"filter", 3, 1, 7, {{"type", 1, 0, 6, true}, {"cutoff", 1200, 20, 20000, false}, {"resonance", 0.2f, 0, 1, false}, {"amt1", 3, -8, 8, false},
        {"amt2", 1, -8, 8, false}, {"key", 0, 0, 1, false}, {"drive", 0, 0, 24, false}}},
    {"env", 1, 1, 5, {{"attack", 3, 0.1f, 10000, false}, {"decay", 400, 1, 20000, false}, {"sustain", 0.6f, 0, 1, false}, {"release", 250, 1, 20000, false}, {"velocity", 0.3f, 0, 1, false}}},
    {"lfo", 0, 2, 5, {{"wave", 0, 0, 5, true}, {"rate", 4, 0.01f, 40, false}, {"sync", 0, 0, 16, true}, {"delay", 0, 0, 5000, false}, {"start", 0, 0, 1, true}}},
    {"seq", 1, 2, 11, {{"steps", 4, 1, 8, true}, {"rate", 0.25f, 0.125f, 4, true}, {"length", 0.6f, 0.05f, 1, false}, {"s1", 0, -24, 24, true}, {"s2", 0, -24, 24, true},
        {"s3", 0, -24, 24, true}, {"s4", 0, -24, 24, true}, {"s5", 0, -24, 24, true}, {"s6", 0, -24, 24, true}, {"s7", 0, -24, 24, true}, {"s8", 0, -24, 24, true}}},
    {"amp", 2, 1, 2, {{"gain", 0, -60, 12, false}, {"pan", 0, -1, 1, false}}},
    {"mix", 4, 1, 4, {{"a", 0.7f, 0, 1.5f, false}, {"b", 0.7f, 0, 1.5f, false}, {"c", 0.7f, 0, 1.5f, false}, {"d", 0.7f, 0, 1.5f, false}}},
    {"shaper", 2, 1, 4, {{"type", 0, 0, 4, true}, {"drive", 12, 0, 36, false}, {"amt", 12, -24, 24, false}, {"output", -6, -24, 6, false}}},
    {"delay", 2, 1, 5, {{"time", 12, 0.1f, 100, false}, {"amt", 2, 0, 20, false}, {"feedback", 0.3f, -0.98f, 0.98f, false}, {"tone", 8000, 200, 20000, false}, {"mix", 0.5f, 0, 1, false}}},
    {"math", 2, 1, 5, {{"mode", 0, 0, 2, true}, {"a", 1, -2, 2, false}, {"b", 1, -2, 2, false}, {"offset", 0, -2, 2, false}, {"smooth", 0, 0, 1000, false}}},
    {"out", 1, 1, 2, {{"level", -12, -48, 12, false}, {"spread", 0, 0, 1, false}}},
};
const Info& info(int type) { return kInfo[type > 0 && type < TYPES ? type : 0]; }

// ---- small maths -----------------------------------------------------------------

static inline float clampf(float x, float a, float b) { return x < a ? a : x > b ? b : x; }
static inline float dbGain(float db) { return db <= -60 ? 0 : powf(10.0f, db / 20); }

// 2^x, to about 1 part in 10^5 (0.02 cents): enough for pitch, and quick enough for every sample.
static inline float exp2f_(float x) {
    x = clampf(x, -30, 30);
    const int i = (int)(x + 64) - 64;               // rounds down
    const float f = x - i;
    const float m = 1 + f * (0.69314718f + f * (0.24022651f + f * (0.05550411f + f * (0.00961813f + f * 0.00133336f))));
    union { float f; int32_t i; } u;
    u.i = (i + 127) << 23;
    return m * u.f;
}

static const int kSine = 2048;
static float sine_[kSine + 1];
static bool sineMade = false;
static inline float sinTurn(float turns) {          // sin(2 pi turns)
    int whole = (int)turns; if (turns < whole) whole--;
    turns -= whole;
    const float p = turns * kSine;
    const int i = (int)p;
    const float f = p - i;
    const int k = i >= kSine ? 0 : i;
    return sine_[k] + (sine_[k + 1] - sine_[k]) * f;
}

static inline float next01(uint32_t& r) { r = r * 1664525u + 1013904223u; return (float)(r >> 8) / 16777216.0f; }
static inline float nextNoise(uint32_t& r) { return next01(r) * 2 - 1; }

static inline float softClip(float x) { x = clampf(x, -3, 3); return x * (27 + x * x) / (27 + 9 * x * x); }

// Rounds off a jump at phase 0, so it does not alias (PolyBLEP).
static inline float blep(float t, float dt) {
    if (t < dt) { t /= dt; return t + t - t * t - 1; }
    if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
    return 0;
}

// ---- wavetables ------------------------------------------------------------------
// Eight tables of eight frames, each added up from harmonics, with a copy per
// octave that holds only what fits under half the sample rate.
static const int kTables = 8, kFrames = 8, kTableSize = 1024, kLevels = 9, kHarmonics = 256;
static float* tables_[kTables];

static float harmonic(int table, float t, int h) {
    const float x = (float)h;
    switch (table) {
    case 0: {                                        // Basic: sine, triangle, saw, square
        const float sine = h == 1 ? 1.0f : 0, tri = h & 1 ? ((h >> 1) & 1 ? -0.81f : 0.81f) / (x * x) : 0, saw = 0.6f / x, square = h & 1 ? 1.1f / x : 0;
        const float f = t * 3;
        const float from = f < 1 ? sine : f < 2 ? tri : saw, to = f < 1 ? tri : f < 2 ? saw : square;
        const float k = f - (f < 1 ? 0 : f < 2 ? 1 : 2);
        return from + (to - from) * k;
    }
    case 1: { const float top = powf(2.0f, t * 7.5f); return (1 / x) / (1 + powf(x / top, 6)); }      // Opening: a saw let in from the bottom
    case 2: {                                        // Voice: u, o, a, e, i
        static const float f1[5] = {300, 450, 780, 530, 280}, f2[5] = {780, 900, 1200, 1850, 2300}, f3[5] = {2300, 2500, 2600, 2600, 3000};
        const float f = t * 4; const int i = f >= 4 ? 3 : (int)f; const float k = f - i, hz = x * 130.8f;
        const float a = f1[i] + (f1[i + 1] - f1[i]) * k, b = f2[i] + (f2[i + 1] - f2[i]) * k, c = f3[i] + (f3[i + 1] - f3[i]) * k;
        const float p = (hz - a) / 110, q = (hz - b) / 140, r = (hz - c) / 200;
        return expf(-p * p) + 0.55f * expf(-q * q) + 0.3f * expf(-r * r) + 0.12f / x;
    }
    case 3: {                                        // Organ: more drawbars out as it goes
        static const int bar[9] = {1, 2, 3, 4, 6, 8, 10, 12, 16};
        for (int i = 0; i < 9; i++) if (bar[i] == h) return clampf(t * 8 - i + 1.2f, 0, 1) * (i ? 0.7f : 1);
        return 0;
    }
    case 4: {                                        // Bell: a few far-apart harmonics
        static const int part[8] = {1, 3, 5, 9, 14, 19, 27, 38};
        for (int i = 0; i < 8; i++) if (part[i] == h) { const float d = (i - t * 6) * 0.55f; return (i == 0 ? 0.5f : 0) + expf(-d * d); }
        return 0;
    }
    case 5: { const float top = 2 + t * 38, d = (x - top) / (1.5f + t * 3); return (h == 1 ? 0.7f : 0) + 0.8f * expf(-d * d); }   // Glass: a band that climbs
    case 6: {                                        // Digital: a new spectrum in every frame
        uint32_t r = (uint32_t)(h * 7919 + (int)(t * 7 + 0.5f) * 104729 + 17);
        next01(r); next01(r);
        const float v = next01(r);
        return (h == 1 ? 0.8f : 0) + (v > 0.55f ? v : 0) / sqrtf(x) * (h < 64 ? 1 : 0.3f);
    }
    default: { const float w = 0.5f - t * 0.45f; return sinf(kPi * x * w) / x; }     // Pulse: square to thin
    }
}

static const float* table(int t) {
    if (tables_[t]) return tables_[t];
    const int stride = kTableSize + 1;
    float* data = new (std::nothrow) float[kFrames * kLevels * stride];
    if (!data) return 0;
    float wave[kTableSize];
    for (int f = 0; f < kFrames; f++) {
        memset(wave, 0, sizeof wave);
        // Level 8 holds one harmonic, 7 two, ... 0 all 256.
        int level = kLevels - 1, upTo = 1;
        for (int h = 1; h <= kHarmonics; h++) {
            const float a = harmonic(t, f / (float)(kFrames - 1), h);
            uint32_t r = (uint32_t)(h * 2654435761u + 5);
            const int shift = t == 6 ? (int)(next01(r) * kTableSize) : 0;
            if (fabsf(a) > 1e-5f) for (int i = 0; i < kTableSize; i++) wave[i] += a * sine_[((i * h + shift) & (kTableSize - 1)) * (kSine / kTableSize)];
            if (h == upTo) {
                memcpy(data + (f * kLevels + level) * stride, wave, sizeof wave);
                upTo *= 2; level--;
            }
        }
        // Frames even in loudness, and none over full scale.
        double e = 0; float top = 0;
        for (int i = 0; i < kTableSize; i++) { e += wave[i] * wave[i]; top = fmaxf(top, fabsf(wave[i])); }
        const float g = fminf(0.5f / sqrtf((float)(e / kTableSize) + 1e-9f), 1.0f / (top + 1e-9f));
        for (int l = 0; l < kLevels; l++) {
            float* w = data + (f * kLevels + l) * stride;
            for (int i = 0; i < kTableSize; i++) w[i] *= g;
            w[kTableSize] = w[0];
        }
    }
    return tables_[t] = data;
}

// ---- loading a patch -----------------------------------------------------------------

Rack::Rack() {
    if (!sineMade) { for (int i = 0; i <= kSine; i++) sine_[i] = sinf(2 * kPi * i / kSine); sine_[kSine] = sine_[0] = 0; sineMade = true; }
    moduleCount_ = cableCount_ = 0;
    looped_ = false;
    memSize_ = 0;
    states_ = 0; mem_ = 0; kept_ = 0;
    voicesMade_ = 0;
    memset(voices_, 0, sizeof voices_);
    memset(target_, 0, sizeof target_); memset(p_, 0, sizeof p_);
    memset(lfo_, 0, sizeof lfo_);
    memset(type_, 0, sizeof type_);
    heldCount_ = 0; lastPitch_ = 0;
    pedal_ = mono_ = any_ = false;
    glide_ = 0; bendRange_ = 2;
    bend_ = mod_ = 0; tempo_ = 120;
    clock_ = 0;
    releaseFrames_ = 441; tailFrames_ = 441; gated_ = true;
    tapModule_ = -1; tapSize_ = 0; tapRing_ = 0; tapAt_ = 0;
    newest_ = 0;
    memset(made_, 0, sizeof made_);
}
Rack::~Rack() { free(); }
void Rack::free() {
    delete[] states_; delete[] mem_; delete[] kept_;
    states_ = 0; mem_ = 0; kept_ = 0;
}

bool Rack::same(const float* d) const {
    if ((int)d[0] != moduleCount_ || (int)d[1] != cableCount_ || !states_) return false;
    for (int m = 0; m < moduleCount_; m++) if ((int)d[2 + m * (1 + kParams)] != type_[m]) return false;
    const float* c = d + 2 + moduleCount_ * (1 + kParams);
    for (int i = 0; i < cableCount_; i++) for (int k = 0; k < 4; k++) if ((int)c[i * 4 + k] != cable_[i][k]) return false;
    return true;
}

void Rack::load(const float* d) {
    const bool keep = same(d);
    if (!keep) build(d);
    for (int m = 0; m < moduleCount_; m++) {
        const Info& f = info(type_[m]);
        for (int k = 0; k < kParams; k++) {
            const float v = d[3 + m * (1 + kParams) + k];
            target_[m][k] = k < f.params ? clampf(v == v ? v : f.p[k].def, f.p[k].min, f.p[k].max) : 0;
            if (!keep || (k < f.params && f.p[k].step)) p_[m][k] = target_[m][k];
        }
        if (type_[m] == WAVE) table((int)p_[m][0]);
    }
    timing();
}

void Rack::build(const float* d) {
    free();
    moduleCount_ = (int)clampf(d[0], 0, kModules);
    for (int m = 0; m < moduleCount_; m++) { const int t = (int)d[2 + m * (1 + kParams)]; type_[m] = t > 0 && t < TYPES ? t : NONE; }
    const float* c = d + 2 + (int)d[0] * (1 + kParams);
    const int wanted = (int)clampf(d[1], 0, kCables);
    for (int m = 0; m < kModules; m++) for (int i = 0; i < kIns; i++) firstCable_[m][i] = -1;
    cableCount_ = 0;
    int need[kModules];
    memset(need, 0, sizeof need);
    for (int i = 0; i < wanted; i++) {
        const int from = (int)c[i * 4], out = (int)c[i * 4 + 1], to = (int)c[i * 4 + 2], in = (int)c[i * 4 + 3];
        if (from < 0 || from >= moduleCount_ || to < 0 || to >= moduleCount_) continue;
        if (out < 0 || out >= info(type_[from]).outs || in < 0 || in >= info(type_[to]).ins) continue;
        const int k = cableCount_++;
        cable_[k][0] = from; cable_[k][1] = out; cable_[k][2] = to; cable_[k][3] = in;
        nextCable_[k] = firstCable_[to][in];
        firstCable_[to][in] = k;
        need[to]++;
    }
    // Each module after what feeds it. Whatever is left over feeds itself round.
    bool placed[kModules];
    memset(placed, 0, sizeof placed);
    int done = 0;
    looped_ = false;
    while (done < moduleCount_) {
        int next = -1;
        for (int m = 0; m < moduleCount_ && next < 0; m++) if (!placed[m] && need[m] == 0) next = m;
        if (next < 0) { looped_ = true; for (int m = 0; m < moduleCount_ && next < 0; m++) if (!placed[m]) next = m; }
        placed[next] = true;
        order_[done++] = next;
        for (int k = 0; k < cableCount_; k++) if (cable_[k][0] == next && !placed[cable_[k][2]]) need[cable_[k][2]]--;
    }
    memSize_ = 0;
    for (int m = 0; m < moduleCount_; m++) {
        memAt_[m] = memSize_;
        memSize_ += type_[m] == PLUCK ? kPluckLine : type_[m] == DELAY ? 2 * kDelayLine : 0;
        lfo_[m] = 0;
        for (int o = 0; o < kOuts; o++) { memset(&out_[m][o], 0, sizeof(Port)); }
    }
    const int cells = moduleCount_ ? moduleCount_ : 1;
    states_ = new (std::nothrow) State[kVoices * cells];
    kept_ = new (std::nothrow) float[kVoices * cells * kOuts * 2];
    mem_ = memSize_ ? new (std::nothrow) float[kVoices * memSize_] : 0;
    if (!states_ || !kept_ || (memSize_ && !mem_)) { free(); moduleCount_ = cableCount_ = 0; return; }
    for (int v = 0; v < kVoices; v++) {
        clearVoice(v);
        voices_[v].retrigger = false;
        voices_[v].quiet = 0;
        if (!voices_[v].gate) voices_[v].on = false;
    }
}

void Rack::clearVoice(int v) {
    if (!states_) return;
    memset(&states_[v * moduleCount_], 0, sizeof(State) * moduleCount_);
    memset(kept_ + v * moduleCount_ * kOuts * 2, 0, sizeof(float) * moduleCount_ * kOuts * 2);
    if (mem_) memset(mem_ + v * memSize_, 0, sizeof(float) * memSize_);
}

// How long a note may ring once its key is up: what the patch's own envelopes,
// strings and echoes need. A patch with none of them ends with the key.
void Rack::timing() {
    float longest = 0, echo = 0;
    gated_ = true;
    for (int m = 0; m < moduleCount_; m++) {
        const float* p = target_[m];
        if (type_[m] == ENV) { gated_ = false; longest = fmaxf(longest, p[3] / 1000 * 1.2f); }
        if (type_[m] == PLUCK) { gated_ = false; longest = fmaxf(longest, p[6] / 1000 * 1.2f); }
        if (type_[m] == DELAY) { const float fb = fabsf(p[2]); echo += p[0] / 1000 * (fb > 0.01f ? fminf(6.9f / -logf(fb) + 1, 300) : 1); }
    }
    releaseFrames_ = (int)((gated_ ? 0.003f : longest + 0.02f) * kRate) + (int)(fminf(echo, 10) * kRate);
    tailFrames_ = (int)((fminf(echo, 10) + 0.3f) * kRate);
}

void Rack::setParam(int m, int k, float value) {
    if (m < 0 || m >= moduleCount_ || k < 0 || k >= info(type_[m]).params || value != value) return;
    const Param& f = info(type_[m]).p[k];
    target_[m][k] = clampf(value, f.min, f.max);
    if (f.step) p_[m][k] = target_[m][k];
    if (type_[m] == WAVE && k == 0) table((int)p_[m][0]);
    if (type_[m] == ENV || type_[m] == PLUCK || type_[m] == DELAY) timing();
}

// ---- notes ---------------------------------------------------------------------------

bool Rack::mono() const {
    if (mono_) return true;
    for (int m = 0; m < moduleCount_; m++) if (type_[m] == KEYS && p_[m][0] > 0.5f) return true;
    return false;
}

void Rack::start(Voice& v, int note, float velocity, bool fresh) {
    v.on = v.gate = v.held = true;
    v.sustained = false;
    v.retrigger = !fresh;
    v.note = note;
    v.velocity = velocity;
    v.target = (note - 60) / 12.0f;
    v.released = v.quiet = 0;
    v.fade = 1;
    v.age = ++clock_;
    if (fresh) v.rng = 0x9e3779b9u * (uint32_t)(clock_ * 31 + note);
    v.random = nextNoise(v.rng);
    newest_ = (int)(&v - voices_);
}

void Rack::noteOn(int note, int velocity) {
    if (!moduleCount_) return;
    const float vel = clampf(velocity / 127.0f, 0, 1);
    float glide = glide_ > 0 ? 1.0f : 0;
    for (int m = 0; m < moduleCount_; m++) if (type_[m] == KEYS) glide += p_[m][1];
    if (mono()) {
        for (int i = 0; i < heldCount_; i++) if (heldKeys_[i] == note) { for (int k = i; k + 1 < heldCount_; k++) heldKeys_[k] = heldKeys_[k + 1]; heldCount_--; break; }
        if (heldCount_ == kVoices) { for (int k = 0; k + 1 < heldCount_; k++) heldKeys_[k] = heldKeys_[k + 1]; heldCount_--; }
        const bool slide = heldCount_ > 0 && voices_[0].on && voices_[0].gate;
        heldKeys_[heldCount_++] = note;
        for (int i = 1; i < kVoices; i++) if (voices_[i].on && voices_[i].gate) { voices_[i].gate = voices_[i].held = voices_[i].sustained = false; }
        Voice& v = voices_[0];
        if (slide) { v.note = note; v.target = (note - 60) / 12.0f; v.held = true; v.sustained = false; }
        else {
            const bool fresh = !v.on;
            if (fresh) clearVoice(0);
            start(v, note, vel, fresh);
            v.pitch = v.target;
        }
        lastPitch_ = v.target;
        return;
    }
    int pick = -1;
    for (int i = 0; i < kVoices && pick < 0; i++) if (voices_[i].on && voices_[i].note == note) pick = i;
    for (int i = 0; i < kVoices && pick < 0; i++) if (!voices_[i].on) pick = i;
    if (pick < 0) {                   // all busy: the oldest let go, else the oldest
        for (int i = 0; i < kVoices; i++) {
            if (pick < 0) { pick = i; continue; }
            const Voice& a = voices_[i]; const Voice& b = voices_[pick];
            if (!a.gate && b.gate) pick = i;
            else if (a.gate == b.gate && a.age < b.age) pick = i;
        }
    }
    Voice& v = voices_[pick];
    const bool fresh = !v.on;
    if (fresh) clearVoice(pick);
    start(v, note, vel, fresh);
    v.pitch = glide > 0 && any_ ? lastPitch_ : v.target;
    lastPitch_ = v.target;
    any_ = true;
}

void Rack::noteOff(int note) {
    if (mono()) {
        for (int i = 0; i < heldCount_; i++) if (heldKeys_[i] == note) { for (int k = i; k + 1 < heldCount_; k++) heldKeys_[k] = heldKeys_[k + 1]; heldCount_--; break; }
        Voice& v = voices_[0];
        if (v.on && v.held && v.note == note) {
            if (heldCount_) { v.note = heldKeys_[heldCount_ - 1]; v.target = lastPitch_ = (v.note - 60) / 12.0f; return; }
            v.held = false;
            if (pedal_) v.sustained = true; else v.gate = false;
            return;
        }
    }
    for (int i = 0; i < kVoices; i++) {
        Voice& v = voices_[i];
        if (!v.on || !v.held || v.note != note) continue;
        v.held = false;
        if (pedal_) v.sustained = true; else v.gate = false;
    }
}

void Rack::sustain(bool down) {
    pedal_ = down;
    if (down) return;
    for (int i = 0; i < kVoices; i++) if (voices_[i].sustained) { voices_[i].sustained = false; if (!voices_[i].held) voices_[i].gate = false; }
}

void Rack::allNotesOff() {
    pedal_ = false; heldCount_ = 0;
    for (int i = 0; i < kVoices; i++) voices_[i].gate = voices_[i].held = voices_[i].sustained = false;
}
void Rack::panic() {
    allNotesOff();
    for (int i = 0; i < kVoices; i++) voices_[i].on = false;
    bend_ = mod_ = 0;
    any_ = false;
}
int Rack::activeVoices() const { int n = 0; for (int i = 0; i < kVoices; i++) if (voices_[i].on) n++; return n; }

// ---- one module, a chunk at a time ----------------------------------------------------

// What comes into an input: its one cable, or all of them added up; null for none.
Rack::Signal Rack::in(int m, int port, int n) {
    Signal none = {0, 0};
    const int first = firstCable_[m][port];
    if (first < 0) return none;
    const Port& a = out_[cable_[first][0]][cable_[first][1]];
    if (nextCable_[first] < 0) { Signal s = {a.l, a.stereo ? a.r : a.l}; return s; }
    Port& sum = sum_[port];
    sum.stereo = false;
    for (int k = first; k >= 0; k = nextCable_[k]) if (out_[cable_[k][0]][cable_[k][1]].stereo) sum.stereo = true;
    for (int i = 0; i < n; i++) sum.l[i] = sum.r[i] = 0;
    for (int k = first; k >= 0; k = nextCable_[k]) {
        const Port& p = out_[cable_[k][0]][cable_[k][1]];
        for (int i = 0; i < n; i++) sum.l[i] += p.l[i];
        if (sum.stereo) { const float* r = p.stereo ? p.r : p.l; for (int i = 0; i < n; i++) sum.r[i] += r[i]; }
    }
    Signal s = {sum.l, sum.stereo ? sum.r : sum.l};
    return s;
}

// Whether a pitch stays put for a chunk, as it does unless something moves it.
static inline bool steady(const float* x, int n) {
    if (x) for (int i = 1; i < n; i++) if (x[i] != x[0]) return false;
    return true;
}

static inline float oscShape(int wave, float ph, float dt, float width) {
    switch (wave) {
    case 0: return sinTurn(ph);
    case 1: { const float x = ph + 0.25f - (ph >= 0.75f ? 1 : 0); return x < 0.5f ? 4 * x - 1 : 3 - 4 * x; }
    case 2: return 2 * ph - 1 - blep(ph, dt);
    default: {
        float q = ph - width; if (q < 0) q += 1;
        return ((ph < width ? 1.0f : -1.0f) + blep(ph, dt) - blep(q, dt)) * 0.8f - (2 * width - 1) * 0.8f;
    }
    }
}

void Rack::runOsc(int m, State& s, Voice& v, int n) {
    const float* p = p_[m];
    const Signal pitch = in(m, 0, n), fm = in(m, 1, n), pw = in(m, 2, n);
    Port& o = out_[m][0];
    const int wave = (int)p[0], uni = (int)p[6];
    const float base = (p[1] + p[2] / 100) / 12, fmAmt = p[4] / 12, spread = p[8];
    o.stereo = uni > 1 && spread > 0.001f;
    const float* ratio = made_[m]; const float* gl = ratio + 7; const float* gr = ratio + 14;
    const float g = made_[m][21];
    if (!s.i[0]) { s.i[0] = 1; for (int u = 0; u < 7; u++) s.ph[u] = u ? next01(v.rng) : 0; }
    const bool still = !fm.l && steady(pitch.l, n);        // one pitch for the whole chunk
    float f = kC4 * exp2f_((pitch.l ? pitch.l[0] : v.pitch) + base) / kRate;
    for (int i = 0; i < n; i++) {
        if (!still) f = kC4 * exp2f_((pitch.l ? pitch.l[i] : v.pitch) + base + (fm.l ? fm.l[i] * fmAmt : 0)) / kRate;
        const float width = pw.l ? clampf(p[3] + pw.l[i] * p[5], 0.03f, 0.97f) : p[3];
        float a = 0, b = 0;
        for (int u = 0; u < uni; u++) {
            const float dt = clampf(f * ratio[u], 0, 0.45f);
            const float x = oscShape(wave, s.ph[u], dt > 1e-6f ? dt : 1e-6f, width);
            s.ph[u] += dt; if (s.ph[u] >= 1) s.ph[u] -= 1;
            if (o.stereo) { a += x * gl[u]; b += x * gr[u]; } else a += x * g;
        }
        o.l[i] = a; if (o.stereo) o.r[i] = b;
    }
}

void Rack::runWave(int m, State& s, Voice& v, int n) {
    const float* p = p_[m];
    const Signal pitch = in(m, 0, n), pos = in(m, 1, n), fm = in(m, 2, n);
    Port& o = out_[m][0];
    const float* data = tables_[(int)p[0]];
    const int uni = (int)p[6], stride = kTableSize + 1;
    const float base = (p[1] + p[2] / 100) / 12, spread = p[8], g = made_[m][21];
    o.stereo = uni > 1 && spread > 0.001f;
    if (!data) { for (int i = 0; i < n; i++) o.l[i] = o.r[i] = 0; return; }
    if (!s.i[0]) { s.i[0] = 1; for (int u = 0; u < 7; u++) s.ph[u] = u ? next01(v.rng) : 0; }
    const float* ratio = made_[m]; const float* gl = ratio + 7; const float* gr = ratio + 14;
    const bool still = !fm.l && steady(pitch.l, n);
    float f = 0;
    int level = 0;
    for (int i = 0; i < n; i++) {
        if (!i || !still) {
            f = clampf(kC4 * exp2f_((pitch.l ? pitch.l[i] : v.pitch) + base + (fm.l ? fm.l[i] * p[5] / 12 : 0)) / kRate, 0, 0.45f);
            // The copy whose highest harmonic still fits.
            level = 0;
            for (float top = kHarmonics * f; top > 0.48f && level < kLevels - 1; top *= 0.5f) level++;
        }
        const float at = clampf(p[3] + (pos.l ? pos.l[i] * p[4] : 0), 0, 1) * (kFrames - 1);
        const int fr = at >= kFrames - 1 ? kFrames - 2 : (int)at;
        const float k = at - fr;
        const float* wa = data + (fr * kLevels + level) * stride;
        const float* wb = wa + kLevels * stride;
        float a = 0, b = 0;
        for (int u = 0; u < uni; u++) {
            const float x = s.ph[u] * kTableSize;
            const int j = (int)x;
            const float t = x - j;
            const float ya = wa[j] + (wa[j + 1] - wa[j]) * t, yb = wb[j] + (wb[j + 1] - wb[j]) * t;
            const float y = ya + (yb - ya) * k;
            s.ph[u] += f * ratio[u]; if (s.ph[u] >= 1) s.ph[u] -= 1;
            if (o.stereo) { a += y * gl[u]; b += y * gr[u]; } else a += y * g;
        }
        o.l[i] = a; if (o.stereo) o.r[i] = b;
    }
}

// The sounds of an 8-bit console: pulses, a 16-level triangle, shift-register
// noise, and chords played as one very fast arpeggio.
void Rack::runChip(int m, State& s, Voice& v, int n) {
    static const int arps[6][4] = {{0, 0, 0, 0}, {0, 12, 0, 12}, {0, 4, 7, 12}, {0, 3, 7, 12}, {0, 5, 7, 12}, {0, 4, 7, 10}};
    static const float duty[3] = {0.125f, 0.25f, 0.5f};
    const float* p = p_[m];
    const Signal pitch = in(m, 0, n);
    Port& o = out_[m][0];
    o.stereo = false;
    const int wave = (int)p[0];
    const int* arp = arps[(int)p[3]];
    if (!s.i[0]) s.i[0] = 1;                       // the shift register may not be all zeros
    for (int i = 0; i < n; i++) {
        s.a[0] += p[4] / kRate; if (s.a[0] >= 4) s.a[0] -= 4;
        const float oct = (pitch.l ? pitch.l[i] : v.pitch) + (p[1] + p[2] / 100 + arp[(int)s.a[0] & 3]) / 12;
        const float f = kC4 * exp2f_(oct) / kRate, dt = clampf(f, 1e-6f, 0.45f);
        if (wave >= 4) {                            // noise: the register steps 16 times a cycle
            s.ph[0] += clampf(f * 16, 0, 1);
            if (s.ph[0] >= 1) { s.ph[0] -= 1; const int bit = (s.i[0] ^ (s.i[0] >> (wave == 5 ? 6 : 1))) & 1; s.i[0] = (s.i[0] >> 1) | (bit << 14); }
            o.l[i] = s.i[0] & 1 ? 0.5f : -0.5f;
            continue;
        }
        if (wave == 3) {
            const int k = (int)(s.ph[0] * 32);
            o.l[i] = ((k < 16 ? 15 - k : k - 16) / 7.5f - 1) * 0.8f;
        } else o.l[i] = oscShape(3, s.ph[0], dt, duty[wave]) * 0.75f;
        s.ph[0] += dt; if (s.ph[0] >= 1) s.ph[0] -= 1;
    }
}

// A plucked string (Karplus and Strong): a period of noise going round a loop
// that loses a little of its top each time.
void Rack::runPluck(int m, State& s, Voice& v, float* line, int n) {
    const float* p = p_[m];
    const Signal pitch = in(m, 0, n), strike = in(m, 1, n), push = in(m, 2, n);
    Port& o = out_[m][0];
    o.stereo = false;
    const float loss = 0.5f * (1 - p[3]) * (1 - p[3]) + 0.004f;     // the loop filter, which also delays by as much
    int& at = s.i[0];
    for (int i = 0; i < n; i++) {
        const float gate = strike.l ? strike.l[i] : (v.gate && !(v.retrigger && i == 0) ? 1.0f : 0);
        const float oct = (pitch.l ? pitch.l[i] : v.pitch) + (p[0] + p[1] / 100) / 12;
        const float period = clampf(kRate / (kC4 * exp2f_(oct)), 4, kPluckLine - 8);
        if (gate > 0.5f && s.a[0] <= 0.5f) {
            // Struck: the line's last period becomes noise, softened, and thinned by where it is picked.
            const int len = (int)period + 4, pick = 1 + (int)(p[4] * period);
            float soft = 0, x[kPluckLine];
            const float k = 1 - 0.97f * p[5];
            float mean = 0;
            for (int j = 0; j < len; j++) { soft += (nextNoise(v.rng) - soft) * k; x[j] = soft; mean += soft; }
            mean /= len;
            double e = 0;
            for (int j = 0; j < len; j++) { const float y = x[j] - x[(j + len - pick % len) % len]; (void)mean; line[(at + kPluckLine - len + j) % kPluckLine] = y; e += y * y; }
            const float g = 0.42f / sqrtf((float)(e / len) + 1e-9f) * (0.3f + 0.7f * v.velocity);
            for (int j = 0; j < len; j++) line[(at + kPluckLine - len + j) % kPluckLine] *= g;
            s.a[1] = s.a[2] = 0;
        }
        s.a[0] = gate;
        const float seconds = gate > 0.5f ? p[2] : fminf(p[2], p[6] / 1000);
        // The gain a period needs to fall 60 dB in that long.
        if (seconds != s.a[3] || fabsf(period - s.a[4]) > 0.01f) { s.a[3] = seconds; s.a[4] = period; s.a[5] = expf(-6.9078f * period / (seconds * kRate)); }
        float pos = at - (period - loss);
        while (pos < 0) pos += kPluckLine;
        const int j = (int)pos;
        const float t = pos - j;
        const float a = line[(j + kPluckLine - 1) % kPluckLine], b = line[j % kPluckLine], c = line[(j + 1) % kPluckLine], d = line[(j + 2) % kPluckLine];
        const float c1 = 0.5f * (c - a), c2 = a - 2.5f * b + 2 * c - 0.5f * d, c3 = 0.5f * (d - a) + 1.5f * (b - c);
        const float x = ((c3 * t + c2) * t + c1) * t + b;
        const float y = x * (1 - loss) + s.a[1] * loss;
        s.a[1] = x;
        line[at] = y * s.a[5] + (push.l ? push.l[i] * 0.3f : 0);
        if (++at == kPluckLine) at = 0;
        // Nothing below hearing builds up in the loop.
        s.a[2] += (x - s.a[2]) * 0.0014f;
        o.l[i] = x - s.a[2];
    }
}

void Rack::runFilter(int m, State& s, Voice& v, int n) {
    const float* p = p_[m];
    const Signal x = in(m, 0, n), m1 = in(m, 1, n), m2 = in(m, 2, n);
    Port& o = out_[m][0];
    if (!x.l) { o.stereo = false; for (int i = 0; i < n; i++) o.l[i] = 0; return; }
    o.stereo = x.r != x.l;
    const int type = (int)p[0];
    // Where the cutoff is by the end of this chunk; it glides there.
    float oct = p[5] * v.pitch;
    if (m1.l) oct += m1.l[n - 1] * p[3];
    if (m2.l) oct += m2.l[n - 1] * p[4];
    const float hz = clampf(p[1] * exp2f_(oct), 16, 19000);
    if (hz != s.a[10]) { s.a[10] = hz; s.a[11] = tanf(kPi * hz / kRate); }
    const float goal = s.a[11];
    if (!s.i[0]) { s.i[0] = 1; s.a[8] = goal; }
    float g = s.a[8];
    const float step = (goal - g) / n;
    const float drive = p[6] > 0.01f ? made_[m][0] : 0, undrive = drive ? 1 / sqrtf(drive) : 0;
    const float res = p[2];
    for (int ch = 0; ch < (o.stereo ? 2 : 1); ch++) {
        const float* src = ch ? x.r : x.l;
        float* dst = ch ? o.r : o.l;
        float* z = ch ? s.ph : s.a;            // four numbers per side
        float gg = g;
        if (type == 2 || type == 3) {
            // A four-pole ladder solved without delay in its loop, saturating
            // where the feedback comes in. "Acid" thins the feedback's bass,
            // squelches harder and overdrives unevenly.
            const bool acid = type == 3;
            const float k = res * (acid ? 4.6f : 4.1f), make = 1 + k * (acid ? 0.18f : 0.35f);
            for (int i = 0; i < n; i++) {
                gg += step;
                const float G = gg / (1 + gg), d = 1 / (1 + gg);
                float in = src[i];
                if (drive) in = softClip(in * drive) * undrive;
                const float S = d * (((z[0] * G + z[1]) * G + z[2]) * G + z[3]);
                float u = (in * make - k * S) / (1 + k * G * G * G * G);
                u = acid ? softClip(u * 1.3f + 0.06f) - 0.06f : softClip(u);
                for (int q = 0; q < 4; q++) { const float w = (u - z[q]) * G, y = w + z[q]; z[q] = y + w; u = y; }
                dst[i] = u;
            }
            continue;
        }
        const float k = 2 - 1.95f * res;
        for (int i = 0; i < n; i++) {
            gg += step;
            const float a1 = 1 / (1 + gg * (gg + k)), a2 = gg * a1, a3 = gg * a2;
            float in = src[i];
            if (drive) in = softClip(in * drive) * undrive;
            float v3 = in - z[1], v1 = a1 * z[0] + a2 * v3, v2 = z[1] + a2 * z[0] + a3 * v3;
            z[0] = 2 * v1 - z[0]; z[1] = 2 * v2 - z[1];
            if (type == 0) { dst[i] = v2; continue; }
            if (type == 1) {                    // the second stage has no resonance of its own
                const float kk = 1.4f, b1 = 1 / (1 + gg * (gg + kk)), b2 = gg * b1, b3 = gg * b2;
                v3 = v2 - z[3]; v1 = b1 * z[2] + b2 * v3; v2 = z[3] + b2 * z[2] + b3 * v3;
                z[2] = 2 * v1 - z[2]; z[3] = 2 * v2 - z[3];
                dst[i] = v2;
            } else dst[i] = type == 4 ? in - k * v1 - v2 : type == 5 ? v1 * k : in - k * v1;
        }
    }
    s.a[8] = goal;
}

void Rack::runDelay(int m, State& s, float* mem, int n) {
    const float* p = p_[m];
    const Signal x = in(m, 0, n), mod = in(m, 1, n);
    Port& o = out_[m][0];
    o.stereo = x.l && x.r != x.l;
    const float damp = made_[m][0];
    if (s.a[2] == 0) s.a[2] = p[0];
    int at = s.i[0];
    for (int i = 0; i < n; i++) {
        s.a[2] += (p[0] - s.a[2]) * 0.002f;        // turning the knob bends the sound, without clicks
        const float d = clampf((s.a[2] + (mod.l ? mod.l[i] * p[1] : 0)) * kRate / 1000, 1, kDelayLine - 4);
        for (int ch = 0; ch < (o.stereo ? 2 : 1); ch++) {
            float* line = mem + ch * kDelayLine;
            float pos = at - d; if (pos < 0) pos += kDelayLine;
            const int j = (int)pos;
            const float t = pos - j, a = line[j % kDelayLine], b = line[(j + 1) % kDelayLine], y = a + (b - a) * t;
            s.a[ch] += (y - s.a[ch]) * damp;
            const float in = x.l ? (ch ? x.r[i] : x.l[i]) : 0;
            line[at] = clampf(in + s.a[ch] * p[2], -8, 8);
            (ch ? o.r : o.l)[i] = in * (1 - p[4]) + y * p[4];
        }
        if (++at == kDelayLine) at = 0;
    }
    s.i[0] = at;
}

static inline float shapeOf(int type, float x) {
    switch (type) {
    case 1: { const float y = x + 0.3f; return (y / (1 + fabsf(y)) - 0.2308f) * 1.2f; }
    case 2: return clampf(x, -1, 1);
    case 3: return sinTurn(x * 0.25f);
    case 4: return roundf(clampf(x, -1, 1) * 8) / 8;
    default: return softClip(x);
    }
}

void Rack::run(int m, int vi, int n, int at, const float* inL, const float* inR, const float* knobs) {
    Voice& v = voices_[vi];
    State& s = states_[vi * moduleCount_ + m];
    const float* p = p_[m];
    Port& o = out_[m][0];
    switch (type_[m]) {
    case KEYS:
        for (int i = 0; i < n; i++) {
            out_[m][0].l[i] = v.pitch;
            out_[m][1].l[i] = v.gate && !(v.retrigger && i == 0) ? 1.0f : 0;
            out_[m][2].l[i] = v.velocity;
            out_[m][3].l[i] = mod_;
            out_[m][4].l[i] = v.random;
        }
        break;
    case INPUT:
        o.stereo = true;
        for (int i = 0; i < n; i++) { o.l[i] = inL ? inL[at + i] : 0; o.r[i] = inR ? inR[at + i] : 0; }
        break;
    case KNOBS:
        for (int k = 0; k < 4; k++) {
            float x = s.a[k];
            const float to = knobs ? knobs[k] : 0;
            if (!s.i[0]) x = to;
            for (int i = 0; i < n; i++) { x += (to - x) * 0.004f; out_[m][k].l[i] = x; }
            s.a[k] = x;
        }
        s.i[0] = 1;
        break;
    case OSC: runOsc(m, s, v, n); break;
    case WAVE: runWave(m, s, v, n); break;
    case CHIP: runChip(m, s, v, n); break;
    case PLUCK: runPluck(m, s, v, mem_ + vi * memSize_ + memAt_[m], n); break;
    case OP: {
        const Signal pitch = in(m, 0, n), pm = in(m, 1, n);
        const bool still = steady(pitch.l, n);
        const float scale = kC4 * p[0] * exp2f_(p[1] / 1200) / kRate, index = p[2] / (2 * kPi), fb = p[3] * 0.18f;
        float step = clampf(scale * exp2f_(pitch.l ? pitch.l[0] : v.pitch), 0, 0.49f);
        for (int i = 0; i < n; i++) {
            const float y = sinTurn(s.ph[0] + (pm.l ? pm.l[i] * index : 0) + (s.a[0] + s.a[1]) * fb);
            s.a[1] = s.a[0]; s.a[0] = y;
            o.l[i] = y * 0.7f;
            if (!still) step = clampf(scale * exp2f_(pitch.l[i]), 0, 0.49f);
            s.ph[0] += step;
            if (s.ph[0] >= 1) s.ph[0] -= 1;
        }
        break;
    }
    case NOISE: {
        const int colour = (int)p[0];
        for (int i = 0; i < n; i++) {
            const float w = nextNoise(v.rng);
            if (colour == 0) o.l[i] = w * 0.6f;
            else if (colour == 1) {                 // pink, by Paul Kellet's economy filter
                s.a[0] = 0.99765f * s.a[0] + w * 0.0990460f;
                s.a[1] = 0.96300f * s.a[1] + w * 0.2965164f;
                s.a[2] = 0.57000f * s.a[2] + w * 1.0526913f;
                o.l[i] = (s.a[0] + s.a[1] + s.a[2] + w * 0.1848f) * 0.2f;
            } else { s.a[0] = 0.996f * s.a[0] + w * 0.06f; o.l[i] = s.a[0] * 1.4f; }
        }
        break;
    }
    case FILTER: runFilter(m, s, v, n); break;
    case ENV: {
        const Signal gate = in(m, 0, n);
        const float up = made_[m][0], down = made_[m][1], away = made_[m][2];
        const float level = 1 - p[4] + p[4] * v.velocity;
        for (int i = 0; i < n; i++) {
            const float g = gate.l ? gate.l[i] : (v.gate && !(v.retrigger && i == 0) ? 1.0f : 0);
            if (g > 0.5f && s.a[1] <= 0.5f) s.i[0] = 1;
            s.a[1] = g;
            float& e = s.a[0];
            if (g <= 0.5f) { e *= away; if (e < 1e-6f) e = 0; }
            else if (s.i[0] == 1) { e += up; if (e >= 1) { e = 1; s.i[0] = 2; } }
            else e = p[2] + (e - p[2]) * down;
            o.l[i] = e * level;
        }
        break;
    }
    case LFO: {
        const bool shared = p[4] > 0.5f;
        const float rate = p[2] > 0.01f ? tempo_ / 60 / p[2] : p[1], step = rate / kRate;
        float ph = shared ? (float)lfo_[m] + at * step : s.ph[0];
        const float fade = p[3] > 1 ? 1000 / (p[3] * kRate) : 2;
        if (!s.i[0]) { s.i[0] = 1; s.a[1] = nextNoise(v.rng); s.a[2] = nextNoise(v.rng); s.a[3] = 0; s.i[1] = (int)ph; }
        for (int i = 0; i < n; i++) {
            const int turn = (int)ph;
            const float t = ph - turn;
            if (turn != s.i[1]) { s.i[1] = turn; s.a[1] = s.a[2]; s.a[2] = nextNoise(v.rng); }
            float y;
            switch ((int)p[0]) {
            case 0: y = sinTurn(t); break;
            case 1: y = t < 0.25f ? 4 * t : t < 0.75f ? 2 - 4 * t : 4 * t - 4; break;
            case 2: y = 1 - 2 * t; break;
            case 3: y = t < 0.5f ? 1 : -1; break;
            case 4: y = s.a[1]; break;
            default: { const float k = t * t * (3 - 2 * t); y = s.a[1] + (s.a[2] - s.a[1]) * k; break; }
            }
            // Its jumps take a millisecond, so what it moves does not click.
            s.a[4] += (y - s.a[4]) * ((int)p[0] >= 2 && (int)p[0] <= 4 ? 0.03f : 1);
            s.a[3] = fminf(1, s.a[3] + fade);
            const float amount = s.a[3] * s.a[3];
            out_[m][0].l[i] = s.a[4] * amount;
            out_[m][1].l[i] = (s.a[4] * 0.5f + 0.5f) * amount;
            ph += step;
        }
        if (!shared) { if (ph >= 1024) { ph -= 1024; s.i[1] -= 1024; } s.ph[0] = ph; }
        break;
    }
    case SEQ: {
        const Signal gate = in(m, 0, n);
        const int steps = (int)p[0];
        const float per = p[1] * 60 / tempo_ * kRate;      // samples a step
        for (int i = 0; i < n; i++) {
            const float g = gate.l ? gate.l[i] : (v.gate && !(v.retrigger && i == 0) ? 1.0f : 0);
            if (g > 0.5f && s.a[1] <= 0.5f) { s.a[0] = 0; s.i[0] = 0; }
            s.a[1] = g;
            out_[m][0].l[i] = v.pitch + p[3 + s.i[0] % 8] / 12;
            out_[m][1].l[i] = g > 0.5f && s.a[0] < p[2] * per ? 1.0f : 0;
            if ((s.a[0] += 1) >= per) { s.a[0] -= per; s.i[0] = (s.i[0] + 1) % steps; }
            // A full-length step still lets the next one start.
        }
        break;
    }
    case AMP: {
        const Signal x = in(m, 0, n), level = in(m, 1, n);
        const bool centre = fabsf(p[1]) < 0.001f;
        const float gl = made_[m][0], gr = made_[m][1];
        o.stereo = x.l && (x.r != x.l || !centre);
        for (int i = 0; i < n; i++) {
            const float c = level.l ? level.l[i] : 1;
            o.l[i] = x.l ? x.l[i] * c * gl : 0;
            if (o.stereo) o.r[i] = x.r[i] * c * gr;
        }
        break;
    }
    case MIX: {
        Signal x[4];
        o.stereo = false;
        for (int k = 0; k < 4; k++) { x[k] = in(m, k, n); if (x[k].l && x[k].r != x[k].l) o.stereo = true; }
        for (int i = 0; i < n; i++) o.l[i] = o.r[i] = 0;
        for (int k = 0; k < 4; k++) if (x[k].l) {
            for (int i = 0; i < n; i++) o.l[i] += x[k].l[i] * p[k];
            if (o.stereo) for (int i = 0; i < n; i++) o.r[i] += x[k].r[i] * p[k];
        }
        break;
    }
    case SHAPER: {
        const Signal x = in(m, 0, n), amt = in(m, 1, n);
        const float post = made_[m][0], flat = made_[m][1];
        const int type = (int)p[0];
        o.stereo = x.l && x.r != x.l;
        for (int i = 0; i < n; i++) {
            const float pre = amt.l ? exp2f_((p[1] + amt.l[i] * p[2]) * 0.16609640f) : flat;
            o.l[i] = x.l ? shapeOf(type, x.l[i] * pre) * post : 0;
            if (o.stereo) o.r[i] = shapeOf(type, x.r[i] * pre) * post;
        }
        break;
    }
    case DELAY: runDelay(m, s, mem_ + vi * memSize_ + memAt_[m], n); break;
    case MATH: {
        const Signal a = in(m, 0, n), b = in(m, 1, n);
        const int mode = (int)p[0];
        const float slew = p[4] > 0.05f ? 1 - expf(-1 / (p[4] / 1000 * kRate)) : 1;
        for (int i = 0; i < n; i++) {
            const float x = a.l ? a.l[i] * p[1] : 0;
            float y;
            if (mode == 0) y = x + (b.l ? b.l[i] * p[2] : 0) + p[3];
            else if (mode == 1) y = x * (b.l ? b.l[i] * p[2] : 1) + p[3];
            else {                                  // hold A each time B goes up
                const float g = b.l ? b.l[i] : (v.gate && !(v.retrigger && i == 0) ? 1.0f : 0);
                if (g > 0.5f && s.a[1] <= 0.5f) s.a[2] = x;
                s.a[1] = g;
                y = s.a[2] + p[3];
            }
            if (!s.i[0]) { s.i[0] = 1; s.a[0] = y; }
            s.a[0] += (y - s.a[0]) * slew;
            o.l[i] = s.a[0];
        }
        break;
    }
    case OUT: {
        const Signal x = in(m, 0, n);
        const float g = made_[m][0], a = (v.random * p[1] + 1) * 0.25f * kPi;
        const bool pan = p[1] > 0.001f;
        const float gl = pan ? g * 1.41421356f * cosf(a) : g, gr = pan ? g * 1.41421356f * sinf(a) : g;
        o.stereo = true;
        for (int i = 0; i < n; i++) {
            o.l[i] = x.l ? x.l[i] * gl : 0; o.r[i] = x.l ? x.r[i] * gr : 0;
            mixL_[i] += o.l[i]; mixR_[i] += o.r[i];
        }
        break;
    }
    }
}

// ---- playing -------------------------------------------------------------------------------

void Rack::renderVoice(int vi, float* left, float* right, int n, const float* inL, const float* inR, const float* knobs) {
    Voice& v = voices_[vi];
    float* kept = kept_ + vi * moduleCount_ * kOuts * 2;
    if (looped_) for (int m = 0; m < moduleCount_; m++) for (int o = 0; o < info(type_[m]).outs; o++) {
        out_[m][o].l[0] = kept[(m * kOuts + o) * 2]; out_[m][o].r[0] = kept[(m * kOuts + o) * 2 + 1];
    }
    float glideMs = glide_ > 0 ? (glide_ / 99.0f) * (glide_ / 99.0f) * 1000 : 0;
    for (int m = 0; m < moduleCount_; m++) if (type_[m] == KEYS) glideMs += p_[m][1];
    const int chunk = looped_ ? 1 : kChunk;
    const float bend = bend_ * bendRange_ / 12;
    const float slide = glideMs > 0.5f ? 1 - expf(-chunk / (glideMs / 1000 * kRate * 0.25f)) : 1;
    float unbent = v.pitch, loudest = 0;
    for (int at = 0; at < n; at += chunk) {
        const int c = n - at < chunk ? n - at : chunk;
        unbent += (v.target - unbent) * slide;
        v.pitch = unbent + bend;
        for (int i = 0; i < c; i++) mixL_[i] = mixR_[i] = 0;
        for (int k = 0; k < moduleCount_; k++) run(order_[k], vi, c, at, inL, inR, knobs);
        v.retrigger = false;
        if (tapModule_ >= 0 && tapModule_ < moduleCount_ && vi == newest_ && tapRing_) {
            const float* x = out_[tapModule_][0].l;
            for (int i = 0; i < c; i++) { tapRing_[*tapAt_] = x[i]; if (++*tapAt_ == tapSize_) *tapAt_ = 0; }
        }
        for (int i = 0; i < c; i++) {
            if (!v.gate && !inL) {
                // Past the time the patch asked for, it fades out over 10 ms.
                if (++v.released > releaseFrames_) v.fade -= 1.0f / 441;
                if (v.fade <= 0) v.fade = 0;
            }
            float a = mixL_[i], b = mixR_[i];
            if (!(fabsf(a) < 64) || !(fabsf(b) < 64)) { a = b = 0; v.quiet = -1; break; }    // it blew up: start the note's state over
            a = clampf(a, -8, 8) * v.fade; b = clampf(b, -8, 8) * v.fade;
            left[at + i] += a; right[at + i] += b;
            const float x = fabsf(a) + fabsf(b);
            if (x > loudest) loudest = x;
        }
        if (v.quiet < 0) { clearVoice(vi); v.quiet = 0; for (int m = 0; m < moduleCount_; m++) for (int o = 0; o < kOuts; o++) out_[m][o].l[0] = out_[m][o].r[0] = 0; }
    }
    v.pitch = unbent;
    if (looped_) for (int m = 0; m < moduleCount_; m++) for (int o = 0; o < info(type_[m]).outs; o++) {
        const Port& q = out_[m][o];
        kept[(m * kOuts + o) * 2] = q.l[0]; kept[(m * kOuts + o) * 2 + 1] = q.stereo ? q.r[0] : q.l[0];
    }
    if (inL) return;
    // Let go, and silent for a tenth of a second or faded right out: done.
    if (!v.gate) {
        v.quiet = loudest < 1e-5f ? v.quiet + n : 0;
        if (v.fade <= 0 || v.quiet > 4410) v.on = false;
    }
}

static void glideParams(int count, const int* type, float (*p)[kParams], const float (*target)[kParams]) {
    for (int m = 0; m < count; m++) {
        const Info& f = info(type[m]);
        for (int k = 0; k < f.params; k++) if (p[m][k] != target[m][k]) {
            const float d = target[m][k] - p[m][k];
            p[m][k] = fabsf(d) < 1e-5f * (f.p[k].max - f.p[k].min) ? target[m][k] : p[m][k] + d * 0.3f;
        }
    }
}

// What each module works out from its settings alone: once a block, for every note.
void Rack::prepare() {
    for (int m = 0; m < moduleCount_; m++) {
        const float* p = p_[m];
        float* c = made_[m];
        switch (type_[m]) {
        case OSC: case WAVE: {
            const int uni = (int)p[6];
            const float g = (type_[m] == OSC ? 0.7f : 1.0f) / sqrtf((float)uni);
            for (int u = 0; u < uni; u++) {
                const float at = uni > 1 ? 2.0f * u / (uni - 1) - 1 : 0, a = (at * p[8] + 1) * 0.25f * kPi;     // -1 .. 1 across the copies
                c[u] = exp2f_(at * p[7] / 1200);
                c[7 + u] = g * 1.41421356f * cosf(a); c[14 + u] = g * 1.41421356f * sinf(a);
            }
            c[21] = g;
            break;
        }
        case ENV: c[0] = 1000 / (p[0] * kRate); c[1] = expf(-6900 / (p[1] * kRate)); c[2] = expf(-6900 / (p[3] * kRate)); break;
        case AMP: {
            const float g = dbGain(p[0]), a = (p[1] + 1) * 0.25f * kPi;
            c[0] = c[1] = g;
            if (fabsf(p[1]) >= 0.001f) { c[0] = g * 1.41421356f * cosf(a); c[1] = g * 1.41421356f * sinf(a); }
            break;
        }
        case OUT: c[0] = dbGain(p[0] <= -48 ? -60 : p[0]); break;
        case SHAPER: c[0] = dbGain(p[3]); c[1] = dbGain(p[1]); break;
        case DELAY: c[0] = 1 - expf(-2 * kPi * p[3] / kRate); break;
        case FILTER: c[0] = dbGain(p[6]); break;
        }
    }
}

void Rack::render(float* left, float* right, int n) {
    if (!moduleCount_) { for (int i = 0; i < kVoices; i++) voices_[i].on = false; return; }
    glideParams(moduleCount_, type_, p_, target_);
    prepare();
    for (int i = 0; i < kVoices; i++) if (voices_[i].on) renderVoice(i, left, right, n, 0, 0, 0);
    for (int m = 0; m < moduleCount_; m++) if (type_[m] == LFO) {
        const float rate = p_[m][2] > 0.01f ? tempo_ / 60 / p_[m][2] : p_[m][1];
        lfo_[m] += (double)rate * n / kRate;
        if (lfo_[m] >= 1024) lfo_[m] -= 1024;
    }
}

void Rack::process(float* left, float* right, int n, const float* knobs, float mix) {
    if (!moduleCount_) return;
    glideParams(moduleCount_, type_, p_, target_);
    prepare();
    Voice& v = voices_[0];
    if (!v.on) { clearVoice(0); start(v, 60, 1, true); v.pitch = 0; }
    float inL[kMaxBlock], inR[kMaxBlock], l[kMaxBlock], r[kMaxBlock];
    memcpy(inL, left, n * sizeof(float)); memcpy(inR, right, n * sizeof(float));
    memset(l, 0, n * sizeof(float)); memset(r, 0, n * sizeof(float));
    renderVoice(0, l, r, n, inL, inR, knobs);
    for (int i = 0; i < n; i++) { left[i] = inL[i] * (1 - mix) + l[i] * mix; right[i] = inR[i] * (1 - mix) + r[i] * mix; }
    for (int m = 0; m < moduleCount_; m++) if (type_[m] == LFO) {
        const float rate = p_[m][2] > 0.01f ? tempo_ / 60 / p_[m][2] : p_[m][1];
        lfo_[m] += (double)rate * n / kRate;
        if (lfo_[m] >= 1024) lfo_[m] -= 1024;
    }
}

}  // namespace rack
