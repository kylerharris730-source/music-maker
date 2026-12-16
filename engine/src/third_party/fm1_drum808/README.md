# FM-1 808 drums

`drum808.c`, `drum808.h`, `drum808_state.h` and `dsp_math.h` are copied
unchanged from [FM1 Open](https://github.com/m-vave/fm1_open) at commit
`4c7496daac04a95ff10d1afdcc8f9ead2dbabc41`, folder `third_party/synth`. They are
MIT-licensed (see `LICENSE.md`): M-VAVE's adaptation of the DaisySP and Plaits
drum models.

`engine.h` and `fm1_param.h` are small stand-ins written for this project, so
nothing else from FM1 Open is needed. `engine/src/drums.cpp` compiles the
drums as C++ and wraps them.
