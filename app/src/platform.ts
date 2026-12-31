// Windows and Mac name a few things differently. The keys themselves need
// nothing here: shortcuts take Ctrl or Cmd on both.
export const mac = typeof navigator !== 'undefined' && /^Mac/.test(navigator.platform);

// Shortcuts as this computer's keyboard has them: Ctrl+Z is Cmd+Z on a Mac.
export const keyNames = (text: string, onMac = mac): string =>
  onMac ? text.replace(/\bCtrl\+/g, 'Cmd+').replace(/\bAlt\+/g, 'Option+') : text;

export const systemName = mac ? 'macOS' : 'Windows';
export const binName = mac ? 'Trash' : 'Recycle Bin';

// A wheel turn that zooms: with Ctrl, with Cmd, or a pinch on a trackpad,
// which arrives as a wheel with Ctrl held.
export const zooms = (e: WheelEvent): boolean => e.ctrlKey || e.metaKey;

// On a Mac, Ctrl+click is the right click. It would otherwise also count as a
// plain press with Ctrl held, and draw a note under the menu it opens.
export function ctrlClickIsRightClick() {
  if (!mac) return;
  for (const type of ['pointerdown', 'mousedown', 'click'] as const)
    window.addEventListener(type, e => { if (e.button === 0 && e.ctrlKey) e.stopImmediatePropagation(); }, { capture: true });
}
