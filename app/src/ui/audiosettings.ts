// Audio settings: the devices, the buffer, how recordings are kept, and the
// delay through the sound card that recordings are moved back by.
import { h } from '../dom';
import { icon } from './icons';
import { deviceSelect } from './devices';
import { audioSetting, measuredRoundTrip, roundTrip, setRoundTrip, type BufferSize } from '../audio/settings.ts';
import { findTestSignal, longestDelay, testSeconds, testSignal } from '../audio/latency.ts';
import type { Bits } from '../audio/wav.ts';
import type { AppState } from './state';
import { mac, systemName } from '../platform.ts';

// Plays the test sound and times its way back in, in seconds.
async function measure(st: AppState): Promise<number> {
  const name = audioSetting.input, mic = await st.inputs.hold(name);
  try {
    const ctx = st.engine.context, rate = ctx.sampleRate, x = testSignal();
    const buffer = ctx.createBuffer(1, x.length, rate);
    buffer.copyToChannel(x as Float32Array<ArrayBuffer>, 0);
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(ctx.destination);
    mic.start();
    const at = Math.round((ctx.currentTime + 0.3) * rate);
    node.start(at / rate);
    await new Promise(r => setTimeout(r, (0.3 + testSeconds + longestDelay) * 1000));
    const take = await mic.stop();
    node.disconnect();
    if (!take) throw new Error('nothing came in from the input');
    // Whichever channel hears it best.
    const found = take.audio.channels.map(c => findTestSignal(c, at - take.startFrame)).filter(f => f !== null);
    if (!found.length) throw new Error('the clicks were not heard. Turn the speakers up and point the microphone at them, or run a cable from the output to the input');
    return (Math.min(...found) - (at - take.startFrame)) / rate;
  } finally {
    if (mic.recording) await mic.stop();
    st.inputs.release(name);
  }
}

const usual = (what: 'input' | 'output') => mac ? `The Mac’s usual ${what}` : `Windows’ usual ${what}`;

export function audioSettingsDialog(st: AppState, flush: () => Promise<boolean>) {
  const status = h('p.audio-status', { role: 'status', 'aria-live': 'polite' });
  const say = (text: string) => { status.textContent = text; };
  const ms = h('input.round-trip', { type: 'number', min: '0', max: '1000', step: '0.1', 'aria-label': 'Round trip in milliseconds' }) as HTMLInputElement;
  const how = h('span.muted-text.round-trip-how');
  const reset = h('button.small', { type: 'button', title: `Forget the measurement and go by what ${systemName} reports` }, 'Use estimate') as HTMLButtonElement;
  const showTrip = () => {
    const measured = measuredRoundTrip();
    ms.value = String(Math.round(roundTrip(st.engine.context) * 10000) / 10);
    how.textContent = measured === null ? 'estimated' : 'set for these devices';
    reset.disabled = measured === null;
  };
  ms.addEventListener('change', () => { const v = Number(ms.value); if (ms.value !== '' && v >= 0 && v <= 1000) setRoundTrip(v / 1000); showTrip(); });
  reset.addEventListener('click', () => { setRoundTrip(null); showTrip(); });
  const input = deviceSelect('audioinput', () => usual('input'), () => audioSetting.input, name => { audioSetting.input = name; st.inputs.restart(); showTrip(); st.notify('transport'); });
  const output = deviceSelect('audiooutput', () => usual('output'), () => audioSetting.output, name => {
    audioSetting.output = name;
    showTrip();
    void st.engine.setOutput(name).then(() => { say(st.engine.outputProblem ?? ''); showTrip(); });
  });
  const buffers: [BufferSize, string][] = [['smallest', 'Smallest: least delay'], ['medium', 'Medium: about 40 ms'], ['large', 'Large: about 120 ms']];
  const running = audioSetting.buffer;
  const buffer = h('select', { 'aria-label': 'Buffer size', title: 'A larger buffer stops crackling in heavy songs, but keys and monitoring are heard later' },
    ...buffers.map(([v, text]) => h('option', { value: v }, text))) as HTMLSelectElement;
  buffer.value = running;
  const restart = h('button.small', { type: 'button', disabled: true, title: 'Saves the song and starts Music Maker’s sound again with this buffer' }, 'Restart sound') as HTMLButtonElement;
  buffer.addEventListener('change', () => { audioSetting.buffer = buffer.value as BufferSize; restart.disabled = buffer.value === running; showTrip(); });
  restart.addEventListener('click', async () => {
    if (st.recording) { say('Stop recording first.'); return; }
    if (await flush()) location.reload(); else say('The song could not be saved, so the sound was not restarted.');
  });
  const bits = h('select', { 'aria-label': 'Recording format', title: 'How recordings and imported samples are written into the song folder' },
    h('option', { value: '16' }, '16-bit: smallest files'), h('option', { value: '24' }, '24-bit'), h('option', { value: '32' }, '32-bit float: never clips on disk')) as HTMLSelectElement;
  bits.value = String(audioSetting.bits);
  bits.addEventListener('change', () => { audioSetting.bits = Number(bits.value) as Bits; });
  const test = h('button.small', { type: 'button', title: 'Plays a row of quiet clicks and times how long they take to come back in through the input' }, 'Measure') as HTMLButtonElement;
  test.addEventListener('click', async () => {
    if (st.engine.playing || st.recording) { say('Stop the song first.'); return; }
    test.disabled = true;
    say('Listening for the clicks…');
    try {
      const seconds = await measure(st);
      setRoundTrip(seconds);
      say(`Measured ${(seconds * 1000).toFixed(1)} ms. New recordings are moved back by that much.`);
    } catch (err) { say(`Could not measure: ${(err as Error).message}.`); }
    test.disabled = false;
    showTrip();
  });
  const ctx = st.engine.context;
  const facts = `Sound runs at 44.1 kHz with a ${Math.round(ctx.baseLatency * ctx.sampleRate)}-frame buffer (${(ctx.baseLatency * 1000).toFixed(1)} ms); ${systemName} reports another ${((ctx.outputLatency || 0) * 1000).toFixed(0)} ms after it.`;
  const row = (label: string, ...items: Node[]) => [h('span.caption', {}, label), h('div.row', {}, ...items)];
  const dialog = h('dialog.audio-settings', { 'aria-label': 'Audio settings' },
    h('div.songs-head', {}, h('h2', {}, 'Audio settings'), h('button.icon-button', { onclick: () => dialog.close(), 'aria-label': 'Close' }, icon('close'))),
    h('div.audio-settings-grid', {},
      ...row('Input', input.element), ...row('Output', output.element), ...row('Buffer', buffer, restart), ...row('Recordings', bits),
      ...row('Round trip', ms, h('span', {}, 'ms'), how, test, reset)),
    h('p.muted-text', {}, 'The round trip is the time from the song leaving the speakers to your playing coming back in. Recordings are placed that much earlier, so they line up. Measure it once for each set of devices.'),
    h('p.muted-text', {}, facts),
    status) as HTMLDialogElement;
  showTrip();
  if (st.engine.outputProblem) say(st.engine.outputProblem);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('keyup', e => e.stopPropagation());
  document.body.append(dialog);
  dialog.showModal();
}
