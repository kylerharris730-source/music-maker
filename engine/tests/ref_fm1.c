/* Drives the unmodified FM1 Open synth sources, one note at a time. */
#include <string.h>
#include "dx7note.h"
#include "dx7lfo.h"
#include "dx7pitchenv.h"
#include "dx7math.h"

void fm1_render(const unsigned char patch[156], int note, int velocity,
                int holdBlocks, int blocks, int32_t* out) {
    static int ready = 0;
    static t_dx7note voice;
    static int scratch[128];
    if (!ready) { freq_lut_acquire(44100); dx7pitchenv_init(64, 44100); ready = 1; }
    unsigned char copy[156];
    memcpy(copy, patch, 156);
    t_dx7lfo lfo;
    memset(&lfo, 0, sizeof lfo);
    dx7lfo_reset(&lfo, copy + 137, 44100, 64);
    dx7lfo_keydown(&lfo);
    t_dx7ctrl controls;
    memset(&controls, 0, sizeof controls);
    controls.pitchbend = 0x2000;
    controls.pitchrangeup = controls.pitchrangedn = 2;
    controls.eg_mod = 127;
    controls.opswitch = 0x3f;
    t_dx7_mod_cache cache;
    memset(&cache, 0, sizeof cache);
    memset(&voice, 0, sizeof voice);
    dx7note_init(&voice, copy, (u8)note, (u8)velocity, 0);
    for (int b = 0; b < blocks; b++) {
        if (b == holdBlocks) dx7note_keyup(&voice);
        const int value = dx7lfo_getsample(&lfo);
        const int delay = dx7lfo_getdelay(&lfo);
        dx7note_compute_64(&voice, out + b * 64, scratch, value, delay, &controls, &cache);
    }
}
