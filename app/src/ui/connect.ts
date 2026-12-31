// The Connect AI button at the right of the panel tabs, and the window it opens: a button each to
// connect the Claude and ChatGPT apps to the open song, and what to paste to do it by hand.
import { h } from '../dom';
import { icon } from './icons';
import { mac } from '../platform.ts';
import { serverName, terminalCommand, variable, type AiId, type AiStatus, type Connection } from '../claude/connect.ts';

interface AiConnection {
  get(): Connection;
  status(): Promise<Record<AiId, AiStatus>>;
  set(id: AiId, on: boolean): Promise<AiStatus>;
  copy(text: string): Promise<void>;
  showExtension(): Promise<void>;
}
declare global { interface Window { aiConnection?: AiConnection } }

export function connectButton(): HTMLElement | null {
  if (!window.aiConnection) return null;      // a plain browser has no server to offer
  return h('button.connect-button', { title: 'Connect your AI: let Claude or ChatGPT work on the open song', onclick: () => connectDialog() }, icon('connect'), 'Connect AI');
}

// A value to paste, with its Copy button. The button's width is fixed, so
// "Copied" moves nothing.
function value(text: string, label = ''): HTMLElement {
  let timer = 0;
  const copy = h('button', { 'aria-label': `Copy ${label || 'this'}`, onclick: async () => {
    await window.aiConnection!.copy(text);
    copy.textContent = 'Copied';
    clearTimeout(timer);
    timer = window.setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
  } }, 'Copy');
  const row = h('div.connect-value', {}, label && h('span', {}, label), h('code', {}, text), copy);
  row.classList.toggle('wide', !label);
  return row;
}

const names: Record<AiId, string> = { claude: 'Claude', chatgpt: 'ChatGPT' };

function describe(id: AiId, s: AiStatus, portable: boolean, changed: boolean): { on: boolean; label: string; button: string | null; note: string } {
  const name = names[id];
  const restart = mac ? `Now quit ${name} with Cmd+Q and open it again. Closing its window isn't enough.`
    : `Now quit ${name} and open it again. If it has an icon by the clock, right-click that and choose Quit.`;
  const off = (label: string, note: string, button: string | null = 'Connect') => ({ on: false, label, button, note });
  if (s.state === 'on') return {
    on: true, label: 'Connected', button: 'Disconnect',
    note: changed ? restart : s.extension ? 'Your Music Maker extension is on in Claude too. You only need one, so you can disconnect here.' : 'Start a new chat and ask about your song.',
  };
  if (s.extension) return { on: true, label: 'Connected', button: null, note: 'Through the extension you installed. To disconnect, turn it off in Claude.' };
  if (s.state === 'missing') return off('Not found', `Install the ${name} desktop app and open it once, then come back here.`, null);
  if (s.state === 'unreadable') return off('Not connected', `${name}'s settings file can't be changed safely, so it was left alone. Use the steps below.`, null);
  if (portable && mac) return off('Not connected', 'Move Music Maker to your Applications folder and open it from there to connect.', null);
  if (portable) return off('Not connected', id === 'claude' ? 'This is the portable copy: use the steps below.' : 'This is the portable copy: install the Setup version to connect ChatGPT.', null);
  if (s.state === 'broken') return off('Needs reconnecting', 'It was connected to a copy of Music Maker that has moved or gone.', 'Reconnect');
  return off('Not connected', changed ? restart : `Adds Music Maker to ${name}'s settings. Nothing else in them changes.`);
}

// One AI app's card. The status, button and note keep their places whatever they say.
function card(id: AiId, portable: boolean) {
  const label = h('span.connect-state'), note = h('p.connect-note');
  const button = h('button', { onclick: async () => {
    const on = button.dataset.on !== 'true';
    button.disabled = true;
    try { update(await window.aiConnection!.set(id, on), true); }
    catch {
      button.disabled = false;
      note.textContent = `${names[id]}'s settings couldn't be saved. Quit ${names[id]} and try again.`;
    }
  } }) as HTMLButtonElement;
  const root = h('section.connect-card', { id: `connect-card-${id}`, 'aria-label': names[id] }, h('h3', {}, names[id]), label, button, note);
  note.setAttribute('role', 'status');
  const update = (s: AiStatus, changed = false) => {
    const d = describe(id, s, portable, changed);
    root.classList.toggle('on', d.on);
    label.textContent = d.label;
    button.textContent = d.button ?? (d.on ? 'Connected' : 'Connect');
    button.dataset.on = String(d.on);
    button.disabled = !d.button;
    button.classList.toggle('primary', !!d.button && !d.on);
    note.textContent = d.note;
    root.title = s.file ?? '';
  };
  return { root, update };
}

