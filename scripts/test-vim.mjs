#!/usr/bin/env node
// Unit test for vim keys in text fields (src/lib/vim.pure.ts). A table of cases in a compact
// notation: the text with `|` where the cursor is, the keys, and the text the keys leave with `|`
// at the cursor. Keys are letters as typed; <Esc>, <CR>, <BS>, <C-r> and the like are one key
// each. A case starts in Normal mode; in Insert mode the harness types as a field would.
// Transpiles the real source with esbuild.
//   node scripts/test-vim.mjs
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'vim-')), 'vim.mjs');
execSync(`npx esbuild src/lib/vim.pure.ts --bundle --format=esm --outfile=${out} --log-level=error`, { cwd: root, stdio: 'inherit' });
const V = await import(out);

let pass = 0, fail = 0;
const eq = (got, want, m) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else (fail++, console.log(`FAIL: ${m}\n  got  ${g}\n  want ${w}`));
};

const tokens = (keys) => keys.match(/<[^<>]+>|[\s\S]/gu) ?? [];

/** Run keys from Normal mode with the cursor at `|`. Returns the text with `|` at the cursor, and what happened. */
function run(before, keys, state) {
  const at = before.indexOf('|');
  let text = before.replace('|', '');
  let st = state ?? { ...V.initial(), mode: 'normal', run: null };
  let buf = { text, start: at, end: at };
  const yanks = [];
  let leave = false;
  const notes = [];
  for (const k of tokens(keys)) {
    if (st.mode === 'insert' && k !== '<Esc>') {
      // The field types: a letter, a line break, a backspace.
      const { start, end } = buf;
      if (k === '<BS>') {
        const a = start === end ? V.gPrev(buf.text, start) : start;
        buf = { text: buf.text.slice(0, a) + buf.text.slice(end), start: a, end: a };
      } else {
        const ch = k === '<CR>' ? '\n' : k;
        buf = { text: buf.text.slice(0, start) + ch + buf.text.slice(end), start: start + ch.length, end: start + ch.length };
      }
      continue;
    }
    const s = V.feed(st, buf, k);
    st = s.state;
    buf = s.buf;
    if (s.yank != null) yanks.push(s.yank);
    if (s.leave) leave = true;
    if (s.note) notes.push(s.note);
  }
  const cur = st.mode === 'visual' || st.mode === 'vline' ? st.cursor : buf.start;
  return { text: buf.text.slice(0, cur) + '|' + buf.text.slice(cur), st, buf, yanks, leave, notes };
}

/** A case: before, keys, after (and the mode it ends in, when not Normal). */
const T = (before, keys, after, mode = 'normal') => {
  const r = run(before, keys);
  eq(r.text, after, `${JSON.stringify(before)} ${keys}`);
  if (r.st.mode !== mode) eq(r.st.mode, mode, `${JSON.stringify(before)} ${keys}: the mode`);
};

