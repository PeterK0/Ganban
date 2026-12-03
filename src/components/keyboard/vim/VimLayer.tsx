// The mark in a field's corner (NORMAL / INSERT / VISUAL / V-LINE) while vim keys are on, and the
// `/` prompt or a note at the field's foot. Also hears focus and clicks for ./field.ts. Mounted
// once, by KeyboardLayer.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { adoptFocused, getVimView, onFocusIn, onFocusOut, onMouseUp, releaseAll, subscribeVim, vimOn } from './field';
import { subscribeKeyboardSettings } from '../settings';
import { letterBox } from './caret';
import { shownRect } from '../../../lib/scrollView';
import './vim.css';

export default function VimLayer() {
  const v = useSyncExternalStore(subscribeVim, getVimView, () => null);
  const [, setTick] = useState(0);

  useEffect(() => {
    let was = vimOn();
    if (was) adoptFocused();
    const off = subscribeKeyboardSettings(() => {
      const now = vimOn();
      if (now === was) return;
      was = now;
      if (now) adoptFocused();
      else releaseAll();
    });
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('mouseup', onMouseUp, true);
    return () => {
      off();
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('mouseup', onMouseUp, true);
    };
  }, []);

  // The mark follows its field when the page scrolls or the field grows.
  useEffect(() => {
    if (!v) return;
    const again = () => setTick((n) => n + 1);
    const ro = new ResizeObserver(again);
    ro.observe(v.el);
    window.addEventListener('scroll', again, true);
    window.addEventListener('resize', again);
    return () => {
      ro.disconnect();
      window.removeEventListener('scroll', again, true);
      window.removeEventListener('resize', again);
    };
  }, [v?.el]);

  if (!v || !v.el.isConnected) return null;
  const r = v.el.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  // What of the field shows in its pane, dialog or page: the mark sits in its lower right corner
  // and the prompt under it (inside, when the field runs on below the view), so both stay in
  // sight while the field or the pane scrolls.
  const seen = shownRect(v.el);
  if (!seen) return null;
  const foot = v.prompt ?? v.note;
  const tone = v.mode === 'INSERT' ? 'insert' : v.mode === 'NORMAL' ? 'normal' : 'visual';
  const box = v.cursor ? letterBox(v.el, v.cursor[0], v.cursor[1]) : null;
  const cut = seen.bottom < r.bottom - 1;
  const footTop = cut || seen.bottom + 24 > window.innerHeight ? seen.bottom - 46 : seen.bottom + 2;
  return createPortal(
    <div aria-hidden="true" data-leap-mark>
      {box && <span className="g-vim-cursor" style={{ left: box.left, top: box.top, width: box.width, height: box.height }} data-vim-cursor />}
      <span className={`g-vim-mark g-vim-${tone}`} style={{ right: window.innerWidth - seen.right + 4, top: seen.bottom - 22 }} data-vim-mark={v.mode}>
        {v.pending && <span className="g-vim-pending">{v.pending}</span>}
        {v.mode}
      </span>
      {foot && (
        <div className="g-vim-prompt" style={{ left: seen.left + 4, top: footTop, width: Math.max(120, seen.right - seen.left - 8) }} data-vim-prompt>
          {v.prompt ? (
            <>
              {v.prompt}
              <span className="g-vim-caret" />
            </>
          ) : (
            v.note
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}
