// Settings › Keyboard: the switch for the single-key shortcuts and leap (off by default), the
// list of every shortcut (each single key can be changed), and "Reset to defaults". Kept per
// device: keyboards differ between machines.

import { DecoHeading } from '../gilt';
import { DEFAULT_SETTINGS, keymapOf } from '../../lib/keymap.pure';
import ShortcutList, { Keys } from './ShortcutList';
import VimKeysList from './vim/VimKeysList';
import { setKeyboardSettings, useKeyboardSettings } from './settings';

export default function KeyboardSection() {
  const settings = useKeyboardSettings();
  const leader = keymapOf(settings).leap;
  const changed = Object.keys(settings.keys).length > 0;
  return (
    <div className="space-y-5">
      <DecoHeading as="h3">Keyboard</DecoHeading>
      <div className="g-card p-5">
        <div className="g-togrow">
          <span id="kb-switch" className="flex-1 min-w-0">
            <span className="block font-semibold text-text">Single-key shortcuts and leap</span>
            <span className="block text-sm text-subtext-0">
              Work without the mouse. Press <Keys keys={[leader]} /> and every button, tab, row and field gets a
              two-letter label: type it to press that thing. <Keys keys={[leader]} /> labels where you are (an open
              dialog, task or event, so the labels stay few); <Keys keys={[leader, leader]} /> labels the whole window.
              Letters never act while you type in a field; Esc leaves the field. On this device only.
            </span>
          </span>
          <button
            type="button"
            onClick={() => setKeyboardSettings({ ...settings, on: !settings.on })}
            role="switch"
            aria-checked={settings.on}
            aria-labelledby="kb-switch"
            className="g-tog"
          >
            <span className="g-tog-k" />
          </button>
        </div>
        <div className="g-togrow mt-4">
          <span id="kb-vim" className="flex-1 min-w-0">
            <span className="block font-semibold text-text">Vim keys in text fields</span>
            <span className="block text-sm text-subtext-0">
              In a description, a comment, a note or a chat box: a field starts in Insert, so typing works as
              always. <Keys keys={['Esc']} /> gives Normal mode, <Keys keys={['Esc']} /> again leaves the field. A
              mark in the field's corner shows the mode. One-line boxes stay plain. On this device only.
            </span>
          </span>
          <button
            type="button"
            onClick={() => setKeyboardSettings({ ...settings, vim: !settings.vim })}
            role="switch"
            aria-checked={settings.vim === true}
            aria-labelledby="kb-vim"
            className="g-tog"
          >
            <span className="g-tog-k" />
          </button>
        </div>
        {settings.vim && (
          <div className="mt-4">
            <VimKeysList />
          </div>
        )}
      </div>
      <div className="g-card p-5 space-y-4">
        <div className="flex items-center gap-3">
          <p className="flex-1 text-sm text-subtext-0">
            To change a key, press its button (or leap to it), then the new key.{' '}
            {settings.on ? 'The Cmd/Ctrl ones always work.' : 'The single keys work once the switch above is on; the Cmd/Ctrl ones always do.'}
          </p>
          <button
            type="button"
            onClick={() => setKeyboardSettings({ ...DEFAULT_SETTINGS, on: settings.on, vim: settings.vim })}
            disabled={!changed}
            className="g-btn g-btn-ghost"
          >
            Reset to defaults
          </button>
        </div>
        <ShortcutList editable />
      </div>
    </div>
  );
}
