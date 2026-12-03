// The list of every shortcut, in groups (Leap, Go to, Scroll, Tasks, Panes, Act, Always on), with
// a search box over it (a shortcut's name or its keys). In Settings › Keyboard each shortcut can
// be changed (press the new keys); `?` shows the same list read-only in a dialog. The Cmd/Ctrl
// shortcuts are fixed, shown with ⌘ on a Mac.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { COMMANDS, GROUPS, browserTakes, chordName, keyName, keymapOf, rebind, shortcutMatches, showKeys, type Command, type CommandId } from '../../lib/keymap.pure';
import { isMac } from '../../lib/titleBar';
import { isTauri } from '../../lib/daemon';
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
    { label: 'File viewer: larger', keys: k(mod, '+') },
    { label: 'File viewer: smaller', keys: k(mod, '−') },
    { label: 'File viewer: back to 100 %', keys: k(mod, '0') },
    { label: 'File viewer: zoom with the wheel or a pinch', keys: [mac ? '⌘ wheel' : 'Ctrl+wheel'] },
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
      // Ctrl and a letter is a key of its own (Ctrl+w); Cmd and Alt aren't taken.
      const name = chordName(e) ?? (e.metaKey || e.ctrlKey || e.altKey ? null : keyName(e));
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

/** The search box over the list: any word order, case and accents; "n of m"; Esc clears. */
function ListSearch({ value, onChange, shown, total }: { value: string; onChange: (v: string) => void; shown: number; total: number }) {
  return (
    <div className="flex items-center gap-2">
      <div className="relative flex-1 min-w-0">
        <input
          type="text"
          role="searchbox"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && value) {
              e.preventDefault();
              e.stopPropagation();
              onChange('');
            }
          }}
          // Its Esc is its own while it holds a search (components/keyboard/dom.ts).
          data-own-esc={value ? '' : undefined}
          placeholder="Search shortcuts by name or key"
          aria-label="Search shortcuts"
          spellCheck={false}
          className="g-field g-field-sm !w-full !pr-7"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            title="Clear the search (Esc)"
            aria-label="Clear the search"
            className="absolute right-1 top-1/2 -translate-y-1/2 px-1.5 text-xs text-subtext-0 hover:text-text"
          >
            ✕
          </button>
        )}
      </div>
      {value.trim() && (
        <span className="shrink-0 text-xs text-subtext-0 tabular-nums" aria-live="polite">
          {shown} of {total}
        </span>
      )}
    </div>
  );
}

export default function ShortcutList({ editable = false }: { editable?: boolean }) {
  const settings = useKeyboardSettings();
  const map = keymapOf(settings);
  const [query, setQuery] = useState('');
  // A browser keeps Ctrl+W (and Ctrl+T, Ctrl+N) for itself: such a binding works in the desktop app.
  const browser = !isTauri();
  const [editing, setEditing] = useState<CommandId | null>(null);
  // A go-to key shows only for a view this user has (Finance only where it's installed).
  const views = useSyncExternalStore(subscribeGotoViews, getGotoViews, getGotoViews);
  const has = (c: Command) => c.group !== 'Go to' || views.includes(c.id.slice('goto.'.length) as GotoTarget);
  const shows = (c: Command) => has(c) && shortcutMatches(`${c.group} ${c.label}`, map[c.id], query);
  const twice = [map.leap, map.leap].join(' ');
  const twiceShows = shortcutMatches('Leap Pressed twice: the whole window', twice, query);
  const fixed = fixedShortcuts();
  const fixedShown = fixed.filter((s) => shortcutMatches(`Always on ${s.label}`, s.keys.join(' '), query));
  const total = COMMANDS.filter(has).length + 1 + fixed.length;
  const shownCount = COMMANDS.filter(shows).length + (twiceShows ? 1 : 0) + fixedShown.length;
  const desktopOnly = (c: Command) =>
    browser && browserTakes(map[c.id]) ? <span className="text-[11px] text-[color:var(--g-mut)]">desktop app only</span> : null;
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
          {desktopOnly(cmd)}
        </button>
      ) : (
        <span className="inline-flex items-center gap-2">
          <Keys keys={showKeys(map[cmd.id])} />
          {desktopOnly(cmd)}
        </span>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      <ListSearch value={query} onChange={setQuery} shown={shownCount} total={total} />
      {shownCount === 0 && <p className="text-sm text-subtext-0">No shortcut matches “{query.trim()}”.</p>}
      {GROUPS.filter((g) => COMMANDS.some((c) => c.group === g && shows(c)) || (g === 'Leap' && twiceShows)).map((g) => (
        <section key={g}>
          <div className="g-flbl">{g}</div>
          <div>
            {COMMANDS.filter((c) => c.group === g && shows(c)).map(row)}
            {g === 'Leap' && twiceShows && (
              <div className="g-frow !min-h-[40px]">
                <span className="flex-1 min-w-0 text-sm text-text">
                  Pressed twice: the whole window. Once labels only where you are: an open dialog, the pane you're in
                </span>
                <Keys keys={[map.leap, map.leap]} />
              </div>
            )}
          </div>
        </section>
      ))}
      {fixedShown.length > 0 && (
        <section>
          <div className="g-flbl">Always on</div>
          {fixedShown.map((s) => (
            <div key={s.label} className="g-frow !min-h-[40px]">
              <span className="flex-1 min-w-0 text-sm text-text">{s.label}</span>
              <Keys keys={s.keys} />
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
