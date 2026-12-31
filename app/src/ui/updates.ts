// The version button at the right of the top bar, and the About and updates
// window it opens. The checking and installing happen in Electron's main
// process (electron/updater.cjs); this only shows its state.
import { h } from '../dom';
import { icon } from './icons';
import { keyNames } from '../platform.ts';
import changelog from '../../../CHANGELOG.md?raw';
import guide from '../../../docs/guide.md?raw';

// The notes for one version from CHANGELOG.md: its "- " lines.
export function changesIn(version: string): string[] {
  const section = changelog.split(/^## /m).find(s => s.split(/\s/)[0] === version.replace(/-.*/, ''));     // a beta has its version's notes
  if (!section) return [];
  return section.split(/\r?\n(?=- )/).slice(1).map(l => l.replace(/^- /, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
}
const newer = (a: string, b: string) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};
const changeList = (items: string[]) => h('ul.changes', {}, ...items.map(t => h('li', {}, t)));

// Once after an update: what changed since the version that ran last.
export function showWhatsNew() {
  const version = window.appUpdates?.get().version;
  if (!version) return;
  const last = localStorage.getItem('lastVersion');
  localStorage.setItem('lastVersion', version);
  if (!last || !newer(version, last)) return;
  const versions = [...changelog.matchAll(/^## (\S+)/gm)].map(m => m[1]).filter(v => newer(v, last) && !newer(v, version));
  const items = versions.flatMap(v => changesIn(v));
  if (!items.length) return;
  const dialog = h('dialog.updates.whats-new', { 'aria-label': "What's new" },
    h('div.songs-head', {}, h('h2', {}, `Updated to ${version}`), h('button.icon-button', { onclick: () => dialog.close(), 'aria-label': 'Close' }, icon('close'))),
    h('p.muted-text', {}, `What's new since ${last}:`),
    changeList(items),
    h('div.row.end', {}, h('button.primary', { onclick: () => dialog.close() }, 'OK')));
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('keyup', e => e.stopPropagation());
  document.body.append(dialog);
  dialog.showModal();
}

export interface UpdateState {
  kind: 'installed' | 'portable' | 'manual' | 'source';
  version: string;
  auto: boolean;
  status: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error';
  latest: string | null;
  percent: number;
  error: string | null;
  checked: number | null;
  page: string;
}
interface AppUpdates {
  get(): UpdateState;
  onChange(cb: (s: UpdateState) => void): void;
  check(): Promise<UpdateState>;
  setAuto(on: boolean): Promise<UpdateState>;
  download(): Promise<UpdateState>;
  restart(): Promise<UpdateState>;
  openPage(): Promise<void>;
}
declare global { interface Window { appUpdates?: AppUpdates } }

const listeners = new Set<(s: UpdateState) => void>();
let current: UpdateState | null = null;
function watch(cb: (s: UpdateState) => void) {
  const u = window.appUpdates;
  if (!u) return;
  if (!current) { current = u.get(); u.onChange(s => { current = s; for (const l of listeners) l(s); }); }
  listeners.add(cb);
  cb(current);
}

// One line saying where things stand.
export function statusText(s: UpdateState): string {
  if (s.kind === 'source') return 'Running from the project folder: it uses your own builds, so it does not update itself.';
  switch (s.status) {
    case 'checking': return 'Checking GitHub for a new version…';
    case 'none': return 'Up to date.';
    case 'available': return s.kind === 'portable'
      ? `Version ${s.latest} is out. This portable copy cannot update itself: download the new one (or the Setup version, which updates on its own).`
      : s.kind === 'manual' ? `Version ${s.latest} is out. Download it, quit Music Maker, and drag the new copy into Applications in place of this one. Your songs stay where they are.`
      : `Version ${s.latest} is out.`;
    case 'downloading': return `Downloading version ${s.latest ?? ''}… ${s.percent}%`;
    case 'ready': return `Version ${s.latest} is downloaded. It installs when Music Maker restarts (or the next time you close it).`;
    case 'error': return `Could not check for updates: ${s.error}`;
    default: return '';
  }
}

export function updatesButton(): HTMLElement {
  const b = h('button.version-button', { title: 'About and updates' }) as HTMLButtonElement;
  b.addEventListener('click', () => updatesDialog());
  if (!window.appUpdates) { b.textContent = 'Music Maker'; return b; }
  watch(s => {
    const ready = s.status === 'ready', available = s.status === 'available';
    b.classList.toggle('update', ready || available);
    b.textContent = ready ? 'Restart to update' : available ? `Update: ${s.latest}` : `v${s.version}`;
    b.title = ready || available ? statusText(s) : 'About and updates';
  });
  return b;
}

// The guide's table of keys, on screen.
export function keysDialog() {
  if (document.querySelector('dialog.keys')) return;
  const rows = guide.split(/^## Keys$/m)[1].split(/^## /m)[0].split(/\r?\n/).filter(l => l.startsWith('| ')).slice(2)
    .map(l => l.slice(2).split(' | ').map(c => c.replace(/\s*\|$/, '').trim()));
  const dialog = h('dialog.keys', { 'aria-label': 'Keyboard shortcuts' },
    h('div.songs-head', {}, h('h2', {}, 'Keyboard shortcuts'), h('button.icon-button', { onclick: () => dialog.close(), 'aria-label': 'Close' }, icon('close'))),
    h('dl.key-list', {}, ...rows.flatMap(([key, does]) => [h('dt', {}, keyNames(key)), h('dd', {}, does)])));
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('keyup', e => e.stopPropagation());
  document.body.append(dialog);
  dialog.showModal();
}

export function updatesDialog() {
  const u = window.appUpdates;
  const status = h('p.update-status', { role: 'status', 'aria-live': 'polite' });
  const auto = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const autoLabel = h('label.update-auto', {}, auto, h('span', {}));
  const checkButton = h('button', { onclick: () => void u?.check() }, 'Check now') as HTMLButtonElement;
  const actButton = h('button.primary', {}) as HTMLButtonElement;
  const pageButton = h('button', { onclick: () => void u?.openPage() }, 'Releases page');
  const title = h('h2', {}, 'Music Maker');
  const where = h('p.muted-text', {});
  const notes = h('div.update-notes', {});

  const dialog = h('dialog.updates', { 'aria-label': 'About and updates' },
    h('div.songs-head', {}, title, h('button.icon-button', { onclick: () => dialog.close(), 'aria-label': 'Close' }, icon('close'))),
    where, status, autoLabel, h('div.row', {}, actButton, checkButton, pageButton, h('button', { onclick: () => { dialog.close(); keysDialog(); } }, 'Keyboard shortcuts (F1)')), notes);
  dialog.addEventListener('close', () => { listeners.delete(show); dialog.remove(); });
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('keyup', e => e.stopPropagation());

  function show(s: UpdateState) {
    title.textContent = `Music Maker ${s.version}`;
    const items = changesIn(s.version);
    notes.replaceChildren(...(items.length ? [h('h3', {}, `What's new in ${s.version}`), changeList(items)] : []));
    where.textContent = s.kind === 'installed' ? 'Installed copy: updates itself from GitHub.'
      : s.kind === 'portable' ? 'Portable copy: checks GitHub and tells you when a new version is out.'
      : s.kind === 'manual' ? 'Mac copy: checks GitHub and tells you when a new version is out.' : '';
    status.textContent = statusText(s) + (s.checked && s.status === 'none' ? ` Checked ${new Date(s.checked).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : '');
    auto.checked = s.auto;
    (autoLabel.lastChild as HTMLElement).textContent = s.kind !== 'installed'
      ? 'Check for new versions when Music Maker starts'
      : 'Update automatically: download new versions in the background and install them on the next restart';
    autoLabel.hidden = s.kind === 'source';
    checkButton.hidden = s.kind === 'source';
    checkButton.disabled = s.status === 'checking' || s.status === 'downloading';
    actButton.hidden = !(s.status === 'available' || s.status === 'ready');
    actButton.textContent = s.status === 'ready' ? 'Restart and update' : s.kind === 'installed' ? 'Download update' : 'Download';
  }
  auto.addEventListener('change', () => void u?.setAuto(auto.checked));
  actButton.addEventListener('click', () => {
    const s = current;
    if (!u || !s) return;
    if (s.status === 'ready') void u.restart().catch(err => console.warn('Update not installed:', err));   // cancelled when the song could not be saved
    else void u.download();
  });

  document.body.append(dialog);
  dialog.showModal();
  if (u) watch(show);
  else { title.textContent = 'Music Maker'; where.textContent = 'In the browser there is nothing to update.'; for (const x of [autoLabel, checkButton, actButton, pageButton]) x.hidden = true; }
}
