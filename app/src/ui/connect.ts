// The Connect AI button at the right of the panel tabs, and the window it opens: what to paste
// into the Claude and ChatGPT apps so they can work on the open song.
import { h } from '../dom';
import { icon } from './icons';
import { serverName, terminalCommand, variable, type Connection } from '../claude/connect.ts';

interface AiConnection {
  get(): Connection;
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

export function connectDialog() {
  const ai = window.aiConnection!;
  const { command, server, extension } = ai.get();

  const claude = extension ? [
    h('ol', {},
      h('li', {}, 'In the Claude app, open ', h('b', {}, 'Settings → Desktop app'), ' and click ', h('b', {}, 'Manage'), ' next to Extensions. (In older versions: Settings → Extensions.)'),
      h('li', {}, 'Click ', h('b', {}, 'Advanced settings'), ', then ', h('b', {}, 'Install Extension…')),
      h('li', {}, 'Paste this into the File name box and click ', h('b', {}, 'Open'), ':', value(extension)),
      h('li', {}, 'Click ', h('b', {}, 'Install'), ', then start a new chat.')),
    h('button', { onclick: () => void ai.showExtension() }, 'Show the file'),
  ] : [h('p', {}, 'The Claude extension has not been built: run npm run build.')];

  const portable = () => [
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
  ] : portable();
  const terminal = command ? [
    h('p', {}, 'Claude Code: run this once.'), value(terminalCommand('claude', command, server)),
    h('p', {}, 'Codex:'), value(terminalCommand('codex', command, server)),
    afterUpdate(),
  ] : portable();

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

  const dialog = h('dialog.connect', { 'aria-label': 'Connect your AI' },
    h('div.songs-head', {}, h('h2', {}, 'Connect your AI'), h('button.icon-button', { onclick: () => dialog.close(), 'aria-label': 'Close' }, icon('close'))),
    h('p.muted-text', {}, 'Set it up once, and keep Music Maker open while you chat.'),
    h('div.connect-tabs', { role: 'tablist' }, ...pages.map(p => p.tab)),
    h('div.connect-pages', {}, ...pages.map(p => p.page)));
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('keyup', e => e.stopPropagation());
  const last = localStorage.getItem('connect.tab');
  show(pages.some(p => p.key === last) ? last! : 'claude');
  document.body.append(dialog);
  dialog.showModal();
}
