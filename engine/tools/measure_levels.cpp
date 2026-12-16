// Prints each voice's loudness playing a C major triad: the loudest 46 ms
// in 1.5 s, so plucks and pads compare fairly. The app levels voices by it.
#include <stdio.h>
#include <string.h>
#include <math.h>
#include <stdint.h>
extern "C" {
uint8_t* mm_patch_buffer(); void mm_load_patch(int); void mm_note_on(int, int, int); void mm_panic();
float* mm_left(); float mm_render(int); void mm_volume(float); void mm_master(int, float);
}
int main(int argc, char** argv) {
    mm_volume(1);
    mm_master(7, 0);   // limiter off: measure the voice, not the master
    for (int a = 1; a < argc; a++) {
        unsigned char syx[4104];
        FILE* f = fopen(argv[a], "rb");
        if (!f || fread(syx, 1, sizeof syx, f) != sizeof syx) { fprintf(stderr, "cannot read %s\n", argv[a]); return 1; }
        fclose(f);
        for (int v = 0; v < 32; v++) {
            memcpy(mm_patch_buffer(), syx + 6 + v * 128, 128);
            mm_load_patch(0);
            mm_note_on(0, 48, 100); mm_note_on(0, 52, 100); mm_note_on(0, 55, 100);
            double loudest = 0, window = 0;
            for (int b = 0; b < 44100 * 3 / 2 / 128; b++) {
                mm_render(128);
                for (int i = 0; i < 128; i++) window += (double)mm_left()[i] * mm_left()[i];
                if (b % 16 == 15) {
                    if (window > loudest) loudest = window;
                    window = 0;
                }
            }
            mm_panic();
            printf("%.2f\n", 10 * log10(loudest / (16 * 128) + 1e-20));
        }
    }
    return 0;
}
