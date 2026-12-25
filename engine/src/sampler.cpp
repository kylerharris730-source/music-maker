// Sample pool and sampler voices. See sampler.h. Our own work.
#include "sampler.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

namespace smp {

static Sample pool[kMaxSamples];

float* allocate(int id, int frames, int channels) {
    if (id < 0 || id >= kMaxSamples || frames <= 0 || channels < 1 || channels > 2) return 0;
    release(id);
    float* data = (float*)malloc((size_t)frames * channels * sizeof(float));
    if (!data) return 0;
    memset(data, 0, (size_t)frames * channels * sizeof(float));
    pool[id].data = data;
    pool[id].frames = frames;
    pool[id].channels = channels;
    return data;
}

void release(int id) {
    if (id < 0 || id >= kMaxSamples || !pool[id].data) return;
    free(pool[id].data);
    pool[id].data = 0;
    pool[id].frames = 0;
}

const Sample* get(int id) {
    return id >= 0 && id < kMaxSamples && pool[id].data ? &pool[id] : 0;
}

static const int kEdgeFade = 64;      // frames faded at a zone's end, so a cut never clicks
static const int kKillFrames = 132;   // 3 ms: a voice cut short by a new one
static const int kClipFadeIn = 88;    // 2 ms: a clip entered partway through

Sampler::Sampler()
    : zoneCount_(0), attack_(0.0005f), decay_(0.3f), sustain_(1), release_(0.05f),
      choke_(false), pedal_(false), bendRange_(2), bend_(0), clock_(0) {
    memset(zones_, 0, sizeof(zones_));
    memset(voices_, 0, sizeof(voices_));
}

void Sampler::setZone(int index, const Zone& z) {
    if (index < 0 || index >= kZones) return;
    zones_[index] = z;
}

void Sampler::setZoneExtra(int index, int velLo, int velHi, int choke, float attack, float decay, float sustain, float release,
                           int filter, float cutoff, float resonance) {
    if (index < 0 || index >= kZones) return;
    Zone& z = zones_[index];
    z.velLo = velLo < 0 ? 0 : velLo > 127 ? 127 : velLo;
    z.velHi = velHi < z.velLo ? z.velLo : velHi > 127 ? 127 : velHi;
    z.choke = choke < 0 ? 0 : choke;
    z.attack = attack; z.decay = decay; z.sustain = sustain; z.release = release;
    z.filter = filter == 1 || filter == 2 ? filter : 0;
    z.cutoff = cutoff < 20 ? 20 : cutoff > 20000 ? 20000 : cutoff;
    z.resonance = resonance < 0 ? 0 : resonance > 1 ? 1 : resonance;
}

void Sampler::setZoneCount(int n) { zoneCount_ = n < 0 ? 0 : n > kZones ? kZones : n; }

void Sampler::setEnvelope(float attack, float decay, float sustain, float release) {
    attack_ = attack < 0.0005f ? 0.0005f : attack;
    decay_ = decay < 0.001f ? 0.001f : decay;
    sustain_ = sustain < 0 ? 0 : sustain > 1 ? 1 : sustain;
    release_ = release < 0.003f ? 0.003f : release;
}

Sampler::Voice* Sampler::allocate() {
    Voice* best = 0;
    for (int i = 0; i < kVoices; i++) if (voices_[i].stage == OFF) return &voices_[i];
    // All busy: take the oldest of those already fading, else the oldest.
    for (int i = 0; i < kVoices; i++) {
        Voice& v = voices_[i];
        const bool fading = v.stage == RELEASE || v.stage == KILL;
        const bool bestFading = best && (best->stage == RELEASE || best->stage == KILL);
        if (!best || (fading && !bestFading) || (fading == bestFading && v.age < best->age)) best = &v;
    }
    return best;
}

void Sampler::kill(Voice& v) { if (v.stage != OFF) v.stage = KILL; }

void Sampler::letGo(Voice& v) {
    if (v.stage == OFF || v.stage == KILL || v.stage == RELEASE) return;
    v.stage = RELEASE;
}

void Sampler::noteOn(int note, int velocity) {
    const Zone* z = 0;
    const int vel0 = velocity < 1 ? 1 : velocity > 127 ? 127 : velocity;
    for (int i = 0; i < zoneCount_; i++) {
        const Zone& c = zones_[i];
        if (note >= c.keyLo && note <= c.keyHi && vel0 >= c.velLo && vel0 <= c.velHi && get(c.sample)) { z = &c; break; }
    }
    if (!z) return;
    const Sample* s = get(z->sample);
    int start = z->start < 0 ? 0 : z->start, end = z->end > s->frames ? s->frames : z->end;
    if (end - start < 2) return;
    for (int i = 0; i < kVoices; i++) {
        Voice& v = voices_[i];
        if (v.stage == OFF || v.clip) continue;
        if (choke_ || v.note == note || (z->choke > 0 && v.choke == z->choke)) kill(v);
    }
    Voice* v = allocate();
    if (v->stage != OFF && v->stage != KILL) kill(*v);
    memset(v, 0, sizeof(*v));
    v->stage = ATTACK;
    v->held = true;
    v->note = note;
    v->sample = z->sample;
    v->start = start;
    v->end = end;
    v->flags = z->flags;
    v->loopStart = z->loopStart < start ? start : z->loopStart;
    v->loopEnd = z->loopEnd > end ? end : z->loopEnd;
    if (v->loopEnd - v->loopStart < 32) v->flags &= ~LOOP;
    v->ratio = pow(2.0, (note - z->root + z->tune) / 12.0);
    v->pos = (v->flags & REVERSE) ? end - 1 : start;
    const float vel = velocity < 1 ? 1 : velocity > 127 ? 127 : (float)velocity;
    v->gain = z->gain * vel / 127.0f;
    v->env = 0;
    v->age = ++clock_;
    v->choke = z->choke;
    v->ownEnv = z->attack >= 0 || z->decay >= 0 || z->sustain >= 0 || z->release >= 0;
    if (v->ownEnv) {
        const float a = z->attack >= 0 ? (z->attack < 0.0005f ? 0.0005f : z->attack) : attack_;
        const float d = z->decay >= 0 ? (z->decay < 0.001f ? 0.001f : z->decay) : decay_;
        const float r = z->release >= 0 ? (z->release < 0.003f ? 0.003f : z->release) : release_;
        v->attackStep = 1.0f / (a * kRate);
        v->decayCoef = expf(-6.9f / (d * kRate));
        v->sustainLevel = z->sustain >= 0 ? (z->sustain > 1 ? 1 : z->sustain) : sustain_;
        v->releaseCoef = expf(-6.9f / (r * kRate));
    }
    v->filter = z->filter;
    if (z->filter) {
        // Cytomic's state-variable filter; resonance 0..1 takes the damping from 2 (none) to 0.1.
        const float fc = z->cutoff > kRate * 0.45f ? kRate * 0.45f : z->cutoff;
        const float g = tanf(3.14159265f * fc / kRate);
        v->fk = 2.0f - 1.9f * z->resonance;
        v->fa1 = 1.0f / (1.0f + g * (g + v->fk));
        v->fa2 = g * v->fa1;
        v->fa3 = g * v->fa2;
    }
}

void Sampler::noteOff(int note) {
    for (int i = 0; i < kVoices; i++) {
        Voice& v = voices_[i];
        if (v.stage == OFF || v.clip || v.note != note || !v.held) continue;
        v.held = false;
        if (v.flags & ONE_SHOT) continue;          // plays to its end
        if (pedal_) v.sustained = true;
        else letGo(v);
    }
}

void Sampler::sustain(bool down) {
    pedal_ = down;
    if (down) return;
    for (int i = 0; i < kVoices; i++) {
        Voice& v = voices_[i];
        if (v.sustained) { v.sustained = false; if (!v.held) letGo(v); }
    }
}

void Sampler::pitchBend(int value) { bend_ = value / 8192.0f * bendRange_; }

void Sampler::clipPlay(int key, int sample, int from, float gain) {
    const Sample* s = get(sample);
    if (!s || from >= s->frames - 1) return;
    clipStop(key);
    Voice* v = allocate();
    if (v->stage != OFF && v->stage != KILL) kill(*v);
    memset(v, 0, sizeof(*v));
    v->clip = true;
    v->key = key;
    v->note = -1;
    v->sample = sample;
    v->start = 0;
    v->end = s->frames;
    v->pos = from;             // before 0: silence until it starts, partway through a block
    v->ratio = 1;
    v->gain = gain;
    // From the very start the sample's own beginning is kept as recorded.
    v->stage = from > 0 ? ATTACK : SUSTAIN;
    v->env = from > 0 ? 0 : 1;
    v->age = ++clock_;
}

void Sampler::clipStop(int key) {
    for (int i = 0; i < kVoices; i++) {
        Voice& v = voices_[i];
        if (v.stage != OFF && v.clip && v.key == key) kill(v);
    }
}

void Sampler::clipFade(int key, double inFrom, double inTo, double outFrom, double outTo) {
    for (int i = 0; i < kVoices; i++) {
        Voice& v = voices_[i];
        if (v.stage == OFF || v.stage == KILL || !v.clip || v.key != key) continue;
        v.fadeInFrom = inFrom; v.fadeInTo = inTo;
        v.fadeOutFrom = outFrom; v.fadeOutTo = outTo;
    }
}

// Equal-power fade gain for x in [0, 1].
static inline float fadeGain(double x) { return x <= 0 ? 0.0f : x >= 1 ? 1.0f : sinf((float)x * 1.5707963f); }

void Sampler::allNotesOff() {
    pedal_ = false;
    for (int i = 0; i < kVoices; i++) {
        Voice& v = voices_[i];
        if (v.stage == OFF) continue;
        v.held = v.sustained = false;
        if (v.clip) kill(v);
        else letGo(v);
    }
}

void Sampler::panic() {
    for (int i = 0; i < kVoices; i++) voices_[i].stage = OFF;
    pedal_ = false;
    bend_ = 0;
}

void Sampler::forget(int sample) {
    for (int i = 0; i < kVoices; i++) if (voices_[i].sample == sample) voices_[i].stage = OFF;
}

int Sampler::activeVoices() const {
    int n = 0;
    for (int i = 0; i < kVoices; i++) if (voices_[i].stage != OFF) n++;
    return n;
}

// Four-point Hermite between x0 and x1.
static inline float hermite(float xm1, float x0, float x1, float x2, float t) {
    const float c1 = 0.5f * (x1 - xm1);
    const float c2 = xm1 - 2.5f * x0 + 2 * x1 - 0.5f * x2;
    const float c3 = 0.5f * (x2 - xm1) + 1.5f * (x0 - x1);
    return ((c3 * t + c2) * t + c1) * t + x0;
}
static inline float tap(const float* ch, int frames, int i) { return i < 0 || i >= frames ? 0 : ch[i]; }

void Sampler::render(float* left, float* right, int n) {
    const double bendFactor = bend_ != 0 ? pow(2.0, bend_ / 12.0) : 1.0;
    const float attackStep = 1.0f / (attack_ * kRate);
    const float decayCoef = expf(-6.9f / (decay_ * kRate));
    const float releaseCoef = expf(-6.9f / (release_ * kRate));
    for (int vi = 0; vi < kVoices; vi++) {
        Voice& v = voices_[vi];
        if (v.stage == OFF) continue;
        const Sample* s = get(v.sample);
        if (!s) { v.stage = OFF; continue; }
        const float* L = s->data;
        const float* R = s->channels > 1 ? s->data + s->frames : s->data;
        const bool reverse = (v.flags & REVERSE) != 0, loop = (v.flags & LOOP) != 0 && !reverse;
        const double step = v.clip ? 1.0 : v.ratio * bendFactor * (reverse ? -1 : 1);
        const float aStep = v.clip ? 1.0f / kClipFadeIn : v.ownEnv ? v.attackStep : attackStep;
        const float dCoef = v.ownEnv ? v.decayCoef : decayCoef, rCoef = v.ownEnv ? v.releaseCoef : releaseCoef;
        const float sus = v.ownEnv ? v.sustainLevel : sustain_;
        for (int i = 0; i < n; i++) {
            // Envelope.
            float& e = v.env;
            switch (v.stage) {
                case ATTACK: e += aStep; if (e >= 1) { e = 1; v.stage = v.clip ? SUSTAIN : DECAY; } break;
                case DECAY: e = sus + (e - sus) * dCoef; if (fabsf(e - sus) < 1e-4f) { e = sus; v.stage = SUSTAIN; } break;
                case SUSTAIN: break;
                case RELEASE: e *= rCoef; if (e < 1e-4f) v.stage = OFF; break;
                case KILL: e -= 1.0f / kKillFrames; if (e <= 0) { e = 0; v.stage = OFF; } break;
                case OFF: break;
            }
            if (v.stage == OFF) break;
            // Where we are, and how near the end.
            const double p = v.pos;
            double left_ = loop ? 1e9 : reverse ? (p - v.start) / -step : (v.end - p) / step;
            if (left_ <= 0) { v.stage = OFF; break; }
            float edge = left_ < kEdgeFade ? (float)(left_ / kEdgeFade) : 1.0f;
            const int k = (int)floor(p);
            const float t = (float)(p - k);
            float a, b;
            if (t == 0) { a = tap(L, s->frames, k); b = tap(R, s->frames, k); }
            else {
                a = hermite(tap(L, s->frames, k - 1), tap(L, s->frames, k), tap(L, s->frames, k + 1), tap(L, s->frames, k + 2), t);
                b = hermite(tap(R, s->frames, k - 1), tap(R, s->frames, k), tap(R, s->frames, k + 1), tap(R, s->frames, k + 2), t);
            }
            if (v.filter) {
                // One step of the filter per channel: low-pass takes v2, high-pass what is left.
                float v3 = a - v.s2L, v1 = v.fa1 * v.s1L + v.fa2 * v3, v2 = v.s2L + v.fa2 * v.s1L + v.fa3 * v3;
                v.s1L = 2 * v1 - v.s1L; v.s2L = 2 * v2 - v.s2L;
                a = v.filter == 1 ? v2 : a - v.fk * v1 - v2;
                v3 = b - v.s2R; v1 = v.fa1 * v.s1R + v.fa2 * v3; v2 = v.s2R + v.fa2 * v.s1R + v.fa3 * v3;
                v.s1R = 2 * v1 - v.s1R; v.s2R = 2 * v2 - v.s2R;
                b = v.filter == 1 ? v2 : b - v.fk * v1 - v2;
            }
            float g = v.gain * e * edge;
            if (v.clip) {
                if (v.fadeInTo > v.fadeInFrom && p < v.fadeInTo) g *= fadeGain((p - v.fadeInFrom) / (v.fadeInTo - v.fadeInFrom));
                if (v.fadeOutTo > v.fadeOutFrom && p > v.fadeOutFrom) g *= fadeGain((v.fadeOutTo - p) / (v.fadeOutTo - v.fadeOutFrom));
            }
            left[i] += a * g;
            right[i] += b * g;
            v.pos += step;
            if (loop && v.pos >= v.loopEnd) v.pos -= v.loopEnd - v.loopStart;
        }
    }
}

}  // namespace smp
