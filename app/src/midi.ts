// MIDI keyboards: every input, picked up when plugged in.
export interface MidiHandlers {
  noteOn(note: number, velocity: number, time: number): void;
  noteOff(note: number, time: number): void;
  sustain(down: boolean, time: number): void;
  modWheel(value: number, time: number): void;
  pitchBend(value: number, time: number): void;
  program(index: number): void;
  devicesChanged(names: string[]): void;
}

// Resolves to null when connected, or to why MIDI is unavailable.
export async function connectMidi(on: MidiHandlers): Promise<string | null> {
  if (!navigator.requestMIDIAccess) return 'not supported here';
  let access: MIDIAccess;
  try {
    access = await navigator.requestMIDIAccess();
  } catch (err) {
    return (err as Error)?.message || 'blocked';
  }
  const listen = () => {
    const names: string[] = [];
    access.inputs.forEach(input => {
      names.push(input.name ?? 'MIDI input');
      input.onmidimessage = e => {
        const d = e.data;
        if (!d || d.length < 2) return;
        const kind = d[0] & 0xf0;
        if (kind === 0x90 && d[2] > 0) on.noteOn(d[1], d[2], e.timeStamp);
        else if (kind === 0x80 || (kind === 0x90 && d[2] === 0)) on.noteOff(d[1], e.timeStamp);
        else if (kind === 0xb0 && d[1] === 64) on.sustain(d[2] >= 64, e.timeStamp);
        else if (kind === 0xb0 && d[1] === 1) on.modWheel(d[2], e.timeStamp);
        else if (kind === 0xe0) on.pitchBend(((d[2] << 7) | d[1]) - 8192, e.timeStamp);
        else if (kind === 0xc0) on.program(d[1]);
      };
    });
    on.devicesChanged(names);
  };
  access.onstatechange = listen;
  listen();
  return null;
}