// ----- moves
T('a|bc', 'h', '|abc');
T('|abc', 'h', '|abc');
T('a|bc', 'l', 'ab|c');
T('ab|c', 'l', 'ab|c');
T('|abcdef', '3l', 'abc|def');
T('|abcdef', '10l', 'abcde|f');
T('|abc', ' ', 'a|bc');
T('abc|', 'h', 'a|bc'); // a cursor past the end comes back onto the last letter first
T('|one two three', 'w', 'one |two three');
T('|one two three', '2w', 'one two |three');
T('|one two three', '5w', 'one two thre|e');
T('|foo.bar baz', 'w', 'foo|.bar baz');
T('|foo.bar baz', 'W', 'foo.bar |baz');
T('one |two', 'b', '|one two');
T('foo.bar |baz', 'b', 'foo.|bar baz');
T('foo.bar |baz', 'B', '|foo.bar baz');
T('|one two', 'e', 'on|e two');
T('on|e two', 'e', 'one tw|o');
T('|foo.bar baz', 'E', 'foo.ba|r baz');
T('|foo\n\nbar', 'w', 'foo\n|\nbar');
T('foo\n|\nbar', 'w', 'foo\n\n|bar');
T('foo\n\n|bar', 'b', 'foo\n|\nbar');
T('|foo  \n  bar', 'w', 'foo  \n  |bar');
T('   ab|c', '0', '|   abc');
T('   ab|c', '^', '   |abc');
T('|abc def', '$', 'abc de|f');
T('|ab\ncd\nef', '2$', 'ab\nc|d\nef');
T('|ab\ncd\nef', 'j', 'ab\n|cd\nef');
T('ab\n|cd\nef', 'k', '|ab\ncd\nef');
T('|ab\ncd\nef', '2j', 'ab\ncd\n|ef');
T('|ab\ncd\nef', '9j', 'ab\ncd\n|ef');
T('abc|d\nx\nabcd', 'jj', 'abcd\nx\nabc|d'); // the column is remembered
T('abc|d\nx\nabcd', 'j', 'abcd\n|x\nabcd');
T('a|b\nlonger', '$j', 'ab\nlonge|r'); // $ sticks to the end
T('ab\n|cd', '<Up>', '|ab\ncd');
T('|ab\n  cd', '<CR>', 'ab\n  |cd');
T('ab\n  c|d', '-', '|ab\n  cd');
T('ab\ncd\ne|f', 'gg', 'a|b\ncd\nef'); // the column stays (Neovim)
T('a|b\ncd\nef', 'G', 'ab\ncd\ne|f');
T('ab\ncd\nef', '2G', 'ab\n|cd\nef');
T('|ab\ncd\nef', '2gg', 'ab\n|cd\nef');
T('|a b c b', 'fb', 'a |b c b');
T('|a b c b', '2fb', 'a b c |b');
T('|a b c b', 'fb;', 'a b c |b');
T('a b c |b', 'Fb', 'a |b c b');
T('a b c |b', 'Fb,', 'a b c |b');
T('|a b c b', 'tb', 'a| b c b');
T('|a b c b', 'tb;', 'a b c| b');
T('a b c |b', 'Tb', 'a b| c b');
T('|abc', 'fz', '|abc');
T('|abc\nz', 'fz', '|abc\nz'); // f stays on its line
T('|p\nq\n\nr\ns\n\nt', '}', 'p\nq\n|\nr\ns\n\nt');
T('|p\nq\n\nr\ns\n\nt', '2}', 'p\nq\n\nr\ns\n|\nt');
T('p\nq\n\nr\ns\n\n|t', '{', 'p\nq\n\nr\ns\n|\nt');
T('p\n|q', '}', 'p\n|q');
T('p\nq\n\nr\n|s', '{', 'p\nq\n|\nr\ns');
T('p\nq\n\nr\n|s', '{{', '|p\nq\n\nr\ns');
T('|(a [b] c)', '%', '(a [b] c|)');
T('(a [b] c|)', '%', '|(a [b] c)');
T('|x (a) y', '%', 'x (a|) y');
T('f(|a, (b))', '%', 'f(a, (b|))'); // the next bracket on the line
T('|abc', '%', '|abc');
T('|a\nb\nc\nd', '<Down><Down>', 'a\nb\n|c\nd');

// ----- graphemes: an emoji or an accented letter is one letter
T('|é👍🏽x', 'l', 'é|👍🏽x');
T('|é👍🏽x', '2l', 'é👍🏽|x');
T('é👍🏽|x', 'h', 'é|👍🏽x');
T('|e\u0301b', 'l', 'e\u0301|b');
T('|👨‍👩‍👧 x', 'x', '| x');
T('|naïve café', 'w', 'naïve |café');
T('|naïve café', 'e', 'naïv|e café');
T('|aé', 'x', '|é');
T('|ab👍', '$', 'ab|👍');
T('|ab👍', 'rx', '|xb👍');
T('a|b', 'r👍', 'a|👍');
T('|αβγ δ', 'dw', '|δ');
T('|日本 語', 'w', '日本 |語');
T('|x 👍 y', 'w', 'x |👍 y');
T('|a\u0308b', '~', 'A\u0308|b');

