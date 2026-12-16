// Drives the unmodified Google MSFA sources, one note at a time.
#include <string.h>
#include "synth.h"
#include "sin.h"
#include "exp2.h"
#include "freqlut.h"
#include "pitchenv.h"
#include "lfo.h"
#include "controllers.h"
#include "dx7note.h"
#include "patch.h"

extern "C" void msfa_unpack(const unsigned char packed[128], unsigned char patch[156]) {
    UnpackPatch((const char*)packed, (char*)patch);
}

extern "C" void msfa_render(const unsigned char patch[156], int note, int velocity,
                            int holdBlocks, int blocks, int32_t* out) {
    static bool ready = false;
    if (!ready) {
        Sin::init(); Exp2::init(); Freqlut::init(44100); PitchEnv::init(44100); Lfo::init(44100);
        ready = true;
    }
    Lfo lfo = Lfo();
    lfo.reset((const char*)patch + 137);
    lfo.keydown();
    Controllers controls;
    memset(&controls, 0, sizeof controls);
    controls.values_[kControllerPitch] = 0x2000;
    Dx7Note* voice = new Dx7Note();
    voice->init((const char*)patch, note, velocity);
    for (int b = 0; b < blocks; b++) {
        if (b == holdBlocks) voice->keyup();
        int32_t buf[N] = {};
        const int32_t value = lfo.getsample();
        const int32_t delay = lfo.getdelay();
        voice->compute(buf, value, delay, &controls);
        memcpy(out + b * N, buf, sizeof buf);
    }
    delete voice;
}
