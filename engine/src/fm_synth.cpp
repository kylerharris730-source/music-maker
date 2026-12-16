#include "fm_synth.h"
#include <math.h>
#include <string.h>

namespace fm {

// One operator at full level peaks at 2^25 in Q24. A typical triad then sits
// near -24 dBFS, leaving room for 16 voices and the mix.
static const float kOutputScale = 1.0f / (1 << 24) / 32;
static const int32_t kQuiet = (1 << 25) / 2000;
static const int kLongestTail = 20 * kSampleRate / kBlock;

Synth::Synth() : model_(MODEL_FM1), clock_(0), sustain_(false), mono_(false), glide_(0),
                 heldCount_(0), lastKey_(-1), lastVelocity_(100), blockPos_(kBlock),
                 dcIn_(0), dcOut_(0), opMask_(63) {
    initTables();
    memset(slots_, 0, sizeof slots_);
    memset(ghosts_, 0, sizeof ghosts_);
    memset(block_, 0, sizeof block_);
    uint8_t init[kPackedBytes];
    memset(init, 0, sizeof init);
    // A plain sine, as a DX7's INIT VOICE.
    for (int op = 0; op < kOps; op++) {
        uint8_t* q = init + op * 17;
        q[0] = q[1] = q[2] = q[3] = 99;
        q[4] = q[5] = q[6] = 99;
        q[15] = 2;      // ratio 1
        q[12] = 7 << 3; // no detune
    }
    init[5 * 17 + 14] = 99;  // OP1 out level
    init[110] = 31;          // algorithm 32
    init[117] = 24;
    memcpy(init + 118, "INIT VOICE", 10);
    setPatch(init);
}

void Synth::setPatch(const uint8_t packed[kPackedBytes]) {
    unpackPatch(packed, patch_);
    patch_[155] = (uint8_t)opMask_;
    lfo_.setPatch(patch_, model_);
}

int Synth::pitchOf(int key) const {
    const int note = key + patch_[144] - 24;
    return note < 0 ? 0 : note > 127 ? 127 : note;
}

Synth::Slot* Synth::allocate(int key) {
    Slot* best = 0;
    // A key struck again while its old note still rings takes that voice over.
    for (int i = 0; i < kVoices; i++)
        if (slots_[i].active && slots_[i].key == key && !slots_[i].held) { best = &slots_[i]; break; }
    if (!best)
        for (int i = 0; i < kVoices; i++)
            if (!slots_[i].active) return &slots_[i];
    // Otherwise the oldest released voice, then the oldest of all.
    for (int pass = 0; pass < 2 && !best; pass++)
        for (int i = 0; i < kVoices; i++) {
            Slot& s = slots_[i];
            if (pass == 0 && (s.held || s.sustained)) continue;
            if (!best || s.age < best->age) best = &s;
        }
    // Hand the old note to a ghost so it fades in 3 ms instead of clicking.
    for (int g = 0; g < 4; g++)
        if (!ghosts_[g].active || g == 3) {
            ghosts_[g] = *best;
            letGo(ghosts_[g], 2);
            break;
        }
    best->active = false;
    return best;
}

void Synth::letGo(Slot& slot, int blocks) {
    slot.held = slot.sustained = false;
    if (slot.fadeStep == 0) slot.fadeStep = slot.fade / blocks;
}

void Synth::startVoice(Slot& slot, int key, int velocity) {
    slot.voice.start(patch_, pitchOf(key), velocity, model_);
    slot.key = key;
    slot.active = slot.held = true;
    slot.sustained = false;
    slot.age = ++clock_;
    slot.fade = 1;
    slot.fadeStep = 0;
    slot.quietBlocks = slot.releasedBlocks = 0;
}

// Constant-rate glide, measured on a DX7 by Jean Pierre Cimalando for Dexed.
static int32_t glideStep(int amount) {
    const double semitonesPerSecond = 2100.0 * pow(2.0, -0.062 * amount);
    return (int32_t)((1 << 24) / 12 * semitonesPerSecond * kBlock / kSampleRate + 0.5);
}

void Synth::noteOn(int key, int velocity) {
    if (key < 0 || key > 127) return;
    if (velocity <= 0) { noteOff(key); return; }
    if (velocity > 127) velocity = 127;
    lfo_.keyDown();

    if (mono_) {
        Slot& s = slots_[0];
        const bool legato = heldCount_ > 0 && s.active && !s.voice.released();
        for (int i = 0; i < heldCount_; i++)
            if (heldKeys_[i] == key) { memmove(heldKeys_ + i, heldKeys_ + i + 1, (heldCount_ - i - 1) * sizeof(int)); heldCount_--; break; }
        if (heldCount_ < kVoices) heldKeys_[heldCount_++] = key;
        const int32_t from = lastKey_ >= 0 ? (lastKey_ - key) * ((1 << 24) / 12) + (s.active ? s.voice.glideOffset() : 0) : 0;
        if (legato) {
            s.voice.repitch(patch_, pitchOf(key));
            s.key = key;
        } else {
            if (s.active) { ghosts_[0] = s; letGo(ghosts_[0], 2); }
            startVoice(s, key, velocity);
        }
        if (glide_ > 0 && lastKey_ >= 0) s.voice.glideFrom(from, glideStep(glide_));
        lastKey_ = key;
        lastVelocity_ = velocity;
        return;
    }

    Slot* slot = allocate(key);
    startVoice(*slot, key, velocity);
    if (glide_ > 0 && lastKey_ >= 0)
        slot->voice.glideFrom((lastKey_ - key) * ((1 << 24) / 12), glideStep(glide_));
    lastKey_ = key;
}

void Synth::noteOff(int key) {
    if (mono_) {
        int at = -1;
        for (int i = 0; i < heldCount_; i++) if (heldKeys_[i] == key) at = i;
        if (at < 0) return;
        memmove(heldKeys_ + at, heldKeys_ + at + 1, (heldCount_ - at - 1) * sizeof(int));
        heldCount_--;
        Slot& s = slots_[0];
        if (!s.active || s.key != key) return;
        if (heldCount_ > 0) {
            // Fall back to the key still held, as a mono synth does.
            const int back = heldKeys_[heldCount_ - 1];
            const int32_t from = (key - back) * ((1 << 24) / 12) + s.voice.glideOffset();
            s.voice.repitch(patch_, pitchOf(back));
            s.key = back;
            if (glide_ > 0) s.voice.glideFrom(from, glideStep(glide_));
            lastKey_ = back;
        } else if (sustain_) {
            s.held = false;
            s.sustained = true;
        } else {
            s.held = false;
            s.voice.release();
        }
        return;
    }
    for (int i = 0; i < kVoices; i++) {
        Slot& s = slots_[i];
        if (!s.active || !s.held || s.key != key) continue;
        s.held = false;
        if (sustain_) s.sustained = true;
        else s.voice.release();
    }
}

void Synth::sustain(bool down) {
    sustain_ = down;
    if (down) return;
    for (int i = 0; i < kVoices; i++)
        if (slots_[i].active && slots_[i].sustained) {
            slots_[i].sustained = false;
            slots_[i].voice.release();
        }
}

void Synth::pitchBend(int value) {
    controls_.bend = value < -8192 ? -8192 : value > 8191 ? 8191 : value;
}
void Synth::setBendRange(int semitones) {
    controls_.bendRange = semitones < 0 ? 0 : semitones > 24 ? 24 : semitones;
}
void Synth::modWheel(int value) { controls_.vibrato = value < 0 ? 0 : value > 127 ? 127 : value; }
void Synth::setGlide(int amount) { glide_ = amount < 0 ? 0 : amount > 127 ? 127 : amount; }

void Synth::setMono(bool mono) {
    if (mono == mono_) return;
    allNotesOff();
    mono_ = mono;
    heldCount_ = 0;
}

void Synth::allNotesOff() {
    sustain_ = false;
    heldCount_ = 0;
    for (int i = 0; i < kVoices; i++)
        if (slots_[i].active) {
            slots_[i].held = slots_[i].sustained = false;
            slots_[i].voice.release();
        }
}

void Synth::panic() {
    allNotesOff();
    for (int i = 0; i < kVoices; i++) slots_[i].active = false;
    for (int g = 0; g < 4; g++) ghosts_[g].active = false;
    memset(block_, 0, sizeof block_);
    blockPos_ = kBlock;
    dcIn_ = dcOut_ = 0;
}

int Synth::activeVoices() const {
    int n = 0;
    for (int i = 0; i < kVoices; i++) n += slots_[i].active;
    return n;
}

bool Synth::idle() const {
    for (int i = 0; i < kVoices; i++) if (slots_[i].active) return false;
    for (int i = 0; i < 4; i++) if (ghosts_[i].active) return false;
    return dcOut_ == 0 && dcIn_ == 0;
}

void Synth::renderBlock() {
    const int32_t value = lfo_.nextValue();
    const int32_t delay = lfo_.nextDelay();
    float mix[kBlock] = {};
    int32_t samples[kBlock];

    Slot* all[kVoices + 4];
    int count = 0;
    for (int i = 0; i < kVoices; i++) if (slots_[i].active) all[count++] = &slots_[i];
    for (int g = 0; g < 4; g++) if (ghosts_[g].active) all[count++] = &ghosts_[g];

    for (int k = 0; k < count; k++) {
        Slot& s = *all[k];
        s.voice.render(samples, value, delay, controls_);
        int32_t loudest = 0;
        for (int i = 0; i < kBlock; i++) {
            const int32_t a = samples[i] < 0 ? -samples[i] : samples[i];
            if (a > loudest) loudest = a;
        }
        const float from = s.fade;
        const float to = s.fadeStep > 0 ? (from - s.fadeStep > 0 ? from - s.fadeStep : 0) : from;
        for (int i = 0; i < kBlock; i++)
            mix[i] += samples[i] * (from + (to - from) * (i + 1) / kBlock);
        s.fade = to;
        if (s.fadeStep > 0 && to <= 0) { s.active = false; continue; }
        // Long bell and pad releases take minutes to finish on paper. Once one has
        // stayed 66 dB below a full operator for 46 ms, fade it and free the voice.
        s.quietBlocks = loudest < kQuiet && s.voice.fadingAway() ? s.quietBlocks + 1 : 0;
        if (s.quietBlocks > 32 && s.fadeStep == 0) s.fadeStep = s.fade / 4;
        // A few patches (MONO Z, BIG BEN) release over minutes. Twenty seconds
        // after the key is let go, fade them over two.
        if (s.voice.released() && ++s.releasedBlocks > kLongestTail && s.fadeStep == 0)
            s.fadeStep = s.fade / (2 * kSampleRate / kBlock);
        if (s.voice.finished()) {
            // A patch that releases to a non-zero level would drone on forever.
            if (!s.voice.droning()) s.active = false;
            else if (s.fadeStep == 0) s.fadeStep = 1.0f / (kSampleRate / kBlock / 2);  // half a second
        }
    }

    // Remove DC, as the DX7's output stage does: a one-pole high-pass at about 5 Hz.
    for (int i = 0; i < kBlock; i++) {
        const float x = mix[i] * kOutputScale;
        dcOut_ = x - dcIn_ + 0.99929f * dcOut_;
        dcIn_ = x;
        block_[i] = dcOut_;
    }
    // After the last note the filter decays toward zero forever; stop it before
    // it reaches denormal floats, which are slow on some processors.
    if (dcOut_ < 1e-20f && dcOut_ > -1e-20f) dcOut_ = 0;
}

void Synth::render(float* out, int frames) {
    while (frames > 0) {
        if (blockPos_ == kBlock) { renderBlock(); blockPos_ = 0; }
        int n = kBlock - blockPos_;
        if (n > frames) n = frames;
        for (int i = 0; i < n; i++) out[i] += block_[blockPos_ + i];
        out += n;
        frames -= n;
        blockPos_ += n;
    }
}

}  // namespace fm