// ----- counts
T('|abcdef', '3x', '|def');
T('ab|c', '5x', 'a|b');
T('|a\nb\nc\nd', '2dd', '|c\nd');
T('|one two three four', 'd2w', '|three four');
T('|one two three four', '2d2w', '|');
T('|one two three four', '3dw', '|four');
T('|aaaa', '3~', 'AAA|a');
T('|a\nb\nc\nd', '3J', 'a b| c\nd');

// ----- edits
T('a|bc', 'x', 'a|c');
T('ab|c', 'x', 'a|b');
T('|', 'x', '|');
T('a|bc', 'X', '|bc');
T('|abc', 'X', '|abc');
T('a|bc', 'rx', 'a|xc');
T('a|bc', '2rx', 'ax|x');
T('a|bc', '5rx', 'a|bc');
T('a|Bc', '~', 'ab|c');
T('ab|c', '~', 'ab|C');
T('|a\nb', 'J', 'a| b');
T('|a  \n   b', 'J', 'a  |b');
T('|a\n\nb', 'J', '|a\nb');
T('|a\n)b', 'J', 'a|)b');
T('|last', 'J', '|last');
T('one\n|two\nthree', 'dd', 'one\n|three');
T('one\ntwo\n|three', 'dd', 'one\n|two');
T('|only', 'dd', '|');
T('one\n  |two\nthree', 'dd', 'one\n|three');
T('one\n|two', 'dd', '|one');
T('|a\nb\nc', '5dd', '|');
T('|one two', 'dw', '|two');
T('one |two', 'dw', 'one| ');
T('|one\ntwo', 'dw', '|\ntwo');
T('o|ne two', 'de', 'o| two');
T('one tw|o', 'db', 'one |o');
T('ab|cdef', 'd$', 'a|b');
T('ab|cdef', 'D', 'a|b');
T('ab|cdef', 'd0', '|cdef');
T('  ab|cd', 'd^', '  |cd');
T('|a b c b', 'dfb', '| c b');
T('|a b c b', 'dtb', '|b c b');
T('a b c |b', 'dFb', 'a |b');
T('|one\ntwo\nthree', 'dj', '|three');
T('one\ntwo\n|three', 'dk', '|one');
T('|one\ntwo\nthree', 'dG', '|');
T('one\ntwo\n|three', 'dgg', '|');
T('|p\nq\n\nr', 'd}', '|\nr');
T('x |p\nq\n\nr', 'd}', 'x| \n\nr');
T('|(a b)c', 'd%', '|c');
T('|one\n\nthree', 'dw', '|\n\nthree');
T('|o\nb', 'dl', '|\nb');
T('on|e', 'dl', 'o|n');

T('|one two', 'cwX<Esc>', '|X two');
T('|one two', 'cwXY<Esc>', 'X|Y two');
T('o|ne two', 'ceX<Esc>', 'o|X two');
T('|a b', 'cwX<Esc>', '|X b');
T('one|  two', 'cwX<Esc>', 'one|Xtwo');
T('|one two three', 'c2wX<Esc>', '|X three');
T('ab|cdef', 'CX<Esc>', 'ab|X');
T('ab|cdef', 'c$X<Esc>', 'ab|X');
T('  one\n|two', 'ccX<Esc>', '  one\n|X');
T('|  one\ntwo', 'ccX<Esc>', '  |X\ntwo');
T('|abc', 'sX<Esc>', '|Xbc');
T('|abc', '2sX<Esc>', '|Xc');
T('|  abc', 'SX<Esc>', '  |X');
T('|', 'sX<Esc>', '|X');

T('ab|c', 'iX<Esc>', 'ab|Xc');
T('ab|c', 'aX<Esc>', 'abc|X');
T('|', 'aX<Esc>', '|X');
T('  ab|c', 'IX<Esc>', '  |Xabc');
T('ab|c', 'AX<Esc>', 'abc|X');
T('  a|b\nc', 'oX<Esc>', '  ab\n  |X\nc');
T('  a|b\nc', 'OX<Esc>', '  |X\n  ab\nc');
T('a|b', 'o<Esc>', 'ab\n|');
T('a|b', '3ix<Esc>', 'axx|xb');
T('a|b', 'iX', 'aX|b', 'insert');
T('a|b', 'iXY<BS><Esc>', 'a|Xb');
T('a|bc', 'i<Esc>', '|abc');
T('|abc', 'i<Esc>', '|abc');
T('a|b', 'iX<CR>Y<Esc>', 'aX\n|Yb');

