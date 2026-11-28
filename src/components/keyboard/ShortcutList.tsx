// The list of every shortcut, in groups (Leap, Go to, Scroll, Tasks, Act, Always on). In Settings ›
// Keyboard each single-key shortcut can be changed (press the new key); `?` shows the same list
// read-only in a dialog. The Cmd/Ctrl shortcuts are fixed, shown with ⌘ on a Mac.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { COMMANDS, GROUPS, keyName, keymapOf, rebind, showKeys, type Command, type CommandId } from '../../lib/keymap.pure';
import { isMac } from '../../lib/titleBar';
import { setKeyboardSettings, setRecording, useKeyboardSettings } from './settings';
import { getGotoViews, subscribeGotoViews, type GotoTarget } from './bus';

export function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="inline-flex items-center gap-1">
      {keys.map((k, i) => (
        <kbd key={i} className="g-kbd">{k}</kbd>
      ))}
    </span>
  );
}

/** The Cmd/Ctrl shortcuts: always on, not changeable. */
export function fixedShortcuts(): { label: string; keys: string[] }[] {
  const mac = isMac();
  const mod = mac ? '⌘' : 'Ctrl';
  const k = (...ks: string[]) => (mac ? [ks.join('')] : [ks.join('+')]);
  return [
    { label: 'Search', keys: k(mod, 'K') },
    { label: 'Settings', keys: k(mod, ',') },
    { label: 'Save the open task or event (in a comment: post it)', keys: k(mod, mac ? '↩' : 'Enter') },
    { label: 'Show or hide the sidebar', keys: k(mod, 'B') },
    { label: 'Back', keys: mac ? k(mod, '[') : ['Alt+←'] },
    { label: 'Forward', keys: mac ? k(mod, ']') : ['Alt+→'] },
    { label: 'A second window (desktop app)', keys: k(mod, mac ? '⇧' : 'Shift', 'N') },
    { label: 'Leave a field (with single keys on); close a dialog or pane', keys: ['Esc'] },
  ];
}

/** Press the new keys: one for a one-key shortcut, two for a two-key one. Esc gives up. */
function Recorder({ cmd, onDone }: { cmd: Command; onDone: (keys: string | null) => void }) {
  const want = cmd.keys.split(' ').length;
  const [got, setGot] = useState<string[]>([]);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  useEffect(() => {
    const onDone = (keys: string | null) => doneRef.current(keys);
    setRecording(true);
    const typed: string[] = [];
    const onKey = (e: KeyboardEvent) => {
      if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape') return onDone(null);
      const name = e.metaKey || e.ctrlKey || e.altKey ? null : keyName(e);
      if (!name) return;
      typed.push(name);
      setGot([...typed]);
      if (typed.length >= want) onDone(typed.join(' '));
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      setRecording(false);
    };
  }, [want]);
  return (
    <span className="g-on inline-flex items-center gap-2 min-h-[32px] px-2.5 rounded text-sm" role="status">
      {got.length ? <Keys keys={showKeys(got.join(' '))} /> : null}
      {want === 2 ? `Press ${got.length ? 'the second key' : 'two keys, one after the other'}…` : 'Press the new key…'}
      <span className="text-xs text-[color:var(--g-mut)]">Esc keeps it</span>
    </span>
  );
}

export default function ShortcutList({ editable = false }: { editable?: boolean }) {
  const settings = useKeyboardSettings();
  const map = keymapOf(settings);
  const [editing, setEditing] = useState<CommandId | null>(null);
  // A go-to key shows only for a view this user has (Finance only where it's installed).
  const views = useSyncExternalStore(subscribeGotoViews, getGotoViews, getGotoViews);
  const shows = (c: Command) => c.group !== 'Go to' || views.includes(c.id.slice('goto.'.length) as GotoTarget);
  const [error, setError] = useState<{ id: CommandId; text: string } | null>(null);

  const done = (id: CommandId) => (keys: string | null) => {
    setEditing(null);
    if (keys == null) return;
    const r = rebind(settings, id, keys);
    if (r.ok) {
      setError(null);
      setKeyboardSettings(r.settings);
    } else setError({ id, text: r.error });
  };

  const row = (cmd: Command) => (
    <div key={cmd.id} className="g-frow !min-h-[40px]">
      <span className="flex-1 min-w-0 text-sm text-text">
        {cmd.label}
        {error?.id === cmd.id && <span className="block text-xs text-error" role="alert">{error.text}</span>}
      </span>
      {editing === cmd.id ? (
        <Recorder cmd={cmd} onDone={done(cmd.id)} />
      ) : editable ? (
        <button
          type="button"
          onClick={() => {
            setError(null);
            setEditing(cmd.id);
          }}
          className="inline-flex items-center gap-2 min-h-[32px] px-1.5 rounded hover:bg-surface-0"
          title="Change: press the new key"
          data-leap={cmd.label}
          aria-label={`${cmd.label}: ${map[cmd.id]}. Change`}
        >
          <Keys keys={showKeys(map[cmd.id])} />
          {settings.keys[cmd.id] != null && <span className="text-[11px] text-[color:var(--g-mut)]">changed</span>}
        </button>
      ) : (
        <Keys keys={showKeys(map[cmd.id])} />
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      {GROUPS.filter((g) => COMMANDS.some((c) => c.group === g && shows(c))).map((g) => (
        <section key={g}>
          <div className="g-flbl">{g}</div>
          <div>
            {COMMANDS.filter((c) => c.group === g && shows(c)).map(row)}
            {g === 'Leap' && (
              <div className="g-frow !min-h-[40px]">
                <span className="flex-1 min-w-0 text-sm text-text">
                  Pressed twice: the whole window. Once labels only where you are: an open dialog, task or event
                </span>
                <Keys keys={[map.leap, map.leap]} />
              </div>
            )}
          </div>
        </section>
      ))}
      <section>
        <div className="g-flbl">Always on</div>
        {fixedShortcuts().map((s) => (
          <div key={s.label} className="g-frow !min-h-[40px]">
            <span className="flex-1 min-w-0 text-sm text-text">{s.label}</span>
            <Keys keys={s.keys} />
          </div>
        ))}
      </section>
    </div>
  );
}
