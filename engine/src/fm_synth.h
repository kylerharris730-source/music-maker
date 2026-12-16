// A playable FM instrument: 16 voices, sustain, mono and glide, pitch bend
// and vibrato wheel. This file and fm_synth.cpp are our own work.
#pragma once
#include "fm_voice.h"

namespace fm {

class Synth {
public:
    static const int kVoices = 16;

    Synth();
    void setModel(Model model) { model_ = model; }
    Model model() const { return model_; }
    // Notes already sounding keep the sound they started with.
    void setPatch(const uint8_t packed[kPackedBytes]);
    // Which operators sound: bit 5 is OP1 .. bit 0 is OP6, as the DX7's own
    // operator switches. Kept across patch changes; applies from the next note.
    void setOpMask(int mask) { opMask_ = mask & 63; patch_[155] = (uint8_t)opMask_; }

    void noteOn(int note, int velocity);
    void noteOff(int note);
    void sustain(bool down);
    void pitchBend(int value);        // -8192..8191
    void setBendRange(int semitones);
    void modWheel(int value);         // 0..127, vibrato
    void setMono(bool mono);
    void setGlide(int amount);        // 0 = off .. 127 = slowest
    void allNotesOff();               // releases, so tails ring out
    void panic();                     // silence now

    // Adds to out, mono, at kSampleRate. Any frame count.
    void render(float* out, int frames);
    int activeVoices() const;
    // Nothing sounding and the output filter settled: render() would add zeros.
    bool idle() const;

private:
    struct Slot {
        Voice voice;
        int key;            // the note as played, before the patch's transpose
        bool active, held, sustained;
        uint32_t age;
        float fade, fadeStep;   // 1 while sounding; falling to 0 when let go
        int quietBlocks, releasedBlocks;
    };
    Slot* allocate(int key);
    void startVoice(Slot& slot, int key, int velocity);
    void letGo(Slot& slot, int blocks);
    int pitchOf(int key) const;
    void renderBlock();

    Model model_;
    uint8_t patch_[kPatchBytes];
    Lfo lfo_;
    Controls controls_;
    Slot slots_[kVoices];
    Slot ghosts_[4];        // voices being faded out after a steal
    uint32_t clock_;
    bool sustain_, mono_;
    int glide_;
    int heldKeys_[kVoices], heldCount_;
    int lastKey_, lastVelocity_;
    float block_[kBlock];
    int blockPos_;
    float dcIn_, dcOut_;
    int opMask_;
};

}  // namespace fm
