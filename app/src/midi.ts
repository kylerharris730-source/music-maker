// MIDI in and out. Every input is picked up when plugged in; a track can play
// an output (an external synth) by its name.
import type { OutputEvent } from './audio/player.ts';
import type { MidiOut } from './song/model.ts';

export interface MidiHandlers {
  noteOn(note: number, velocity: number, time: number): void;
  noteOff(note: number, time: number): void;
  // Any controller (channel 1 to 16). True: it was a knob set for something, and goes no further.
  control(channel: number, cc: number, value: number): boolean;
  sustain(down: boolean, time: number): void;
  modWheel(value: number, time: number): void;
  pitchBend(value: number, time: number): void;
  program(index: number): void;
  devicesChanged(inputs: string[]): void;
}

// The bytes of one event on a channel from 1 to 16.
export function midiBytes(event: OutputEvent, channel: number, a: number, b: number): number[] {
  const c = channel - 1, seven = (x: number) => Math.max(0, Math.min(127, Math.round(x)));
  switch (event) {
    case 'on': return [0x90 | c, seven(a), Math.max(1, seven(b))];
    case 'off': return [0x80 | c, seven(a), 64];
    case 'sustain': return [0xb0 | c, 64, seven(a)];
    case 'mod': return [0xb0 | c, 1, seven(a)];
    case 'bend': { const v = Math.max(0, Math.min(16383, Math.round(a) + 8192)); return [0xe0 | c, v & 127, v >> 7]; }
  }
}

export class Midi {
  problem: string | null = null;      // why MIDI is unavailable
  private access: MIDIAccess | null = null;
  private used = new Map<string, MidiOut>();      // outputs something was sent to, to silence them

  async connect(on: MidiHandlers) {
    if (!navigator.requestMIDIAccess) { this.problem = 'not supported here'; return; }
    try {
      this.access = await navigator.requestMIDIAccess();
    } catch (err) {
      this.problem = (err as Error)?.message || 'blocked';
      return;
    }
    const access = this.access;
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
          else if (kind === 0xb0 && on.control((d[0] & 15) + 1, d[1], d[2])) return;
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
  }

  get outputs(): string[] {
    const names: string[] = [];
    this.access?.outputs.forEach(o => { if (o.name && o.state !== 'disconnected') names.push(o.name); });
    return [...new Set(names)];
  }

  // time: performance.now() when it is due; one already past goes out at once.
  send(out: MidiOut, event: OutputEvent, a: number, b: number, time: number) {
    const bytes = midiBytes(event, out.channel, a, b);
    this.access?.outputs.forEach(o => { if (o.name === out.port && o.state !== 'disconnected') o.send(bytes, Math.max(time, performance.now())); });
    this.used.set(`${out.port}/${out.channel}`, out);
  }

  // Lets go of the pedal and every note, on each output used so far.
  silence() {
    for (const out of this.used.values()) this.access?.outputs.forEach(o => {
      if (o.name !== out.port || o.state === 'disconnected') return;
      const c = 0xb0 | (out.channel - 1);
      o.send([c, 64, 0]);
      o.send([c, 123, 0]);
    });
  }
}