T('|one\ntwo', 'yyp', 'one\n|one\ntwo');
T('|one\ntwo', 'yyP', '|one\none\ntwo');
T('one\n|two', 'yyp', 'one\ntwo\n|two');
T('|  one\ntwo', 'yyjp', '  one\ntwo\n  |one');
T('|one\ntwo', 'ddp', 'two\n|one');
T('|one two', 'ywP', 'one| one two');
T('|one two', 'yw$p', 'one twoone| ');
T('|ab', 'xp', 'b|a');
T('|ab', 'x2p', 'ba|a');
T('|ab', 'yl3P', 'aa|aab');
T('|one\ntwo', 'yy2p', 'one\n|one\none\ntwo');
T('|one\ntwo', 'yj$p', 'one\n|one\ntwo\ntwo');
T('ab|c', 'p', 'ab|c'); // nothing yanked: nothing put
T('|one two', 'yiwwviwp', 'one on|e');
T('|ab', 'Y$p', 'aba|b');

T('- |a\n- b', '>>', '    |- a\n- b');
T('- |a\n- b', '2>>', '    |- a\n    - b');
T('    - |a', '<<', '|- a');
T('  - |a', '<<', '|- a');
T('\t|a', '<<', '|a');
T('|a', '<<', '|a');
T('|a\n\nb', '>2j', '    |a\n\n    b');
T('|a\nb\n\nc', '>ip', '    |a\n    b\n\nc');

// ----- undo and redo
T('|one two', 'dwu', '|one two');
T('|one two', 'dwu<C-r>', '|two');
T('|a b c', 'dwdwuu', '|a b c');
T('|a b c', 'dwdw2u', '|a b c');
T('|a b c', 'dwdwuu<C-r>', '|b c');
T('a|b', 'iXYZ<Esc>u', 'a|b'); // a typed run is one step
T('|one two', 'cwX<Esc>u', '|one two'); // cw and its typing are one step
T('|x', 'u', '|x');
T('|x', '<C-r>', '|x');
T('|ab\ncd', 'jddu', 'ab\n|cd');
T('|abc', 'xxu<C-r>x', '|');
T('|abc', 'xuxu', '|abc');

// ----- the dot
T('|a b c d', 'dw.', '|c d');
T('|a b c d', 'dw2.', '|d');
T('|abcdef', 'x..', '|def');
T('|abcdef', '2x.', '|ef');
T('|one two three', 'cwX<Esc>w.', 'X |X three');
T('|a\nb\nc\nd\ne\nf', '2dd.', '|e\nf');
T('|a\nb', 'oX<Esc>.', 'a\nX\n|X\nb');
T('|ab', 'AX<Esc>j.', 'abX|X');
T('|a\nb', 'AX<Esc>j.', 'aX\nb|X');
T('|ab', 'iX<Esc>.', '|XXab');
T('|aaaa', 'rx..', '|xaaa');
T('|aaaa', 'rxl.l.', 'xx|xa');
T('|ab cd', '~.', 'AB| cd');
T('|- a\n- b', '>>j.', '    - a\n    |- b');
T('|a\nb\nc', 'J.', 'a b| c');
T('|one two', 'ciwX<Esc>w.', 'X |X');
T('|a\nb', 'ddu.', '|b');
T('|xy', 'ixyz<BS><Esc>.', 'xx|yyxy');
T('|one two three four', 'vlld.', '|o three four'); // the dot takes as many letters again
T('|a\nb\nc\nd', 'Vjd.', '|');
T('|ab\ncd\nef', 'Vd.', '|ef');
T('|abc', 'x.u', '|bc');
T('|a1 a2 a3', 'cwX<Esc>ww.u', 'X a2 |a3');
T('|one two', 'yw.', '|one two'); // a yank is no change
T('|one', '.', '|one');
T('|one two three', 'dwu.', '|two three');

