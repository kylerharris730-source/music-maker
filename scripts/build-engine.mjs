// Builds the engine to WebAssembly for the app: app/public/engine.wasm.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emxx } from './emscripten.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const engineSources = ['engine/src/api.cpp', 'engine/src/fm_synth.cpp', 'engine/src/fm_voice.cpp', 'engine/src/fm_core.cpp', 'engine/src/drums.cpp', 'engine/src/sampler.cpp', 'engine/src/rack.cpp'];
export const engineFlags = ['-std=c++11', '-O3', '-fwrapv', '-fno-exceptions', '-fno-rtti'];

export function buildEngine() {
  mkdirSync(join(root, 'app/public'), { recursive: true });
  emxx([...engineFlags, ...engineSources, '--no-entry', '-sSTANDALONE_WASM', '-sFILESYSTEM=0',
    '-sINITIAL_MEMORY=64MB', '-sSTACK_SIZE=128KB', '-sALLOW_MEMORY_GROWTH=1', '-sMAXIMUM_MEMORY=2GB', '-sEXPORT_KEEPALIVE=1',
    '-o', 'app/public/engine.wasm'], root);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  buildEngine();
  console.log('Built app/public/engine.wasm');
}
