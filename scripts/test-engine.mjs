// Builds the engine with both reference synths and compares them. Needs g++ and gcc.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emxx } from './emscripten.mjs';
import { engineSources, engineFlags } from './build-engine.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build/test');
mkdirSync(out, { recursive: true });
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });
const capture = (cmd, args) => {
  const text = execFileSync(cmd, args, { cwd: root, encoding: 'utf8' });
  process.stdout.write(text);
  return text;
};

run('node', ['scripts/fetch-references.mjs']);
const flags = ['-O2', '-fwrapv'];
const msfa = ['dx7note', 'env', 'fm_core', 'fm_op_kernel', 'lfo', 'pitchenv', 'freqlut', 'exp2', 'sin', 'patch'];
const fm1 = ['dx7core', 'dx7env', 'dx7lfo', 'dx7math', 'dx7note', 'dx7pitchenv', 'fixed'];
const objects = [];
for (const f of msfa) {
  const o = join(out, `msfa_${f}.o`);
  run('g++', [...flags, '-std=gnu++11', '-w', '-include', 'stddef.h', '-include', 'stdint.h', '-Ibuild/reference/msfa', '-c', `build/reference/msfa/${f}.cc`, '-o', o]);
  objects.push(o);
}
for (const f of fm1) {
  const o = join(out, `fm1_${f}.o`);
  run('gcc', [...flags, '-std=gnu99', '-w', '-Ibuild/reference/fm1', '-c', `build/reference/fm1/${f}.c`, '-o', o]);
  objects.push(o);
}
run('g++', [...flags, '-std=gnu++11', '-w', '-include', 'stddef.h', '-include', 'stdint.h', '-Ibuild/reference/msfa', '-c', 'engine/tests/ref_msfa.cpp', '-o', join(out, 'ref_msfa.o')]);
run('gcc', [...flags, '-std=gnu99', '-w', '-Ibuild/reference/fm1', '-c', 'engine/tests/ref_fm1.c', '-o', join(out, 'ref_fm1.o')]);
const exe = join(out, 'compare.exe');
run('g++', [...flags, '-std=c++11', '-Wall', '-Wextra', 'engine/tests/compare.cpp', 'engine/src/fm_core.cpp',
  'engine/src/fm_voice.cpp', join(out, 'ref_msfa.o'), join(out, 'ref_fm1.o'), ...objects, '-o', exe]);
console.log('\n1. Every voice, against both references');
run(exe, ['banks', ...process.argv.slice(2)]);
if (process.argv.length > 2) process.exit(0);

console.log('\n2. Playing the synth: chords, stealing, sustain, mono, glide (native)');
const synthExe = join(out, 'synth_test.exe');
// 32-bit MinGW defaults to x87 extended precision; SSE matches WebAssembly.
run('g++', ['-std=c++11', '-O2', '-fwrapv', '-msse2', '-mfpmath=sse', '-Wall', '-Wextra', 'engine/tests/synth_test.cpp', ...engineSources, '-o', synthExe]);
const native = capture(synthExe, ['banks']);

console.log('\n3. The same, built to WebAssembly as the app runs it');
const wasmJs = join(out, 'synth_test.cjs');
emxx([...engineFlags, 'engine/tests/synth_test.cpp', ...engineSources, '-sNODERAWFS=1', '-sENVIRONMENT=node', '-o', wasmJs], root);
const wasm = capture('node', [wasmJs, 'banks']);
const checksum = t => /checksum ([0-9a-f]+)/.exec(t)?.[1];
if (!checksum(native) || checksum(native) !== checksum(wasm)) {
  console.log('FAIL: WebAssembly output differs from native');
  process.exit(1);
}
console.log('PASS: WebAssembly and native output are bit-identical');

console.log('\n4. The mixer: drums, effects, limiter, loudness, speed (native, then WebAssembly)');
const mixerExe = join(out, 'mixer_test.exe');
run('g++', ['-std=c++11', '-O2', '-fwrapv', '-msse2', '-mfpmath=sse', '-Wall', 'engine/tests/mixer_test.cpp', ...engineSources, '-o', mixerExe]);
run(mixerExe, ['banks']);
const mixerJs = join(out, 'mixer_test.cjs');
emxx([...engineFlags, 'engine/tests/mixer_test.cpp', ...engineSources, '-sNODERAWFS=1', '-sENVIRONMENT=node', '-sINITIAL_MEMORY=64MB', '-o', mixerJs], root);
run('node', [mixerJs, 'banks']);

console.log('\n5. The modular rack and the newer effects (native, then WebAssembly)');
const rackExe = join(out, 'rack_test.exe');
run('g++', ['-std=c++11', '-O2', '-fwrapv', '-msse2', '-mfpmath=sse', '-Wall', 'engine/tests/rack_test.cpp', ...engineSources, '-o', rackExe]);
run(rackExe, []);
const rackJs = join(out, 'rack_test.cjs');
// The test keeps whole racks on its stack; the app keeps them on the heap.
emxx([...engineFlags, 'engine/tests/rack_test.cpp', ...engineSources, '-sNODERAWFS=1', '-sENVIRONMENT=node', '-sINITIAL_MEMORY=64MB', '-sALLOW_MEMORY_GROWTH=1', '-sSTACK_SIZE=1MB', '-o', rackJs], root);
run('node', [rackJs]);
