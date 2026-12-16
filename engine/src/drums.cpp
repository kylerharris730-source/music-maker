// Compiles the FM-1's drum sources as C++ and wraps them for the mixer.
#define FM1_HOST_TEST 1     // no firmware memory sections
#define FM1_OPEN_WEB 1      // no firmware render guard
#include "drums.h"
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wmisleading-indentation"
#pragma GCC diagnostic ignored "-Wunused-parameter"
#pragma GCC diagnostic ignored "-Wsign-compare"
#pragma GCC diagnostic ignored "-Wunused-function"
extern "C" {
#include "third_party/fm1_drum808/drum808.c"
}
#pragma GCC diagnostic pop

namespace drums {

void init(Kit& k) { drum808_init(&k.d); }
void trigger(Kit& k, int part, float velocity) { drum808_trigger(&k.d, part, velocity); }
void set(Kit& k, int part, int param, int value) {
    drum808_set(&k.d, part, param, value);
    drum808_pan_settle(&k.d);     // a loaded or edited pan applies at once
}
int get(const Kit& k, int part, int param) { return drum808_get(&k.d, part, param); }
bool active(const Kit& k) { return drum808_active(&k.d) != 0; }

void panic(Kit& k) {
    d8_voice_t* voices[] = { &k.d.bd, &k.d.sd, &k.d.tom[0], &k.d.tom[1], &k.d.tom[2], &k.d.rs, &k.d.cl,
                             &k.d.ma, &k.d.cp, &k.d.cb, &k.d.ch, &k.d.oh, &k.d.cy };
    for (d8_voice_t* v : voices) v->active = 0;
}

void render(Kit& k, float* left, float* right, float* reverb, int n) {
    drum808_render_st(&k.d, left, right, reverb, k.dly, n);
    for (int i = 0; i < n; i++) k.dly[i] = 0;
}

int partForNote(int note) {
    switch (note) {
    case 35: case 36: return D8_BD;
    case 38: case 40: return D8_SD;
    case 41: case 43: return D8_LT;
    case 45: case 47: return D8_MT;
    case 48: case 50: return D8_HT;
    case 37: return D8_RS;
    case 39: return D8_CP;
    case 56: return D8_CB;
    case 49: case 51: case 52: case 55: case 57: case 59: return D8_CY;
    case 46: return D8_OH;
    case 42: case 44: return D8_CH;
    default: return -1;
    }
}

int paramCount(int part) { return drum808_nparams(part); }
const char* paramName(int part, int param) { const fm1_param_t* p = drum808_param(part, param); return p ? p->name : ""; }
int paramMax(int part, int param) { const fm1_param_t* p = drum808_param(part, param); return p ? p->max : 0; }
int paramDefault(int part, int param) { const fm1_param_t* p = drum808_param(part, param); return p ? p->def : 0; }
const char* optionName(int part, int param, int option) {
    const fm1_param_t* p = drum808_param(part, param);
    return p && p->names && option >= 0 && option <= p->max ? p->names[option] : "";
}

}
