// The FM-1's 808 kit (MIT, third_party/fm1_drum808) behind a small C++ face.
#pragma once
// The vendored code is kept byte for byte, so its style warnings are muted here.
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wmisleading-indentation"
#pragma GCC diagnostic ignored "-Wunused-function"
extern "C" {
#include "third_party/fm1_drum808/drum808_state.h"
}
#pragma GCC diagnostic pop

namespace drums {

const int kParts = D8_NUM;        // 11 drums; the kit's own controls are part kParts

struct Kit {
    drum808_t d;
    float dly[128];               // the kit's delay send, unused here
};

void init(Kit& k);
void trigger(Kit& k, int part, float velocity);
void set(Kit& k, int part, int param, int value);
int get(const Kit& k, int part, int param);
bool active(const Kit& k);
void panic(Kit& k);
// Adds n (at most 128) samples to left, right and the reverb send.
void render(Kit& k, float* left, float* right, float* reverb, int n);

// Which drum a MIDI note plays (General MIDI layout), or -1.
int partForNote(int note);
int paramCount(int part);
const char* paramName(int part, int param);
int paramMax(int part, int param);
int paramDefault(int part, int param);
const char* optionName(int part, int param, int option);

}
