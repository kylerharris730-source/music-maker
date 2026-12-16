# Third-party code in the engine

The FM synth (`engine/src/fm_core.*`, `engine/src/fm_voice.*`) is adapted from these
Apache-2.0 sources. The full licence is in `APACHE-2.0.txt`.

| Source | Copyright | Revision |
| --- | --- | --- |
| [music-synthesizer-for-android](https://github.com/google/music-synthesizer-for-android) (MSFA) | 2012, 2013 Google Inc. | `f67d41d313b7dc85f6fb99e79e515cc9d208cfff` |
| [Dexed, `source/msfa`](https://github.com/asb2m10/dexed) | 2016-2025 Pascal Gauthier; `porta.cpp` 2019 Jean Pierre Cimalando | `c314161a25409519dcb9eb15011273f6f554dde1` |
| [FM1 Open, `web/synth/dx7{core,note,env,lfo,pitchenv}.c`](https://github.com/m-vave/fm1_open) | 2026 M-VAVE (modifications) | `4c7496daac04a95ff10d1afdcc8f9ead2dbabc41` |

FM1 Open's `dx7math.c`, `dx7synth.c` and `fixed.c` are GPL-3.0 and are **not** used here.
The tables they cover are generated from formulas in `fm_core.cpp`, and the voice
handling in `fm_synth.cpp` is our own. Tests download and compile the originals as a
reference; those builds stay in `build/` and are never shipped.

Keep the engine permissive: no GPL code goes in `engine/src`.
