// Undo and redo. Songs are immutable, so history is a list of earlier songs.
//
// - do(): one command, one undo step.
// - merge key: repeated commands with the same key fold into one step, so
//   stepping through 40 sounds on a track is one undo, not 40.
// - begin() / preview() / commit(): a drag or a recording take. preview()
//   replays commands on the song as it was at begin(), and commit() makes the
//   whole gesture one step.
import { apply, type Command } from './commands.ts';
import type { Song } from './model.ts';

interface Step { song: Song; label: string; merge?: string }

export class History {
  private past: Step[] = [];
  private future: Step[] = [];
  private base: Song | null = null;     // song at begin()
  private baseLabel = '';
  gesture = 0;                          // grows with each begin(), to tell one gesture from the next
  private lastMerge: string | undefined;
  onChange: (song: Song, why: 'do' | 'undo' | 'redo' | 'preview' | 'view' | 'load') => void = () => {};

  song: Song;
  constructor(song: Song) { this.song = song; }

  get inGesture() { return this.base !== null; }
  // The song a gesture's previews start from (the current song outside one).
  get gestureBase(): Song { return this.base ?? this.song; }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  get undoLabel() { return this.past.at(-1)?.label ?? ''; }
  get redoLabel() { return this.future.at(-1)?.label ?? ''; }

  // Returns the id the command created, if any.
  do(cmd: Command, label = describe(cmd), merge?: string): number | undefined {
    if (this.base) {
      const r = apply(this.song, cmd);
      this.song = r.song;
      this.onChange(this.song, 'preview');
      return r.created;
    }
    const r = apply(this.song, cmd);
    if (r.song === this.song) return r.created;
    if (!(merge && merge === this.lastMerge && this.past.length))
      this.past.push({ song: this.song, label, merge });
    this.lastMerge = merge;
    this.future = [];
    this.song = r.song;
    this.onChange(this.song, 'do');
    return r.created;
  }

  begin(label: string) {
    if (this.base) this.commit();
    this.base = this.song;
    this.baseLabel = label;
    this.gesture++;
  }

  // Replaces the gesture so far with these commands, applied to the song at begin().
  preview(cmds: Command[]) {
    if (!this.base) throw new Error('preview() outside a gesture');
    let song = this.base;
    for (const c of cmds) song = apply(song, c).song;
    this.song = song;
    this.onChange(song, 'preview');
  }

  commit(label?: string) {
    if (!this.base) return;
    if (this.song !== this.base) {
      this.past.push({ song: this.base, label: label ?? this.baseLabel });
      this.future = [];
      this.lastMerge = undefined;
      this.onChange(this.song, 'do');
    }
    this.base = null;
  }

  cancel() {
    if (!this.base) return;
    this.song = this.base;
    this.base = null;
    this.onChange(this.song, 'preview');
  }

  undo() {
    if (this.base) this.cancel();
    const step = this.past.pop();
    if (!step) return;
    this.future.push({ song: this.song, label: step.label });
    this.song = keepView(step.song, this.song);
    this.lastMerge = undefined;
    this.onChange(this.song, 'undo');
  }

  redo() {
    const step = this.future.pop();
    if (!step) return;
    this.past.push({ song: this.song, label: step.label });
    this.song = keepView(step.song, this.song);
    this.lastMerge = undefined;
    this.onChange(this.song, 'redo');
  }

  // Where you are looking is not an edit: no undo step, but it is saved.
  setView(view: Partial<Song['view']>) {
    this.song = { ...this.song, view: { ...this.song.view, ...view } };
    if (this.base) this.base = { ...this.base, view: this.song.view };
    this.onChange(this.song, 'view');
  }

  load(song: Song) {
    this.past = [];
    this.future = [];
    this.base = null;
    this.lastMerge = undefined;
    this.song = song;
    this.onChange(song, 'load');
  }
}

function keepView(song: Song, current: Song): Song {
  return { ...song, view: current.view };
}

export function describe(cmd: Command): string {
  switch (cmd.type) {
    case 'setSong': return cmd.punch !== undefined ? 'Punch recording' : cmd.tempo !== undefined ? 'Tempo' : cmd.title !== undefined ? 'Rename song' : 'Song settings';
    case 'setLoop': return 'Loop range';
    case 'addMarker': return 'Add marker';
    case 'updateMarker': return 'Edit marker';
    case 'removeMarker': return 'Delete marker';
    case 'setTempoMap': return 'Tempo changes';
    case 'setSignature': return cmd.timeSignature ? 'Time signature' : 'Remove time signature';
    case 'addSection': return 'New section';
    case 'updateSection': return 'Edit section';
    case 'removeSection': return cmd.contents ? 'Delete section and its music' : 'Delete section';
    case 'moveSection': return 'Move section';
    case 'copySection': return 'Copy section';
    case 'insertTime': return 'Insert time';
    case 'removeTime': return 'Cut time';
    case 'moveRegions': return cmd.moves.length > 1 ? 'Move regions' : 'Move region';
    case 'copyRegions': return cmd.linked ? 'Linked copy' : 'Copy region';
    case 'unlinkRegions': return 'Unlink region';
    case 'mergeRegions': return cmd.ids.length > 1 ? 'Merge regions' : 'Write out loop';
    case 'addTrack': return 'New track';
    case 'removeTrack': return 'Delete track';
    case 'moveTrack': return 'Move track';
    case 'updateTrack': return cmd.props.folder === null ? 'Take out of folder' : cmd.props.folder !== undefined ? 'Move to folder' : 'Track settings';
    case 'addFolder': return 'New folder';
    case 'updateFolder': return 'Rename folder';
    case 'removeFolder': return 'Ungroup folder';
    case 'setTrackSound': return 'Change sound';
    case 'setChain': return 'Effect order';
    case 'setRack': return 'Rack patch';
    case 'setRouting': return 'Routing';
    case 'addRegion': return 'New region';
    case 'updateRegion': return 'Edit region';
    case 'removeRegions': return 'Delete region';
    case 'splitRegion': return 'Split region';
    case 'addTakes': return 'Record audio';
    case 'compTake': return 'Choose take';
    case 'updateTake': return 'Rename take';
    case 'removeTake': return 'Delete take';
    case 'flattenTakes': return 'Flatten takes';
    case 'addNotes': return 'Add notes';
    case 'updateNotes': return 'Edit notes';
    case 'removeNotes': return 'Delete notes';
    case 'setControls': return 'Draw ' + cmd.kind;
    case 'setTrackParams': return 'Effect settings';
    case 'setDrum': return 'Drum settings';
    case 'setMaster': return 'Master settings';
    case 'setAutomation': return 'Automation';
    case 'removeAutomation': return 'Delete automation';
    case 'addSample': return 'Add sample';
    case 'updateSample': return 'Rename sample';
    case 'removeSample': return 'Remove sample';
    case 'setSampler': return 'Sampler settings';
    case 'setTrackKind': return 'Change kit';
  }
}
