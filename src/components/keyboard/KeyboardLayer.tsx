// The keyboard layer: one global key listener and one overlay, mounted once per desktop window
// (main.tsx), nothing per screen. With the switch on (Settings › Keyboard) it runs leap (the
// leader, then a two-letter label), the `g` sequences, the scroll keys and the act keys, and Esc
// in a field leaves the field. Off, only Cmd/Ctrl+Enter (save the open editor) is heard.
// The rules are pure (lib/leap.pure.ts, lib/keymap.pure.ts); the DOM side is ./dom.ts.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from '../gilt';
import { IDLE, PREFIX_TIMEOUT_MS, labelled, leapLabels, paneStep, placeLabels, press, timeout, type KeyState, type Placed, type Step } from '../../lib/leap.pure';
import { STATUS_OF, chordActs, chordName, isChord, keyName, typingReason, type CommandId } from '../../lib/keymap.pure';
import { openSettings } from '../../lib/settingsNav';
import { logger } from '../../lib/logger';
import { OPEN_SHORTCUTS, SET_STATUS, gotoView, openSearch, type GotoTarget, type SetStatus } from './bus';
import {
  activate,
  choosePane,
  collectTargets,
  focusPane,
  herePane,
  markHere,
  paneChosen,
  paneOf,
  panesShown,
  pressAway,
  openRow,
  revealLanding,
  windowControls,
  leapRoot,
  escLeavesField,
  freeBeside,
  leaveField,
  listStep,
  nearestMarked,
  openEditor,
  scopeRoot,
  scrollArea,
  typingFacts,
  visibleIn,
  type Target,
} from './dom';
import { getKeyboardSettings, getKeymap, isRecording, subscribeKeyboardSettings } from './settings';
import ShortcutList from './ShortcutList';
import ScrollArea from '../ScrollArea';
import VimLayer from './vim/VimLayer';
import VimKeysList from './vim/VimKeysList';
import { vimKeydown, vimOn } from './vim/field';

interface Shown {
  targets: Target[];
  labels: string[];
  /** Where each label sits (lib/leap.pure placeLabels): none on another or on another target. */
  places: Placed[];
  typed: string;
  /** Labels show only where you are (a pane, the search's pane): the leader again widens. */
  canWiden: boolean;
}

/** How long a note ("No task open") stays. */
const NOTE_MS = 1600;
const MODIFIERS = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph', 'Fn'];
const LINE = 60;

/** Whether this window has the app's views (a task's or a pinned tab's own window has not). */
const hasViews = () => typeof window !== 'undefined' && !new URLSearchParams(window.location.search).get('pane');

/** Keep the open task's (or event's) row in view while the list redraws after J, K or a status (a pane opening narrows it, a status moves it). */
let following: ReturnType<typeof setTimeout>[] = [];
function followOpenRow() {
  // A new J or status starts afresh: the earlier checks would pull the list back to an old row.
  following.forEach(clearTimeout);
  following = [120, 400, 900].map((ms) =>
    setTimeout(() => {
      const row = openRow();
      if (row) revealLanding(row);
    }, ms),
  );
}