export function connectDialog() {
  const ai = window.aiConnection!;
  const { command, server, extension } = ai.get();

  const claude = extension ? [
    h('ol', {},
      h('li', {}, 'In the Claude app, open ', h('b', {}, 'Settings → Desktop app'), ' and click ', h('b', {}, 'Manage'), ' next to Extensions. (In older versions: Settings → Extensions.)'),
      h('li', {}, 'Click ', h('b', {}, 'Advanced settings'), ', then ', h('b', {}, 'Install Extension…')),
      mac ? h('li', {}, 'Press ', h('b', {}, 'Cmd+Shift+G'), ', paste this, press Return and click ', h('b', {}, 'Open'), ':', value(extension))
        : h('li', {}, 'Paste this into the File name box and click ', h('b', {}, 'Open'), ':', value(extension)),
      h('li', {}, 'Click ', h('b', {}, 'Install'), ', then start a new chat.')),
    h('button', { onclick: () => void ai.showExtension() }, 'Show the file'),
  ] : [h('p', {}, 'The Claude extension has not been built: run npm run build.')];

  const noPath = () => mac ? [
    h('p', {}, 'This copy is running from its disk image or from Downloads, a place that goes when it closes, so an AI app would lose it.'),
    h('p', {}, 'Quit Music Maker, drag it to your Applications folder and open it from there.'),
  ] : [
    h('p', {}, 'This is the portable copy. It runs from a temporary folder that goes when it closes, so ChatGPT, Codex and Claude Code would lose it.'),
    h('p', {}, 'Install the Setup version of Music Maker to connect them. The Claude app works with either.'),
    h('button', { onclick: () => void window.appUpdates?.openPage() }, 'Releases page'),
  ];
  const afterUpdate = () => h('p.muted-text', {}, 'If the AI loses Music Maker after an update, restart the AI app.');
  const chatgpt = command ? [
    h('ol', {},
      h('li', {}, 'In the ChatGPT app, open ', h('b', {}, 'Settings → MCP servers → Add server'), ' and choose ', h('b', {}, 'STDIO'), '.'),
      h('li', {}, 'Fill in:',
        value(serverName, 'Name'), value(command, 'Command'), value(server, 'Argument'),
        value(variable.name, 'Variable name'), value(variable.value, 'Variable value')),
      h('li', {}, 'Save it and choose ', h('b', {}, 'Restart'), '. Codex shares the same setup.')),
    afterUpdate(),
  ] : noPath();
  const terminal = command ? [
    h('p', {}, 'Claude Code: run this once.'), value(terminalCommand('claude', command, server)),
    h('p', {}, 'Codex:'), value(terminalCommand('codex', command, server)),
    afterUpdate(),
  ] : noPath();

  const pages = ([['claude', 'Claude app', claude], ['chatgpt', 'ChatGPT app', chatgpt], ['terminal', 'Claude Code or Codex', terminal]] as const)
    .map(([key, name, content]) => ({
      key,
      tab: h('button', { role: 'tab', id: `connect-tab-${key}`, 'aria-controls': `connect-${key}`, onclick: () => show(key) }, name),
      page: h('section.connect-page', { role: 'tabpanel', id: `connect-${key}`, 'aria-labelledby': `connect-tab-${key}` }, ...content),
    }));
  const show = (key: string) => {
    localStorage.setItem('connect.tab', key);
    for (const p of pages) {
      p.tab.setAttribute('aria-selected', String(p.key === key));
      p.page.classList.toggle('shown', p.key === key);
    }
  };

  const cards = { claude: card('claude', !command), chatgpt: card('chatgpt', !command) };
  const refresh = async () => {
    const s = await ai.status();
    cards.claude.update(s.claude);
    cards.chatgpt.update(s.chatgpt);
    if (!command || s.claude.state === 'unreadable' || s.chatgpt.state === 'unreadable') byHand.open = true;
  };
  const byHand = h('details.connect-hand', {}, h('summary', {}, 'Set it up by hand, or in a terminal'),
    h('div.connect-tabs', { role: 'tablist' }, ...pages.map(p => p.tab)),
    h('div.connect-pages', {}, ...pages.map(p => p.page))) as HTMLDetailsElement;

  const dialog = h('dialog.connect', { 'aria-label': 'Connect your AI' },
    h('div.songs-head', {}, h('h2', {}, 'Connect your AI'), h('button.icon-button', { onclick: () => dialog.close(), 'aria-label': 'Close' }, icon('close'))),
    h('p.muted-text', {}, 'Connect one or both: they work side by side. Keep Music Maker open while you chat.'),
    h('div.connect-cards', {}, ...Object.values(cards).map(c => c.root)),
    byHand);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('keyup', e => e.stopPropagation());
  const last = localStorage.getItem('connect.tab');
  show(pages.some(p => p.key === last) ? last! : 'claude');
  void refresh();
  document.body.append(dialog);
  dialog.showModal();
}