// ----- text objects
T('foo b|ar baz', 'diw', 'foo | baz');
T('foo b|ar baz', 'daw', 'foo |baz');
T('foo b|az', 'daw', 'fo|o');
T('foo |  baz', 'diw', 'foo|baz');
T('foo |  baz', 'daw', 'fo|o');
T('f|oo', 'ciwX<Esc>', '|X');
T('|', 'diw', '|');
T('foo.b|ar', 'diW', '|');
T('a "b|cd" e', 'di"', 'a "|" e');
T('a "b|cd" e', 'da"', 'a |e');
T('a |"bcd" e', 'di"', 'a "|" e');
T('a "bcd|" e', 'di"', 'a "|" e');
T('a "bcd" |e', 'di"', 'a "bcd" |e');
T('|a "bcd" e', 'di"', 'a "|" e'); // the first pair after the cursor
T('a "|" e', 'di"', 'a "|" e');
T('a "|" e', 'ci"X<Esc>', 'a "|X" e');
T('a "|" e', 'da"', 'a |e');
T("a 'b|c' d", "di'", "a '|' d");
T("a 'b|c' d", "da'", 'a |d');
T('x `a|b` y', 'di`', 'x `|` y');
T('x `a|b` y', 'ca`Z<Esc>', 'x |Zy');
T('f(a, |b)', 'di(', 'f(|)');
T('f(a, |b)', 'di)', 'f(|)');
T('f(a, |b)', 'dib', 'f(|)');
T('f(a, |b)', 'da(', '|f');
T('f(a, (|b))', 'di(', 'f(a, (|))');
T('f(a, (b)|)', 'di(', 'f(|)');
T('f|(a)', 'di(', 'f(|)');
T('f(|)', 'di(', 'f(|)');
T('f(|)', 'ci(X<Esc>', 'f(|X)');
T('f(|)', 'da(', '|f');
T('|no parens', 'di(', '|no parens');
T('a [b |c] d', 'di[', 'a [|] d');
T('a [b |c] d', 'da]', 'a | d');
T('a {b |c} d', 'di{', 'a {|} d');
T('a {b |c} d', 'diB', 'a {|} d');
T('a {b |c} d', 'da{', 'a | d');
T('a <b |c> d', 'di<', 'a <|> d');
T('if {\n  |a\n  b\n}', 'di{', 'if {\n|}');
T('if {\n  |a\n  b\n}', 'ci{X<Esc>', 'if {\n  |X\n}'); // its indent stays
T('a\nb|\n\nc\nd', 'dip', '|\nc\nd');
T('a\nb|\n\nc\nd', 'dap', '|c\nd');
T('a\nb\n\n|c\nd', 'dap', 'a\n|b');
T('a\nb\n\n|c\nd', 'dip', 'a\nb\n|');
T('a\n|\n\nb', 'dip', 'a\n|b');
T('a\n|\n\nb', 'dap', '|a');
T('|a\nb', 'yipP', '|a\nb\na\nb');
T('a (|b c) d', 'ya(P', 'a (b c|)(b c) d');