export default function KeyboardLayer() {
  const stateRef = useRef<KeyState>(IDLE);
  const [shown, setShown] = useState<Shown | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  /** A word on what a key did or why it did nothing ("No task open"), for a moment. */
  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [help, setHelp] = useState(false);
  const lastLeap = useRef<HTMLElement | null>(null);
  const waitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const shownRef = useRef<Shown | null>(null);
  shownRef.current = shown;

  useEffect(() => {
    const reset = () => {
      stateRef.current = IDLE;
      clearTimeout(waitTimer.current);
      setShown(null);
      setWaiting(null);
    };

    const say = (text: string) => {
      setNote(text);
      clearTimeout(noteTimer.current);
      noteTimer.current = setTimeout(() => setNote(null), NOTE_MS);
    };

    const run = (id: CommandId) => {
      const dialog = document.querySelector('[aria-modal="true"]') != null;
      // Going somewhere closes the open popovers and menus, as a click away would.
      if (!dialog && (id.startsWith('goto.') || id.startsWith('pane.') || id.startsWith('task.') || ['act.search', 'act.newTask', 'act.prevTab', 'act.nextTab'].includes(id))) pressAway();
      const go = (to: GotoTarget) => !dialog && gotoView(to);
      switch (id) {
        case 'goto.home': return go('home');
        case 'goto.projects': return go('projects');
        case 'goto.events': return go('events');
        case 'goto.atlas': return go('atlas');
        case 'goto.assistant': return go('assistant');
        case 'goto.contacts': return go('contacts');
        case 'goto.reports': return go('reports');
        case 'goto.finance': return go('finance');
        case 'goto.bin': return go('bin');
        case 'scroll.down':
        case 'scroll.up':
        case 'scroll.halfDown':
        case 'scroll.halfUp':
        case 'scroll.top':
        case 'scroll.bottom': {
          const el = scrollArea(lastLeap.current);
          if (!el) return;
          const half = Math.max(LINE, Math.round(el.clientHeight / 2));
          if (id === 'scroll.top') el.scrollTop = 0;
          else if (id === 'scroll.bottom') el.scrollTop = el.scrollHeight;
          else el.scrollBy({ top: id === 'scroll.down' ? LINE : id === 'scroll.up' ? -LINE : id === 'scroll.halfDown' ? half : -half });
          return;
        }
        case 'act.search':
          return !dialog && openSearch();
        case 'act.help':
          return setHelp((h) => !h);
        case 'act.newTask': {
          if (dialog) return;
          const press = () => visibleIn(scopeRoot(), '[data-kb="new-task"]')[0];
          const b = press();
          if (b) return activate(b);
          // In a project on another tab: its Tasks tab, then its "New task".
          const tasks = visibleIn(document, 'button[data-tab-id="tasks"]')[0];
          if (!tasks) return;
          tasks.click();
          let tries = 0;
          const again = () => {
            // Only while the Tasks tab is still the one showing.
            if (tasks.getAttribute('aria-current') !== 'page' && tries > 2) return;
            const n = press();
            if (n) activate(n);
            else if (++tries < 20) setTimeout(again, 50);
          };
          setTimeout(again, 0);
          return;
        }
        case 'act.prevTab':
        case 'act.nextTab': {
          if (dialog) return;
          const tabs = visibleIn(document, 'button[data-tab-id]');
          if (tabs.length < 2) return;
          const at = tabs.findIndex((t) => t.getAttribute('aria-current') === 'page');
          const next = (at + (id === 'act.nextTab' ? 1 : -1) + tabs.length) % tabs.length;
          tabs[next].click();
          return;
        }
        case 'act.timer': {
          // Also with a dialog open: the timer's task may be the one in the dialog.
          const b = nearestMarked('timer', lastLeap.current?.isConnected ? lastLeap.current : document.activeElement);
          if (b) b.click();
          return;
        }
        case 'task.next':
        case 'task.prev': {
          // As a click on that row: the open task's edits save, the pane's history moves.
          const row = listStep(id === 'task.next' ? 1 : -1);
          if (!row) return;
          lastLeap.current = row;
          activate(row);
          revealLanding(row);
          followOpenRow();
          return;
        }
        case 'status.todo':
        case 'status.inProgress':
        case 'status.done':
        case 'status.blocked': {
          const editor = openEditor(lastLeap.current?.isConnected ? lastLeap.current : document.activeElement);
          if (!editor) return say('No task open');
          const detail: SetStatus = { status: STATUS_OF[id]!, done: false };
          editor.dispatchEvent(new CustomEvent(SET_STATUS, { detail }));
          // The list may sort or regroup the task under its new status: its row stays in view.
          followOpenRow();
          return say(detail.done ? detail.status : 'The task is still opening');
        }
        case 'pane.left':
        case 'pane.right':
        case 'pane.cycle': {
          if (dialog) return;
          const panes = panesShown();
          if (panes.length < 2) return say('One pane here');
          const from = herePane()?.id ?? paneOf(document.activeElement) ?? 'main';
          const to = paneStep(panes.map((p) => p.id), from, id === 'pane.left' ? 'left' : id === 'pane.right' ? 'right' : 'cycle');
          const p = panes.find((x) => x.id === to);
          if (!p) return;
          choosePane(p.id);
          lastLeap.current = null;
          focusPane(p);
          markHere(true);
          return;
        }
        case 'pane.close': {
          if (dialog) return;
          // The docked task or event, or the search's pane over the content.
          const search = scopeRoot().matches('[data-search-pane]') ? scopeRoot() : null;
          const pane = search ?? panesShown().find((p) => p.id === 'side')?.el;
          const b = pane && visibleIn(pane, '[data-kb="pane-close"]')[0];
          if (!b) return say('No task or event open');
          // ✕: the pane saves its task or event, then hides or closes.
          b.click();
          choosePane(null);
          return;
        }
        case 'pane.editor': {
          if (dialog) return;
          const b = visibleIn(scopeRoot(), '[data-kb="editor-toggle"]')[0];
          if (!b) return say('No task or event pane here');
          // As Show editor / Hide editor: hiding saves the open task or event first (DetailPane).
          b.click();
          choosePane(null);
          return;
        }
        default:
          // 'leap' is the state machine's own.
          return;
      }
    };

    const apply = (step: Step) => {
      stateRef.current = step.state;
      const fx = step.effect;
      switch (fx.kind) {
        case 'open-leap':
        case 'widen': {
          if (fx.kind === 'widen' && !shownRef.current?.canWiden) return;
          const t0 = performance.now();
          const { root, exclude, canWiden } = leapRoot(fx.kind === 'widen');
          const targets = collectTargets(root, exclude);
          const labels = leapLabels(targets.map((t) => t.name), targets.map((t) => t.tier), getKeymap().leap.toLowerCase());
          const keep = targets.map((t, i) => ({ t, l: labels[i] })).filter((x) => x.l);
          const kept = keep.map((x) => x.t);
          const next = labelled(stateRef.current, keep.map((x) => x.l));
          stateRef.current = next.state;
          const places =
            next.state.mode === 'leap'
              ? placeLabels(kept, { width: window.innerWidth, height: window.innerHeight, avoid: windowControls() }, (i, b) => freeBeside(kept[i].el, b))
              : [];
          const ms = performance.now() - t0;
          if (ms > 30) logger.warn(`leap: ${targets.length} targets took ${ms.toFixed(0)} ms`);
          // The last count and time, for the smoke run and a curious eye in the console.
          (window as unknown as { __ganbanLeap?: object }).__ganbanLeap = { targets: targets.length, ms: Math.round(ms * 10) / 10, wide: fx.kind === 'widen' };
          if (next.state.mode === 'leap') setShown({ targets: kept, labels: keep.map((x) => x.l), places, typed: '', canWiden });
          else setShown(null);
          return;
        }
        case 'narrow':
          setShown((s) => (s ? { ...s, typed: fx.typed } : s));
          return;
        case 'pick': {
          const s = shownRef.current;
          reset();
          const i = s ? s.labels.indexOf(fx.label) : -1;
          if (!s || i < 0) return;
          const el = s.targets[i].el;
          if (!el.isConnected) return;
          lastLeap.current = el;
          // A leap into another pane, once you move between panes, takes you there.
          if (paneChosen()) choosePane(paneOf(el) ?? herePane()?.id ?? null);
          activate(el);
          revealLanding(el);
          return;
        }
        case 'cancel':
          reset();
          return;
        case 'wait':
          setNote(null);
          setWaiting(fx.prefix);
          clearTimeout(waitTimer.current);
          waitTimer.current = setTimeout(() => {
            const t = timeout(stateRef.current);
            stateRef.current = t.state;
            setWaiting(null);
          }, PREFIX_TIMEOUT_MS);
          return;
        case 'run':
          clearTimeout(waitTimer.current);
          setWaiting(null);
          run(fx.command);
          return;
        case 'pass':
          return;
      }
    };

    const onKey = (e: KeyboardEvent) => {
      // Vim keys in a text field come first: Esc there is Insert → Normal → out (./vim). Not the
      // key that ends a Ctrl+w chord: that one is the chord's.
      const inChord = stateRef.current.mode === 'prefix' && isChord(stateRef.current.prefix);
      if (!isRecording() && !inChord && vimKeydown(e)) return;
      if (isRecording() || !getKeyboardSettings().on) return;
      const st = stateRef.current;
      // Ctrl and a letter that starts a binding (Ctrl+w): it acts in a field too, and its second
      // key may come with Ctrl still held.
      const chord = chordName(e);
      if (chord && !e.repeat) {
        const map = getKeymap();
        const ours = st.mode === 'idle' ? chordActs(chord, { isComposing: e.isComposing, imeKey: e.keyCode === 229 }, map) : st.mode === 'prefix' && isChord(st.prefix);
        if (ours) {
          const step = press(st, chord, map);
          if (step.effect.kind === 'pass') return;
          // Ctrl+w then another Ctrl key that's no binding (Ctrl+C): the wait ends, the key does its thing.
          if (step.effect.kind === 'cancel') return apply(step);
          e.preventDefault();
          e.stopImmediatePropagation();
          apply(step);
          return;
        }
      }
      if (st.mode === 'idle') {
        if (escLeavesField(e)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          leaveField();
          return;
        }
        if (typingReason(typingFacts(e))) return;
      } else {
        if (MODIFIERS.includes(e.key)) return;
        // The focus went into a field or a menu meanwhile: give the keys back.
        const why = typingReason({ ...typingFacts(e), repeat: false, metaKey: false, ctrlKey: false, altKey: false });
        // (After Ctrl+w, typed in a field, the second key is still ours.)
        const chorded = st.mode === 'prefix' && isChord(st.prefix);
        if ((why === 'field' || why === 'menu') && !chorded) return apply({ state: IDLE, effect: { kind: 'cancel' } });
        // A shortcut with Cmd/Ctrl/Alt, or an IME, while labels show: they go, the key does its thing.
        if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.keyCode === 229) return apply({ state: IDLE, effect: { kind: 'cancel' } });
        if (e.repeat) {
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
      }
      const step = press(st, e.key === 'Escape' ? 'Escape' : keyName(e), getKeymap());
      if (step.effect.kind === 'pass') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      apply(step);
    };

    // Cmd/Ctrl+Enter, always on: a comment's form (data-kb-submit) posts, else the open editor
    // saves. Not where something else owns it: a handler before this one (the chat box), or a
    // view marked data-own-enter (the Oracle, whose window listener may come after this one).
    const onSave = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.defaultPrevented || e.isComposing) return;
      const a = document.activeElement as HTMLElement | null;
      const owner = visibleIn(document, '[data-own-enter]')[0];
      if (owner && (!a || a === document.body || owner.contains(a))) return;
      const form = a?.closest<HTMLFormElement>('form[data-kb-submit]');
      if (form) {
        e.preventDefault();
        form.requestSubmit();
        return;
      }
      const b = nearestMarked('save', a && a !== document.body ? a : lastLeap.current?.isConnected ? lastLeap.current : null);
      if (!b) return;
      e.preventDefault();
      b.click();
    };

    // The labels sit where the targets were: anything that moves the screen takes them away.
    const away = () => {
      if (stateRef.current.mode !== 'idle') reset();
    };
    const onHelp = () => setHelp(true);
    // The pane you're in: a thin gold edge (data-kb-here), kept in step with the page.
    let edgeFrame = 0;
    const edge = () => {
      if (edgeFrame) return;
      edgeFrame = requestAnimationFrame(() => {
        edgeFrame = 0;
        markHere(getKeyboardSettings().on);
      });
    };
    const edgeWatch = new MutationObserver(edge);
    edgeWatch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-open-item'] });
    // Once you move between panes, a click or the focus in another takes you there.
    const follow = (e: Event) => {
      if (!getKeyboardSettings().on || !paneChosen()) return;
      const p = paneOf(e.target as Element);
      if (p) choosePane(p);
      edge();
    };
    edge();
    // A dialog or a menu that opens or closes by itself (a reminder, a host answer) changes what's
    // in view: the labels go rather than point at what's now covered.
    const ours = (n: Node) => n instanceof Element && (n.querySelector('[data-leap-layer]') || n.matches('[data-leap-layer], [data-leap-mark]'));
    const watch = new MutationObserver((records) => {
      if (stateRef.current.mode !== 'leap') return;
      for (const r of records) for (const n of [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)]) if (!ours(n)) return reset();
    });
    watch.observe(document.body, { childList: true });
    // Switched off or rebound (here or in another window) while labels show: they go.
    const offSettings = subscribeKeyboardSettings(() => {
      if (stateRef.current.mode !== 'idle') reset();
      edge();
    });
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keydown', onSave);
    window.addEventListener('mousedown', away, true);
    window.addEventListener('mousedown', follow, true);
    window.addEventListener('focusin', follow, true);
    window.addEventListener('resize', edge);
    // A pane shown or hidden by a class (Show editor): after the click that did it.
    window.addEventListener('click', edge, true);
    window.addEventListener('wheel', away, { capture: true, passive: true });
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    window.addEventListener('blur', away);
    document.addEventListener('visibilitychange', away);
    window.addEventListener(OPEN_SHORTCUTS, onHelp);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keydown', onSave);
      window.removeEventListener('mousedown', away, true);
      window.removeEventListener('mousedown', follow, true);
      window.removeEventListener('focusin', follow, true);
      window.removeEventListener('resize', edge);
      window.removeEventListener('click', edge, true);
      edgeWatch.disconnect();
      cancelAnimationFrame(edgeFrame);
      markHere(false);
      window.removeEventListener('wheel', away, true);
      window.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', away);
      window.removeEventListener('blur', away);
      document.removeEventListener('visibilitychange', away);
      window.removeEventListener(OPEN_SHORTCUTS, onHelp);
      clearTimeout(waitTimer.current);
      clearTimeout(noteTimer.current);
      watch.disconnect();
      offSettings();
    };
  }, []);

  return (
    <>
      <VimLayer />
      {shown &&
        createPortal(
          <div className="g-leap-layer" aria-hidden="true" data-leap-layer>
            {shown.targets.map((_t, i) => {
              const l = shown.labels[i];
              const off = shown.typed && l[0] !== shown.typed;
              return (
                <span
                  key={l}
                  className={`g-leap${off ? ' g-leap-off' : ''}`}
                  data-label={l}
                  // Its place (placeLabels) is the box with the ring the chip's shadow draws.
                  style={{ left: shown.places[i].left + 1, top: shown.places[i].top + 1 }}
                >
                  <span className={shown.typed && !off ? 'g-leap-typed' : undefined}>{l[0]}</span>
                  {l[1]}
                </span>
              );
            })}
            {shown.canWiden && !shown.typed && (
              <div className="fixed bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-2 px-3 py-1.5 rounded bg-crust text-xs text-subtext-0 shadow-[0_0_0_1px_var(--color-gilt-b)]">
                <kbd className="g-kbd">{getKeymap().leap}</kbd> again for the whole window
              </div>
            )}
          </div>,
          document.body,
        )}
      {(waiting || note) &&
        createPortal(
          <div className="fixed bottom-4 right-4 z-[400] pointer-events-none flex items-center gap-2 text-xs text-subtext-0" role="status" data-leap-mark>
            {waiting ? (
              <>
                <kbd className="g-kbd">{waiting}</kbd>…
              </>
            ) : (
              <span className="px-2 py-1 rounded bg-crust shadow-[0_0_0_1px_var(--color-gilt-b)]">{note}</span>
            )}
          </div>,
          document.body,
        )}
      {help && (
        <Modal title="Keyboard shortcuts" onClose={() => setHelp(false)} className="w-[560px] max-h-[85vh]">
          <ScrollArea className="flex-1 min-h-0" contentClassName="px-6 pb-6 pt-3">
            {hasViews() && (
              <p className="text-sm text-subtext-0 mb-4">
                <button
                  type="button"
                  className="g-lnk"
                  onClick={() => {
                    setHelp(false);
                    openSettings('keyboard');
                  }}
                >
                  Change them in Settings › Keyboard
                </button>
              </p>
            )}
            <ShortcutList />
            {vimOn() && (
              <div className="mt-5">
                <VimKeysList />
              </div>
            )}
          </ScrollArea>
        </Modal>
      )}
    </>
  );
}

