import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import DecoHeading from './DecoHeading';
import { mainScroller, scrollersOf } from '../../lib/scrollView';

interface ModalProps {
  onClose: () => void;
  /** Rendered as a deco heading at the top, and names the dialog. */
  title?: ReactNode;
  children?: ReactNode;
  /** Extra classes on the panel, e.g. a size: `w-[560px]`, `h-[600px]`. */
  className?: string;
  /** Close when the scrim is clicked (default true). */
  closeOnScrim?: boolean;
}

const PAGE_KEYS = new Set(['PageDown', 'PageUp', 'Home', 'End']);

/** Page Down, Page Up, Home and End scroll the dialog when the focus is on something that doesn't
 * (a button, the panel, a search box): the browser scrolls only an area holding the focus. */
function pageKey(e: KeyboardEvent, panel: HTMLElement): boolean {
  if (!PAGE_KEYS.has(e.key) || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  const a = document.activeElement as HTMLElement | null;
  if (!a || !panel.contains(a) || a.isContentEditable || a.matches('textarea, select, [role="listbox"], [role="menu"], [role="tab"], [role="slider"], [role="option"], input[type="range"], input[type="number"]')) return false;
  // A one-line field (the search box) keeps Home and End for its caret.
  if (a instanceof HTMLInputElement && (e.key === 'Home' || e.key === 'End')) return false;
  // Inside an area that scrolls (not the panel itself): the browser's own Page Down moves it.
  if (scrollersOf(a, true).some((n) => n !== panel && panel.contains(n))) return false;
  const area = mainScroller(panel);
  if (!area) return false;
  const page = Math.max(40, area.clientHeight - 40);
  area.scrollTop =
    e.key === 'Home' ? 0 : e.key === 'End' ? area.scrollHeight : area.scrollTop + (e.key === 'PageDown' ? page : -page);
  return true;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

const isTopmost = (panel: HTMLElement): boolean => {
  const all = document.querySelectorAll('[aria-modal="true"]');
  return all[all.length - 1] === panel;
};

/** Gilt's modal: a `g-scrim` over the whole window (top bar included) with a
 * `g-modal` panel on top. Closes on Esc, traps Tab focus inside the panel and
 * gives focus back to whatever had it when it closes. */
export default function Modal({ onClose, title, children, className, closeOnScrim = true }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Keep the latest onClose without re-running the effect (and re-focusing)
  // on every parent render.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) {
      const first = panel.querySelector<HTMLElement>(FOCUSABLE);
      (first ?? panel).focus();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      // The topmost dialog only.
      if (panelRef.current && PAGE_KEYS.has(e.key) && isTopmost(panelRef.current) && pageKey(e, panelRef.current)) {
        e.preventDefault();
        return;
      }
      if (e.key !== 'Tab' || !panelRef.current) return;
      const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      );
      if (items.length === 0) {
        e.preventDefault();
        panelRef.current.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !panelRef.current.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !panelRef.current.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (previous && document.contains(previous)) previous.focus();
    };
  }, []);

  return createPortal(
    <>
      <div className="g-scrim" aria-hidden="true" onClick={closeOnScrim ? () => onCloseRef.current() : undefined} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        className={className ? `g-modal ${className}` : 'g-modal'}
      >
        {title && (
          <div id={titleId} className="flex-none px-6 pt-6">
            <DecoHeading as="div">{title}</DecoHeading>
          </div>
        )}
        {children}
      </div>
    </>,
    document.body,
  );
}