// ----- Visual
T('|abcdef', 'vlld', '|def');
T('|abcdef', 'vlly$p', 'abcdefab|c');
T('|abcdef', 'vllx', '|def');
T('|abcdef', 'vllcX<Esc>', '|Xdef');
T('|abc', 'vl~', '|ABc');
T('|abc', 'vlU', '|ABc');
T('|ABC', 'vlu', '|abC');
T('|abc', 'v$d', '|');
T('ab|cdef', 'vhhd', '|def');
T('|abc def', 'vey', '|abc def');
T('|abc def', 'vey$p', 'abc defab|c');
T('|a\nb\nc', 'Vjd', '|c');
T('|a\nb\nc', 'Vjy', '|a\nb\nc');
T('|a\nb\nc', 'VjyGp', 'a\nb\nc\n|a\nb');
T('|a\nb\nc', 'VjcX<Esc>', '|X\nc');
T('a\n|b', 'Vd', '|a');
T('|- a\n- b', 'Vj>', '    |- a\n    - b');
T('    |- a\n    - b', 'Vj<', '|- a\n- b');
T('|a\nb\nc', 'VjJ', 'a| b\nc');
T('|abcd', 'vlrx', '|xxcd');
T('foo b|ar baz', 'viwd', 'foo | baz');
T('foo b|ar baz', 'vawd', 'foo |baz');
T('f(a, |b)', 'vi(d', 'f(|)');
T('a\n|b\n\nc', 'vipd', '|\nc');
T('|abcdef', 'vllohd', '|def');
T('|abcdef', 'vlloh', '|abcdef', 'visual');
T('|abc', 'v<Esc>', '|abc');
T('|abc', 'vv', '|abc');
T('|abc', 'vV', '|abc', 'vline');
T('|abc', 'vl', 'a|bc', 'visual');
T('|a b a', 'v/a<CR>d', '|');
T('|a b a c', 'v/a<CR>d', '| c');
T('|abcdef', 'vlld.', '|');
T('|a\nb', 'vjd', '|');
T('a|b\ncd\nef', 'vjd', '|a\nef');

// ----- search
T('|foo bar foo', '/foo<CR>', 'foo bar |foo');
T('|foo bar foo', '/foo<CR>n', '|foo bar foo');
T('|foo bar foo', '/foo<CR>N', '|foo bar foo');
T('|a Foo foo', '/foo<CR>', 'a |Foo foo'); // smart case: lower case matches either
T('|a foo Foo', '/Foo<CR>', 'a foo |Foo');
T('|a foo', '/zz<CR>', '|a foo');
T('|a foo', '/fo<Esc>', '|a foo');
T('|a foo', '/fx<BS>o<CR>', 'a |foo');
T('|a foo', '/<BS>', '|a foo');
T('|foo foobar foo', '*', 'foo foobar |foo');
T('|foo foobar foo', '*n', '|foo foobar foo');
T('foo foobar |foo', '#', '|foo foobar foo');
T('|a.b a.b', '/.b<CR>', 'a|.b a.b');
T('|x a(b) a(b)', '/a(<CR>n', 'x a(b) |a(b)');
T('|a\nfoo', '/foo<CR>dd', '|a');
T('|foo bar foo', '/foo<CR>/<CR>', '|foo bar foo');
T('|foo bar foo', '?bar<CR>', 'foo |bar foo');
T('|ab ab', '/ab<CR>x', 'ab |b');
{
  const r = run('|a foo', '/zz<CR>');
  eq(r.notes, ['Pattern not found: zz'], 'a search with no match says so');
  eq(V.promptText(run('|a', '/fo').st), '/fo', 'the prompt shows what is typed');
  eq(run('|a', '/fo').st.mode, 'search', 'the prompt is open');
}

