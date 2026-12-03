// "Vim in text fields": what the vim keys do, read-only, in Settings › Keyboard and the `?` list.
// They can't be changed: they are vim's.

import { Keys } from '../ShortcutList';

const ROWS: { label: string; keys: string[] }[] = [
  { label: 'A field starts in Insert. Esc: Normal; Esc again leaves the field', keys: ['Esc', 'Esc'] },
  { label: 'Insert: before, after, at the line’s start or end, a new line below or above', keys: ['i', 'a', 'I', 'A', 'o', 'O'] },
  { label: 'Visual, Visual line', keys: ['v', 'V'] },
  { label: 'Move by letter and line (Enter moves down; it doesn’t post)', keys: ['h', 'j', 'k', 'l'] },
  { label: 'Move by word (W B E: by words with their signs)', keys: ['w', 'b', 'e'] },
  { label: 'Line start, first letter, line end; first and last line', keys: ['0', '^', '$', 'gg', 'G'] },
  { label: 'To or before a letter on the line, again, back', keys: ['f', 't', 'F', 'T', ';', ','] },
  { label: 'Paragraph back and on; the matching bracket', keys: ['{', '}', '%'] },
  { label: 'Half the field down, up', keys: ['Ctrl+d', 'Ctrl+u'] },
  { label: 'A count before any of them', keys: ['3w', '5j', '2dd'] },
  { label: 'Delete, change, yank with a move or a text object', keys: ['d', 'c', 'y'] },
  { label: 'The whole line; to the line’s end', keys: ['dd', 'cc', 'yy', 'D', 'C', 'Y'] },
  { label: 'Text objects: word, quotes, brackets, paragraph (i inside, a around)', keys: ['iw', 'i"', 'i(', 'i{', 'ip'] },
  { label: 'Delete a letter, replace it, change it, switch its case, join lines', keys: ['x', 'r', 's', '~', 'J'] },
  { label: 'Lower case, upper case, switch case, with a move or a text object', keys: ['gu', 'gU', 'g~'] },
  { label: 'Put after, before (a yank also goes to the clipboard)', keys: ['p', 'P'] },
  { label: 'Indent, outdent a line (a Markdown list item)', keys: ['>>', '<<'] },
  { label: 'Undo, redo (a run of typing is one step)', keys: ['u', 'Ctrl+r'] },
  { label: 'Repeat the last change', keys: ['.'] },
  { label: 'Search in the field, next, previous, the word under the cursor', keys: ['/', 'n', 'N', '*'] },
];

export default function VimKeysList() {
  return (
    <section>
      <div className="g-flbl">Vim in text fields</div>
      {ROWS.map((r) => (
        <div key={r.label} className="g-frow !min-h-[40px]">
          <span className="flex-1 min-w-0 text-sm text-text">{r.label}</span>
          <Keys keys={r.keys} />
        </div>
      ))}
    </section>
  );
}