// ----- Esc, modes and the mark
{
  const r = run('a|b', '<Esc>');
  eq(r.leave, true, 'Esc in Normal leaves the field');
  eq(r.text, 'a|b', 'and changes nothing');
  eq(run('a|b', 'd<Esc>').leave, false, 'Esc after an operator only cancels it');
  eq(run('a|b', 'd<Esc>x').text, '|a', 'and the next key starts afresh');
  eq(run('a|bc', '3<Esc>x').text, 'a|c', 'a count is cancelled too');
  eq(run('a|b', 'v<Esc>').leave, false, 'Esc in Visual gives Normal');
  eq(V.modeLabel(run('a|b', 'v').st), 'VISUAL', 'the mark says VISUAL');
  eq(V.modeLabel(run('a|b', 'V').st), 'V-LINE', 'and V-LINE');
  eq(V.modeLabel(run('a|b', 'i').st), 'INSERT', 'and INSERT');
  eq(V.modeLabel(run('a|b', '').st), 'NORMAL', 'and NORMAL');
  eq(V.modeLabel(run('a|b', '/').st), 'NORMAL', 'the prompt keeps the mode it came from');
}
{
  // Entering a field starts in Insert; Esc gives Normal with the cursor on the letter before the caret.
  let st = V.enter(V.initial(), { text: 'abc', start: 3, end: 3 });
  eq(st.mode, 'insert', 'a field starts in Insert');
  const s = V.feed(st, { text: 'abc', start: 3, end: 3 }, '<Esc>');
  eq([s.state.mode, s.buf.start, s.buf.end], ['normal', 2, 3], 'Esc: Normal, the cursor on the last letter shown as a one-letter selection');
  eq(s.leave, false, 'the first Esc stays in the field');
  const s2 = V.feed(s.state, s.buf, '<Esc>');
  eq(s2.leave, true, 'the second Esc leaves it');
  // Typing then leaving the field by a click: one undo step, and the next entry is Insert again.
  st = V.enter(V.initial(), { text: 'ab', start: 2, end: 2 });
  st = V.leave(st, { text: 'abXY', start: 4, end: 4 });
  eq([st.mode, st.undo.length], ['insert', 1], 'a run ended by a blur is one undo step');
  const back = V.enter(st, { text: 'abXY', start: 4, end: 4 });
  const n = V.feed(back, { text: 'abXY', start: 4, end: 4 }, '<Esc>');
  const u = V.feed(n.state, n.buf, 'u');
  eq(u.buf.text, 'ab', 'and u takes it back');
  eq(V.feed(n.state, n.buf, 'v').buf, { text: 'abXY', start: 3, end: 4 }, 'Visual shows its selection');
  const vl = V.feed(V.feed(n.state, n.buf, 'V').state, n.buf, '<Esc>');
  eq(vl.state.mode, 'normal', 'Esc from V-LINE');
}
{
  // A click in Normal moves the cursor where it landed; in Visual it ends the selection.
  const r = run('|abc', 'v');
  const c = V.feed(r.st, { text: 'abc', start: 2, end: 2 }, '<Click>');
  eq([c.state.mode, c.buf.start, c.buf.end], ['normal', 2, 3], 'a click ends Visual and puts the cursor there');
}

// ----- yank goes to the clipboard; the register is the field's
{
  eq(run('|one two', 'yw').yanks, ['one '], 'yw yanks the word and its space');
  eq(run('|one\ntwo', 'yy').yanks, ['one\n'], 'yy yanks the line');
  eq(run('|one two', 'Y').yanks, ['one two'], 'Y yanks to the end of the line (as Neovim)');
  eq(run('|one two', 'viwy').yanks, ['one'], 'Visual y');
  eq(run('|one two', 'dw').yanks, [], 'a delete fills the register but not the clipboard');
  eq(run('|one two', 'dw').st.reg, { text: 'one ', line: false }, 'the register holds it');
}

// ----- the end of a line and of the text, an empty field
T('|', 'dd', '|');
T('|', 'p', '|');
T('|', 'w', '|');
T('|', 'b', '|');
T('|', 'G', '|');
T('|', 'J', '|');
T('|', '~', '|');
T('|', 'yyp', '\n|');
T('|', 'oa<Esc>', '\n|a');
T('|', 'Oa<Esc>', '|a\n');
T('|', 'u', '|');
T('|', 'dw', '|');
T('|', 'ciwX<Esc>', '|X');
T('|', '>>', '|');
T('|', '/a<CR>', '|');
T('|', '*', '|');
T('|', 'vd', '|');
T('|', 'Vd', '|');
T('ab|\n', 'x', '|a\n');
T('ab\n|', 'x', 'ab\n|');
T('ab\n|', 'k', '|ab\n');
T('ab\n|', 'dd', '|ab');
T('ab\n\n|', 'dd', 'ab\n|');
T('|ab\n', 'G', 'ab\n|');
T('|a\n\n\n', '}', 'a\n|\n\n');
T('|abc', 'e', 'ab|c');
T('ab|c', 'e', 'ab|c');
T('ab|c', 'w', 'ab|c');
T('ab|c', 'dw', 'a|b');
T('abc |  ', 'dw', 'abc| ');

// ----- CRLF pasted in is mended to plain line breaks
T('|a\r\nb', 'j', 'a\n|b');
T('a\r\n|b', 'dd', '|a');
T('|a\r\nb\r\nc', 'dd', '|b\nc');

// ----- what wants a typed character, not a key's place
{
  eq(V.wantsChar(run('|a', 'f').st), true, 'f waits for a letter');
  eq(V.wantsChar(run('|a', 'd2t').st), true, 'an operator with t too');
  eq(V.wantsChar(run('|a', 'r').st), true, 'r too');
  eq(V.wantsChar(run('|a', 'di').st), false, 'a text object takes a key');
  eq(V.wantsChar(run('|a', 'd').st), false, 'an operator takes a key');
  eq(V.wantsChar(run('|a', '/').st), true, 'the prompt takes letters');
  T('|a ж b', 'fж', 'a |ж b');
  T('|ab', 'f<Esc>l', 'a|b');
}

// ----- after the vim user's pass and the review
T('|a\nb', '3ox<Esc>', 'a\nx\nx\n|x\nb');
T('a\n|b', '2Ox<Esc>', 'a\nx\n|x\nb');
T('  |a', '2oxy<Esc>', '  a\n  xy\n  x|y');
T('|a\nb', '3ox<Esc>u', 'a\n|b');
T('|ab\ncd', 'v$d', '|cd');
T('|ab\ncd', 'v$y$p', 'ab|ab\n\ncd');
T('|abc\nx\nabc', 'v$yj', 'abc\n|x\nabc');
T('|one two', 'gUiw', '|ONE two');
T('o|ne two', 'gUU', 'O|NE TWO');
T('|One Two', 'guu', '|one two');
T('|One Two', 'g~w', '|oNE Two');
T('|one\ntwo', 'gUj', '|ONE\nTWO');
T('|one two', 'gUiww.', 'ONE |TWO');
T('|one two', 'gUgU', '|ONE TWO');
T('ab|cd', 'r<CR>', 'ab\n|d');
T('a|bcd', '2r<CR>', 'a\n|d');
T('|abcdef', '4|', 'abc|def');
T('abc|def', '|', '|abcdef');
T('|abc  \nx', 'g_', 'ab|c  \nx');
T('|abc  ', 'dg_', '|  ');
T('|a\nb\nc\nd', '50%', 'a\n|b\nc\nd');
T('|a\nb\nc\nd', '100%', 'a\nb\nc\n|d');
{
  // A field showing other text than the engine left (another task, a sent message): no undo back to the old.
  let r = run('|one', 'x');
  let st = V.enter(r.st, { text: 'other', start: 0, end: 0 });
  const s = V.feed(st, { text: 'other', start: 0, end: 0 }, '<Esc>');
  eq(V.feed(s.state, s.buf, 'u').buf.text, 'other', 'u does not bring back another text');
  st = V.enter(r.st, { text: r.buf.text, start: 0, end: 0 });
  const s2 = V.feed(st, { text: r.buf.text, start: 0, end: 0 }, '<Esc>');
  eq(V.feed(s2.state, s2.buf, 'u').buf.text, 'one', 'the same text keeps its undo across focus');
}

// ----- unknown keys do nothing and lose nothing
T('a|b', 'q', 'a|b');
T('a|b', 'Z', 'a|b');
T('a|b', 'dq', 'a|b');
T('a|b', 'dqx', '|a');
T('a|b', 'g?', 'a|b');
T('a|b', 'diq', 'a|b');
T('a|b', '<Tab>', 'a|b');
T('a|b', '<CR>', 'a|b');

// ----- a held key
{
  let r = run('|' + 'x\n'.repeat(400), '');
  const t0 = performance.now();
  let st = r.st, buf = r.buf;
  for (let i = 0; i < 300; i++) ({ state: st, buf } = V.feed(st, buf, 'j'));
  const ms = performance.now() - t0;
  eq(buf.start, 600, '300 j moves down 300 lines');
  eq(ms < 300, true, `a held j stays quick (${ms.toFixed(0)} ms for 300)`);
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
