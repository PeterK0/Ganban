#!/usr/bin/env node
/**
 * The smoke run: opens the app in a headless browser and walks the paths the owner uses every day, so a lane finds a
 * broken screen before he does. docs/dev/TESTING.md § Smoke run has the details.
 *
 *   npm run qa:smoke                        # its own throwaway host on 8814, every path but the slow ones
 *   npm run qa:smoke -- --port 8830         # another port
 *   npm run qa:smoke -- --url http://127.0.0.1:8823   # a QA host that's already running (scripts/qa-host.sh)
 *   npm run qa:smoke -- --only task-autosave   # one path (repeat --only for more)
 *   npm run qa:smoke -- --full              # adds finance-large (6,000 lines)
 *   npm run qa:smoke -- --list              # the paths, and stop
 *   npm run qa:smoke -- --headed            # watch it (a visible window)
 *   npm run qa:smoke -- --browser-url http://127.0.0.1:9222   # drive a browser you started (you hold the lock)
 *
 * It needs a built host (target/debug/ganban-server and dist/): build first, it never builds. It runs
 * scripts/qa-host.sh on a fresh seed of fictional data (scripts/gilt-qa-seed.mjs) in /tmp, never a real gansty.db.
 *
 * The browser: SMOKE_BROWSER if set, else the first of Brave, Chrome and Chromium at their usual places. Only one
 * browser may run at a time on a shared machine, so it takes /tmp/gilt-qa.lock (a folder) and waits while another
 * run holds it. On every exit it stops the host and the browser, and deletes the browser's profile and the host's data.
 *
 * Each path is one function in PATHS below. A path fails on a wrong result, a console error, a page error or a React
 * key warning; then its screenshot and console go to /tmp/ganban-smoke/<run>/ and the run goes on. Exit 1 if any
 * path failed.
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCK = '/tmp/gilt-qa.lock';
const RUN = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
const OUT = `/tmp/ganban-smoke/${RUN}`;

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const o = { port: 8814, url: null, only: [], full: false, list: false, headed: false, browserUrl: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) usage(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--port') o.port = Number(next());
    else if (a === '--url') o.url = next().replace(/\/+$/, '');
    else if (a === '--only') o.only.push(...next().split(','));
    else if (a === '--full') o.full = true;
    else if (a === '--list') o.list = true;
    else if (a === '--headed') o.headed = true;
    else if (a === '--browser-url') o.browserUrl = next();
    else if (a === '--help' || a === '-h') usage();
    else usage(`unknown argument ${a}`);
  }
  if (!Number.isInteger(o.port) || o.port < 1024) usage('--port wants a number');
  return o;
}

function usage(msg) {
  if (msg) console.error(msg);
  console.error(
    'usage: npm run qa:smoke -- [--port N | --url URL] [--only NAME]… [--full] [--list] [--headed] [--browser-url URL]',
  );
  process.exit(2);
}

// ---------------------------------------------------------------- small helpers

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class SmokeError extends Error {}
/** Fail the path with a message that says what was expected. */
function expect(cond, msg) {
  if (!cond) throw new SmokeError(msg);
}

/** Polls `fn` (in Node) until it returns something truthy; fails with `msg` after `ms`. */
async function until(fn, msg, ms = 8000) {
  const end = Date.now() + ms;
  let last;
  let lastError = null;
  for (;;) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      if (e instanceof SmokeError) throw e;
      lastError = e; /* not there yet */
    }
    if (Date.now() > end) {
      const text = typeof msg === 'function' ? await msg(last) : msg;
      throw new SmokeError(lastError ? `${text} (${`${lastError.message}`.split('\n')[0]})` : text);
    }
    await sleep(150);
  }
}

/** Text the user sees, with whitespace squeezed. */
const visibleText = (page) => page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));

async function waitForText(page, text, ms = 8000) {
  await until(async () => (await visibleText(page)).includes(text), `"${text}" never showed`, ms);
}

/** XPath literal for any string (concat() when it holds both quote kinds). */
function xstr(s) {
  if (!s.includes("'")) return `'${s}'`;
  if (!s.includes('"')) return `"${s}"`;
  return `concat('${s.split("'").join(`', "'", '`)}')`;
}

/**
 * A visible element by role and accessible name, the way a person finds it: buttons by their text or aria-label,
 * links, tabs, menu items. `exact: false` matches a name that contains `name`.
 */
async function byRole(page, role, name, { exact = true, within = null, ms = 8000 } = {}) {
  return until(
    () =>
      page.evaluateHandle(
        (role, name, exact, within) => {
          const roots = within ? [within] : [document];
          const tags = {
            // A button with a role of its own (a tab, a switch, an option) is found by that role.
            button: 'button:not([role]),[role="button"],input[type="button"],input[type="submit"]',
            link: 'a[href],[role="link"]',
            tab: '[role="tab"]',
            menuitem: '[role="menuitem"],[role="menuitemcheckbox"],[role="option"]',
            switch: '[role="switch"]',
            checkbox: 'input[type="checkbox"],[role="checkbox"]',
            separator: '[role="separator"]',
            textbox: 'input:not([type]),input[type="text"],input[type="search"],textarea,[contenteditable="true"]',
            combobox: 'select,[role="combobox"]',
          };
          const field = (el) => /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !/button|submit/.test(el.type);
          const labelledBy = (el) =>
            (el.getAttribute('aria-labelledby') || '')
              .split(/\s+/)
              .map((id) => (id && document.getElementById(id)?.textContent) || '')
              .join(' ')
              .trim();
          const nameOf = (el) =>
            (
              el.getAttribute('aria-label') ||
              labelledBy(el) ||
              (el.id && document.querySelector(`label[for="${el.id}"]`)?.textContent) ||
              (field(el) ? el.getAttribute('placeholder') : el.textContent || el.value) ||
              el.getAttribute('title') ||
              ''
            )
              .replace(/\s+/g, ' ')
              .trim();
          const shown = (el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
          };
          for (const root of roots) {
            for (const el of root.querySelectorAll(tags[role] || `[role="${role}"]`)) {
              if (!shown(el)) continue;
              const n = nameOf(el);
              if (exact ? n === name : n.includes(name)) return el;
            }
          }
          return null;
        },
        role,
        name,
        exact,
        within,
      ).then(async (h) => {
        const el = h.asElement();
        if (!el) {
          await h.dispose();
          return null;
        }
        return el;
      }),
    `no ${role} "${name}"`,
    ms,
  );
}

/** The form field under a visible label: a `<label>` (or label-styled text) whose text is `label`, and the first
 * input, select or textarea in the same field block. */
async function byLabel(page, label, { within = null, ms = 8000 } = {}) {
  return until(
    () =>
      page
        .evaluateHandle(
          (label, within) => {
            const root = within || document;
            const shown = (el) => el.getBoundingClientRect().width > 0;
            for (const el of root.querySelectorAll('[aria-label]')) {
              if (el.getAttribute('aria-label') === label && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && shown(el)) return el;
            }
            // A label's own words: its text without the options of a field inside it.
            const own = (lab) =>
              [...lab.childNodes]
                .filter((n) => !(n.nodeType === 1 && n.matches('select,input,textarea')))
                .map((n) => n.textContent)
                .join(' ')
                .replace(/\s+/g, ' ')
                .trim();
            for (const lab of root.querySelectorAll('label, .g-flbl')) {
              if (own(lab) !== label || !shown(lab)) continue;
              if (lab.htmlFor) {
                const f = document.getElementById(lab.htmlFor);
                if (f) return f;
              }
              const inside = lab.querySelector('input,select,textarea');
              if (inside) return inside;
              for (let p = lab.parentElement; p && p !== root; p = p.parentElement) {
                const f = [...p.querySelectorAll('input,select,textarea')].find(shown);
                if (f) return f;
              }
            }
            return null;
          },
          label,
          within,
        )
        .then(async (h) => h.asElement() || (await h.dispose(), null)),
    `no field labelled "${label}"`,
    ms,
  );
}

/** The smallest visible element whose text is `text` (for rows a phone makes tappable without a button). */
async function byText(page, text, ms = 8000) {
  return until(
    () =>
      page
        .evaluateHandle((text) => {
          let best = null;
          for (const el of document.querySelectorAll('body *')) {
            const r = el.getBoundingClientRect();
            if (r.width < 1 || r.height < 1 || (el.innerText || '').trim() !== text) continue;
            if (!best || best.contains(el)) best = el;
          }
          return best;
        }, text)
        .then(async (h) => h.asElement() || (await h.dispose(), null)),
    `nothing shows "${text}"`,
    ms,
  );
}

async function click(page, role, name, opts) {
  // React may swap the element between finding and clicking it: find it again then.
  for (let attempt = 1; ; attempt++) {
    try {
      const el = await byRole(page, role, name, opts);
      await el.scrollIntoView();
      await el.click();
      return el;
    } catch (e) {
      if (attempt >= 3 || !/detached|not clickable/i.test(e?.message ?? '')) throw e;
      await sleep(200);
    }
  }
}

/** Replaces a text field's value the way typing does (select all, type). */
async function typeInto(el, text) {
  await el.click({ clickCount: 3 });
  await el.evaluate((e) => {
    if ('select' in e) e.select();
  });
  await el.press('Backspace');
  await el.type(text, { delay: 2 });
}

/** Sets a `<select>` by the option's visible text. */
async function choose(selectEl, optionText) {
  const value = await selectEl.evaluate((s, t) => [...s.options].find((o) => o.text.trim() === t)?.value, optionText);
  expect(value !== undefined, `no option "${optionText}"`);
  await selectEl.select(value);
}

/** The task rows of the open project's list (each a button carrying the active-task hint). */
async function taskRow(page, title, ms = 8000) {
  return until(
    () =>
      page
        .evaluateHandle((title) => {
          for (const b of document.querySelectorAll('button[title="Double-click to set as the active task"]')) {
            if (b.innerText.split('\n').some((l) => l.trim() === title)) return b;
          }
          return null;
        }, title)
        .then(async (h) => h.asElement() || (await h.dispose(), null)),
    `task "${title}" is not in the list`,
    ms,
  );
}

async function rowText(page, title) {
  const row = await taskRow(page, title);
  return row.evaluate((b) => b.innerText.replace(/\s+/g, ' '));
}

/** A box helper: is `inner` fully inside `outer`? */
const inside = (inner, outer) =>
  inner.x >= outer.x - 0.5 &&
  inner.y >= outer.y - 0.5 &&
  inner.x + inner.width <= outer.x + outer.width + 0.5 &&
  inner.y + inner.height <= outer.y + outer.height + 0.5;

const overlap = (a, b) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/** A 1x1 PNG, and a small text file, both made here. */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

// ---------------------------------------------------------------- app navigation (shared by paths)

/** Opens the app at Home, fresh. */
async function openHome(ctx) {
  await ctx.page.goto(ctx.base + '/', { waitUntil: 'load' });
  await byRole(ctx.page, 'button', 'Home', { ms: 20000 });
  await waitForText(ctx.page, 'PROJECTS', 15000);
}

/** Opens a seeded project's task list from the sidebar. */
async function openProjectTasks(ctx, name) {
  const { page } = ctx;
  await openHome(ctx);
  await click(page, 'button', 'Projects');
  await click(page, 'button', name, { exact: false });
  await click(page, 'button', 'Tasks');
  await byRole(page, 'button', 'New task');
}

/** Creates a task in the open list and opens it; returns its title. */
async function newTask(ctx, title) {
  const { page } = ctx;
  await click(page, 'button', 'New task');
  const input = await byRole(page, 'textbox', 'Task title…');
  await input.type(title);
  await input.press('Enter');
  const row = await taskRow(page, title);
  await row.click();
  await until(
    async () => (await (await byLabel(page, 'Title')).evaluate((e) => e.value)) === title,
    `the new task "${title}" did not open`,
  );
  return title;
}

/** The open task's description as markdown: switches the field to editing first. */
async function descriptionField(page) {
  const find = () => byRole(page, 'textbox', 'Description', { ms: 1500 });
  try {
    return await find();
  } catch {
    await click(page, 'button', 'Edit');
    return find();
  }
}

/** Puts the caret in a text field at `pos` (the field keeps focus). */
async function caretAt(el, pos) {
  await el.evaluate((e, pos) => {
    e.focus();
    e.setSelectionRange(pos, pos);
  }, pos);
}

/** Sets a field the way React hears it (a date input can't be typed into the same way in every locale). */
async function setNativeValue(el, value) {
  await el.evaluate((e, value) => {
    const proto = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, value);
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

// ---------------------------------------------------------------- Finance

/** A fictional statement: lines `from` to `from + count - 1`, oldest first, four a day, line `last` dated yesterday
 * (so 350 lines fit in the last 90 days, which an import doesn't file as history). The tag and the line number make
 * every line unique, so a host that's reused (--url) sees no duplicates from an earlier run. Headers no built-in
 * format knows, so the import goes through the column-mapping wizard. Payees are made up. */
function statement(from, count, tag, last) {
  const payees = ['Corner Bakery', 'Lantern Books', 'Tram Pass', 'Hilltop Grocer', 'Night Owl Cinema', 'Studio Rent', 'Pixel Phone Co', 'Riverside Gym'];
  const rows = [['Booked on', 'Text', 'Counterparty', 'Amount', 'Ccy']];
  const now = new Date();
  const yesterday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 86400000;
  for (let i = from; i < from + count; i++) {
    const d = new Date(yesterday - Math.floor((last - i) / 4) * 86400000);
    const payee = payees[(i * 7) % payees.length];
    const income = i % 25 === 0;
    const cents = income ? 250000 + (i % 7) * 1000 : -(150 + ((i * 7919) % 9000));
    rows.push([
      d.toISOString().slice(0, 10),
      income ? `Salary ref ${tag}-${i}` : `Card payment ref ${tag}-${i}`,
      income ? 'Fictional Employer Ltd' : payee,
      (cents / 100).toFixed(2),
      'EUR',
    ]);
  }
  return rows.map((r) => r.map((c) => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n') + '\n';
}

/** Switches Finance on in Settings › Plug-ins (if it's off) and opens it from the sidebar. */
async function openFinance(ctx) {
  const { page } = ctx;
  await openHome(ctx);
  const inSidebar = await byRole(page, 'button', 'Finance', { ms: 1500 }).catch(() => null);
  if (!inSidebar) {
    await page.keyboard.down('Control');
    await page.keyboard.press(',');
    await page.keyboard.up('Control');
    await click(page, 'button', 'Plug-ins');
    // The section reloads the switches from the host as it opens; a click before that lands is undone by it (a
    // race the app has: the switch flips back). Wait for the reload, as a person's slower hand does.
    await page.waitForNetworkIdle({ idleTime: 400, timeout: 5000 }).catch(() => {});
    const on = async () => (await byRole(page, 'switch', 'Finance', { exact: false })).evaluate((e) => e.getAttribute('aria-checked') === 'true');
    if (!(await on())) await click(page, 'switch', 'Finance', { exact: false });
    await until(on, 'the Finance switch did not turn on');
    await page.keyboard.press('Escape');
  }
  await click(page, 'button', 'Finance');
  await byRole(page, 'tab', 'Import', { exact: false, ms: 15000 });
}

/** The inbox count on the Transactions tab (0 when it shows none). */
async function inboxBadge(page) {
  const tab = await byRole(page, 'tab', 'Transactions', { exact: false });
  return Number((await tab.evaluate((e) => e.innerText)).replace(/\D/g, '') || 0);
}

/** Imports a file through the Import tab; maps its columns with the wizard if the bank isn't known yet. Returns the
 * result's numbers by label ("new", "already there", …) and the seconds the import took. */
async function importStatement(ctx, file, bankName, timeout = 60000, { keepOld = false } = {}) {
  const { page } = ctx;
  await click(page, 'tab', 'Import', { exact: false });
  const again = await byRole(page, 'button', 'Import another', { ms: 800 }).catch(() => null);
  if (again) await again.click();
  await byRole(page, 'button', 'Choose a file');
  const input = await page.$('input[type="file"][accept*=".csv"]');
  expect(input, 'the Import tab has no file input');
  await input.uploadFile(file);
  await byRole(page, 'button', 'Cancel', { ms: 15000 });
  const bank = await byLabel(page, 'Bank');
  const known = await bank.evaluate((s, name) => [...s.options].some((o) => o.text.trim() === name), bankName);
  if (known) {
    if ((await bank.evaluate((s) => s.selectedOptions[0]?.text.trim())) !== bankName) {
      await choose(bank, bankName);
      await byRole(page, 'button', 'Cancel', { ms: 15000 });
    }
  } else {
    // An unknown file opens the wizard by itself; otherwise ask for it.
    if (!(await byRole(page, 'button', 'Hide columns', { ms: 500 }).catch(() => null))) await click(page, 'button', 'Map columns…');
    const wizard = (
      await page.evaluateHandle(() => [...document.querySelectorAll('.g-stitle')].find((e) => e.textContent.trim() === 'Columns')?.closest('.g-card'))
    ).asElement();
    expect(wizard, 'Map columns opened no wizard');
    for (const [label, column] of [
      ['Date *', 'Booked on'],
      ['Description *', 'Text'],
      ['Amount (signed)', 'Amount'],
      ['Currency', 'Ccy'],
      ['Payee', 'Counterparty'],
    ]) {
      await choose(await byLabel(page, label, { within: wizard }), column);
    }
    await choose(await byLabel(page, 'Date format', { within: wizard }), 'YYYY-MM-DD');
    await choose(await byLabel(page, 'Decimal mark', { within: wizard }), 'Point (12.50)');
    await typeInto(await byLabel(page, "Name this bank's format", { within: wizard }), bankName);
    await click(page, 'button', 'Save and preview');
    await until(
      async () => (await (await byLabel(page, 'Bank', { ms: 1000 }).catch(() => null))?.evaluate((s) => s.selectedOptions[0]?.text.trim())) === bankName,
      'the saved format is not chosen for the file',
      15000,
    );
  }
  // keepOld: old lines stay in To sort instead of filing themselves as history. The box loads its saved state from
  // the host as the preview opens: wait for that, or the late answer flips it back after the click.
  await page.waitForNetworkIdle({ idleTime: 400, timeout: 5000 }).catch(() => {});
  const oldBox = (
    await page.evaluateHandle(() =>
      [...document.querySelectorAll('label')].find((l) => l.textContent.includes('Sort lines older than'))?.querySelector('input[type="checkbox"]'),
    )
  ).asElement();
  if (oldBox && (await oldBox.evaluate((b) => b.checked)) === keepOld) await oldBox.click();
  if (oldBox) await until(async () => (await oldBox.evaluate((b) => b.checked)) !== keepOld, 'the "Sort lines older than" box did not take its setting');
  const started = Date.now();
  await click(page, 'button', 'Import');
  await byRole(page, 'button', 'Import another', { ms: timeout }).catch(async () => {
    throw new SmokeError(`the import did not finish in ${timeout / 1000} s: ${(await visibleText(page)).slice(-300)}`);
  });
  const secs = (Date.now() - started) / 1000;
  const numbers = await page.evaluate(() => {
    const title = [...document.querySelectorAll('.g-stitle')].find((e) => /^(Imported|Nothing new)/.test(e.textContent.trim()));
    const card = title?.closest('.g-card');
    const out = { new: Number(title?.textContent.replace(/\D/g, '') || 0) };
    for (const cell of card?.querySelectorAll('.g-inset') ?? []) {
      const [n, label] = cell.innerText.split('\n');
      out[label.trim()] = Number(n.replace(/\D/g, ''));
    }
    return out;
  });
  return { numbers, secs };
}

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// ---------------------------------------------------------------- the paths

/** A fictional 12-page book with an outline: a cover, chapter 1 with a section and a one-page form, chapter 2, an
 * appendix. */
async function smokeBook() {
  const { PDFDocument, StandardFonts, PDFName, PDFHexString, PDFNumber, PDFNull } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 1; p <= 12; p++) doc.addPage([400, 560]).drawText(`Page ${p}`, { x: 40, y: 500, size: 18, font });
  const rows = [['Cover', 1, 0], ['1 Moorings', 2, 0], ['1.1 Lines', 3, 1], ['Form 7', 5, 1], ['2 Pilotage', 7, 0], ['Appendix A', 11, 0]];
  const { context: c } = doc;
  const root = c.nextRef();
  const refs = rows.map(() => c.nextRef());
  const kids = (parent) => rows.map((r, i) => i).filter((i) => (parent < 0 ? rows[i][2] === 0 : rows[i][2] === 1 && rows.slice(0, i).map((x) => x[2]).lastIndexOf(0) === parent));
  const link = (ids, parentRef) => ids.forEach((i, k) => {
    const [title, page] = rows[i];
    const d = c.obj({ Title: PDFHexString.fromText(title), Parent: parentRef, Dest: c.obj([doc.getPage(page - 1).ref, PDFName.of('XYZ'), PDFNull, PDFNull, PDFNull]) });
    if (k > 0) d.set(PDFName.of('Prev'), refs[ids[k - 1]]);
    if (k < ids.length - 1) d.set(PDFName.of('Next'), refs[ids[k + 1]]);
    const sub = kids(i);
    if (sub.length) {
      d.set(PDFName.of('First'), refs[sub[0]]);
      d.set(PDFName.of('Last'), refs[sub[sub.length - 1]]);
      d.set(PDFName.of('Count'), PDFNumber.of(sub.length));
      link(sub, refs[i]);
    }
    c.assign(refs[i], d);
  });
  const top = kids(-1);
  link(top, root);
  c.assign(root, c.obj({ Type: PDFName.of('Outlines'), First: refs[top[0]], Last: refs[top[top.length - 1]], Count: PDFNumber.of(rows.length) }));
  doc.catalog.set(PDFName.of('Outlines'), root);
  return doc.save();
}

/** PDF Studio: a book uploaded to a project is found with the search box, opens with its sections, kinds and page
 * ranges, and the section list marks the section being read as the document scrolls. */
async function pdfStudio(ctx) {
  const { page } = ctx;
  const name = `Smoke book ${ctx.stamp}.pdf`;
  const file = path.join(ctx.tmp, name);
  writeFileSync(file, await smokeBook());
  await openHome(ctx);
  await click(page, 'button', 'Projects');
  await click(page, 'button', 'Autumn Reading', { exact: false });
  // The PDF Studio tab, switched on from the project's ＋ if it isn't yet.
  if (!(await byRole(page, 'button', 'PDF Studio', { ms: 1500 }).catch(() => null))) {
    await page.click('[title="Add or remove tabs for this project"]');
    const box = await until(
      () => page.evaluateHandle(() => [...document.querySelectorAll('label')].find((l) => l.innerText.includes('PDF Studio'))?.querySelector('input') ?? null).then((h) => h.asElement()),
      'the tab menu has no PDF Studio',
    );
    await box.click();
    await byRole(page, 'button', 'PDF Studio');
    await page.keyboard.press('Escape');
  }
  await click(page, 'button', 'Files');
  const input = await until(() => page.$('input[type="file"]:not([webkitdirectory])'), 'the Files tab has no upload input');
  await input.uploadFile(file);
  await waitForText(page, name, 15000);
  await click(page, 'button', 'PDF Studio');
  // Search: every word, any order, any case.
  const search = await byRole(page, 'textbox', 'Search PDFs by name');
  await search.type(`BOOK ${ctx.stamp} smoke`);
  await until(
    () => page.evaluate((name) => {
      const rows = [...document.querySelectorAll('button')].filter((b) => b.innerText.includes('.pdf'));
      return rows.length === 1 && rows[0].innerText.includes(name);
    }, name),
    'the search did not narrow the list to the uploaded book',
  );
  await waitForText(page, '1 of ');
  await search.press('Escape');
  await until(async () => (await search.evaluate((e) => e.value)) === '', 'Esc did not clear the search');
  await click(page, 'button', name, { exact: false });
  // Its sections, with their kinds and ranges.
  await byRole(page, 'switch', 'Follow');
  const list = async () => page.evaluate(() => [...document.querySelectorAll('[style*="padding-left"]')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean));
  await until(async () => (await list()).length >= 6, async () => `the contents list shows ${JSON.stringify(await list())}`, 15000);
  const rows = await list();
  for (const want of ['Cover Front 1', '1 Moorings Ch. 1 2–6', '2 Pilotage Ch. 2 7–10', 'Appendix A Annex A 11–12']) {
    expect(rows.some((r) => r.endsWith(want)), `no "${want}" in the contents list: ${JSON.stringify(rows)}`);
  }
  // Scrolling the document marks the section being read.
  // (The viewer ignores scroll events for a moment after it opens, while it settles on page 1.)
  await sleep(600);
  const current = () => page.evaluate(() => document.querySelector('[aria-current="location"]')?.innerText.replace(/\s+/g, ' ').trim() ?? '');
  await page.evaluate(() => document.querySelector('[data-page="8"]').scrollIntoView());
  await until(async () => (await current()).includes('2 Pilotage'), async () => `at page 8 the current section is "${await current()}"`);
  await page.evaluate(() => document.querySelector('[data-page="3"]').scrollIntoView());
  await until(async () => (await current()).includes('1.1 Lines'), async () => `at page 3 the current section is "${await current()}"`);
}

/** A short silent WAV (8 kHz mono, 16-bit), made on the spot. */
function smokeWav(seconds = 0.6) {
  const rate = 8000, n = Math.round(rate * seconds), data = n * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(data, 40);
  return b;
}

/** Opening files inside Ganban: a Markdown file renders and an edit saves and survives a reload; an HTML page shows
 * sealed (its script doesn't run until the switch); a PDF shows a page; a song can play (its length is known). */
async function viewerPath(ctx) {
  const { page } = ctx;
  // The HTML page's script would change its title, and say so in the page: blocked until "Run scripts".
  ctx.allowConsole = [/Blocked script execution in 'about:srcdoc'|Content Security Policy/];
  const md = `smoke-notes-${ctx.stamp}.md`, html = `smoke-page-${ctx.stamp}.html`, pdf = `smoke-view-${ctx.stamp}.pdf`, wav = `smoke-beep-${ctx.stamp}.wav`;
  writeFileSync(path.join(ctx.tmp, md), '# Smoke notes\n\nA *fictional* list:\n\n- one\n- two\n');
  writeFileSync(path.join(ctx.tmp, html), '<!doctype html><html><head><title>Before</title></head><body><h1 id="h">Sealed page</h1><script>document.title = "ran"; document.getElementById("h").textContent = "Script ran";</script></body></html>');
  writeFileSync(path.join(ctx.tmp, pdf), await smokeBook());
  writeFileSync(path.join(ctx.tmp, wav), smokeWav());
  const openFiles = async () => {
    await openHome(ctx);
    await click(page, 'button', 'Projects');
    await click(page, 'button', 'Autumn Reading', { exact: false });
    await click(page, 'button', 'Files');
  };
  await openFiles();
  const input = await until(() => page.$('input[type="file"]:not([webkitdirectory])'), 'the Files tab has no upload input');
  await input.uploadFile(...[md, html, pdf, wav].map((n) => path.join(ctx.tmp, n)));
  for (const n of [md, html, pdf, wav]) await waitForText(page, n, 15000);
  const viewer = (kind, ms = 10000) => until(() => page.$(`[data-testid="file-viewer"][data-kind="${kind}"]`), `the ${kind} file opened no viewer`, ms);
  /** Double-click a file in the list: it opens in the side pane. */
  const open = async (name, kind) => {
    const row = await until(
      () => page.evaluateHandle((n) => [...document.querySelectorAll('[data-key]')].find((r) => r.innerText.includes(n)) ?? null, name).then((h) => h.asElement()),
      `the list has no row for ${name}`,
    );
    await row.click({ count: 2 });
    return viewer(kind);
  };

  // Markdown renders; an edit saves.
  await open(md, 'markdown');
  await until(() => page.evaluate(() => document.querySelector('[data-testid="viewer-markdown"] h1')?.textContent === 'Smoke notes'), 'the Markdown did not render its heading');
  // Zoom: the bar's + and Cmd/Ctrl+= enlarge the type, not the app.
  const zoomLabel = () => page.evaluate(() => document.querySelector('[data-testid="viewer-zoom-reset"]')?.textContent ?? '');
  const headSize = () => page.evaluate(() => document.querySelector('[data-testid="viewer-markdown"] h1').getBoundingClientRect().height);
  const appFont = () => page.evaluate(() => document.querySelector('[data-testid="viewer-zoom-reset"]').getBoundingClientRect().height);
  expect((await zoomLabel()) === '100 %', `the Markdown opened at ${await zoomLabel()}`);
  const [h100, bar100] = [await headSize(), await appFont()];
  await (await page.$('[data-testid="viewer-zoom-in"]')).click();
  await (await page.$('[data-testid="file-viewer"]')).focus();
  await page.keyboard.down('Control');
  await page.keyboard.press('Equal');
  await page.keyboard.up('Control');
  await until(async () => (await zoomLabel()) === '125 %', async () => `+ then Ctrl+= made ${await zoomLabel()}, not 125 %`);
  const h125 = await headSize();
  expect(Math.abs(h125 / h100 - 1.25) < 0.05, `at 125 % the heading is ${h125} px high, from ${h100}`);
  expect(Math.abs((await appFont()) - bar100) < 0.5, 'the zoom changed the app around the viewer');
  await (await until(() => page.$('[data-testid="viewer-edit"]'), 'the Markdown has no Edit')).click();
  const field = await until(() => page.$('[data-testid="viewer-field"]'), 'Edit opened no field');
  await field.click();
  await page.evaluate(() => {
    const t = document.querySelector('[data-testid="viewer-field"]');
    t.setSelectionRange(t.value.length, t.value.length);
  });
  await page.keyboard.type('- three, added in the viewer\n');
  await waitForText(page, 'Unsaved changes');
  await (await page.$('[data-testid="viewer-save"]')).click();
  await until(() => page.evaluate(() => [...document.querySelectorAll('[data-testid="viewer-markdown"] li')].some((l) => l.textContent.includes('three, added in the viewer'))), 'the saved edit does not show', 10000);

  // HTML: sealed, its script off until the switch.
  await open(html, 'html');
  const frameEl = await until(() => page.$('[data-testid="viewer-frame"]'), 'the HTML page has no frame');
  expect(!/allow-same-origin/.test(await frameEl.evaluate((f) => f.getAttribute('sandbox'))), 'the frame may reach the app\'s origin');
  const srcdocFrame = () => page.frames().find((f) => f.url() === 'about:srcdoc');
  const frameState = async () => {
    const f = srcdocFrame();
    return f ? f.evaluate(() => `${document.title}|${document.getElementById('h')?.textContent}`).catch(() => '') : '';
  };
  await until(async () => (await frameState()) === 'Before|Sealed page', async () => `the sealed page shows "${await frameState()}"`);
  await sleep(300);
  expect((await frameState()) === 'Before|Sealed page', 'the page\'s script ran with scripts off');
  const appTitle = await page.title();
  await (await page.$('[data-testid="viewer-run-scripts"]')).click();
  await until(async () => (await frameState()) === 'ran|Script ran', async () => `with scripts on the page shows "${await frameState()}"`);
  expect((await page.title()) === appTitle, 'the page\'s script changed the app\'s title');
  // Zoom scales the frame and leaves its page as it was (the script's change stays), its seal unchanged.
  const frameScale = () =>
    page.evaluate(() => {
      const f = document.querySelector('[data-testid="viewer-frame"]');
      return f.getBoundingClientRect().width / f.offsetWidth;
    });
  await (await page.$('[data-testid="viewer-zoom-in"]')).click();
  await (await page.$('[data-testid="viewer-zoom-in"]')).click();
  await until(async () => Math.abs((await frameScale()) - 1.25) < 0.01, async () => `the frame scales by ${await frameScale()} at 125 %`);
  const frameFill = await page.evaluate(() => {
    const f = document.querySelector('[data-testid="viewer-frame"]').getBoundingClientRect();
    const box = document.querySelector('[data-testid="viewer-frame"]').parentElement.getBoundingClientRect();
    return Math.abs(f.width - box.width) < 2 && Math.abs(f.height - box.height) < 2;
  });
  expect(frameFill, 'the zoomed frame no longer fills the pane');
  expect((await frameState()) === 'ran|Script ran', `the zoom reloaded the page: it shows "${await frameState()}"`);
  const sealNow = await page.evaluate(() => document.querySelector('[data-testid="viewer-frame"]').getAttribute('sandbox'));
  expect(sealNow === 'allow-scripts', `the zoom changed the frame's sandbox to "${sealNow}"`);

  // PDF: a page is drawn.
  await open(pdf, 'pdf');
  await until(() => page.evaluate(() => [...document.querySelectorAll('[data-testid="viewer-pdf"] canvas')].some((c) => c.width > 0)), 'the PDF drew no page', 20000);

  // Audio: the player knows the song's length.
  await open(wav, 'audio');
  await until(
    () => page.evaluate(() => { const a = document.querySelector('[data-testid="viewer-media"]'); return !!a && Number.isFinite(a.duration) && a.duration > 0; }),
    'the audio player never learned its length',
    15000,
  );

  // The edit and each kind's zoom survived a reload.
  await openFiles();
  await open(md, 'markdown');
  await until(() => page.evaluate(() => document.querySelector('[data-testid="viewer-markdown"]')?.textContent.includes('three, added in the viewer')), 'the edit did not survive a reload', 10000);
  expect((await zoomLabel()) === '125 %', `after a reload the Markdown is at ${await zoomLabel()}`);
  expect(Math.abs((await headSize()) / h100 - 1.25) < 0.05, 'after a reload the Markdown\'s type is back to its size');
  await (await page.$('[data-testid="viewer-zoom-reset"]')).click();
  await until(async () => Math.abs((await headSize()) - h100) < 1, 'the percentage did not reset to 100 %');
  await open(html, 'html');
  await until(async () => Math.abs((await frameScale()) - 1.25) < 0.01, async () => `after a reload the page's frame scales by ${await frameScale()}`);

  // About 800 wide, the details stack above the list: a double-click still opens the file.
  await page.setViewport({ width: 800, height: 900 });
  try {
    await openFiles();
    await until(() => page.evaluate(() => !document.querySelector('[data-pane="file-details"]')), 'at 800 wide the details are still a side pane: this check proves nothing');
    await open(wav, 'audio');
  } finally {
    await page.setViewport({ width: 1440, height: 900 });
  }
}

/** A repeating task: a Done task given a rule whose day is today comes back as To Do at once, and marked Done
 * again it waits with its day ("↻ back 2 Dec"). The host's day and this browser's are the same machine's. */
async function repeatPath(ctx) {
  const { page } = ctx;
  await openProjectTasks(ctx, 'Harbour Gallery');
  const title = await newTask(ctx, `Shopping ${ctx.stamp}`);
  await choose(await byLabel(page, 'Status'), 'Done');
  await choose(await byLabel(page, 'Repeat'), 'week');
  const today = new Date();
  await setNativeValue(await byLabel(page, 'Next'), ymd(today));
  await click(page, 'button', 'Save changes');
  await until(
    async () => {
      const t = await rowText(page, title);
      return t.includes('To Do') && t.includes('↻') && !t.includes('back');
    },
    async () => `a Done task whose day is today did not come back as To Do: "${await rowText(page, title)}"`,
    10000,
  );
  // Done again: it waits for next week's day, and says so.
  await until(async () => (await (await byLabel(page, 'Status')).evaluate((e) => e.value)) === 'To Do', 'the editor did not show it back');
  await choose(await byLabel(page, 'Status'), 'Done');
  await click(page, 'button', 'Save changes');
  const next = new Date(today);
  next.setDate(next.getDate() + 7);
  const day = `${next.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][next.getMonth()]}`;
  await until(
    async () => (await rowText(page, title)).includes(`back ${day}`),
    async () => `the Done repeating task does not wait with its day (back ${day}): "${await rowText(page, title)}"`,
    10000,
  );
  expect((await visibleText(page)).includes('Done for now: it comes back as To Do on'), 'the editor does not say when it comes back');
}

/** The search (⌘K): a word deep in a long description, a word in a comment and a gappy name query each land in
 * their group; ↓ and Enter open a comment hit with that comment in view. The data goes in through the host. */
/**
 * Vim keys in a comment box: with the switch on, typing works as always, Esc gives Normal, dd, u and ciw edit as vim
 * would, Enter moves rather than posts, and Esc again leaves the field. With the switch off the same keys are typed.
 */
async function vimPath(ctx) {
  const { page } = ctx;
  const setVim = (vim) => page.evaluate((vim) => localStorage.setItem('ganban.keyboard', JSON.stringify({ v: 1, on: false, keys: {}, vim })), vim);
  const mark = () => page.evaluate(() => document.querySelector('[data-vim-mark]')?.getAttribute('data-vim-mark') ?? null);
  const openComment = async (title) => {
    await openProjectTasks(ctx, 'Autumn Reading');
    await newTask(ctx, title);
    await click(page, 'button', 'Add the first comment').catch(() => click(page, 'button', '+ New'));
    const box = await byRole(page, 'textbox', 'Write a comment', { exact: false });
    await box.focus();
    return box;
  };
  const value = (box) => box.evaluate((e) => e.value);

  await openHome(ctx);
  await setVim(true);
  let box = await openComment(`Vim ${ctx.stamp}`);
  await until(async () => (await mark()) === 'INSERT', 'no INSERT mark in the comment box');
  await page.keyboard.type('one two three\nsecond line');
  await page.keyboard.press('Escape');
  await until(async () => (await mark()) === 'NORMAL', 'Esc did not give Normal mode');
  await page.keyboard.type('dd');
  expect((await value(box)) === 'one two three', `dd left "${await value(box)}"`);
  await page.keyboard.type('u');
  expect((await value(box)) === 'one two three\nsecond line', `u left "${await value(box)}"`);
  await page.keyboard.type('k');
  await page.keyboard.press('Enter');
  expect((await value(box)) === 'one two three\nsecond line', 'Enter in Normal mode changed the text');
  expect(await box.evaluate((e) => document.activeElement === e), 'Enter in Normal mode posted or left');
  await page.keyboard.type('kwciwTWO');
  await page.keyboard.press('Escape');
  expect((await value(box)) === 'one TWO three\nsecond line', `ciw left "${await value(box)}"`);
  expect(await box.evaluate((e) => document.activeElement === e), 'the first Esc after ciw left the field');
  await page.keyboard.press('Escape');
  expect(await box.evaluate((e) => document.activeElement !== e && !e.readOnly), 'Esc in Normal mode did not leave the field');
  expect((await mark()) === null, 'the mark stayed after leaving the field');

  // The view follows the cursor: in a description of 80 lines, after G, gg and 40j the cursor's line shows in the field
  // and in the pane around it.
  await openProjectTasks(ctx, 'Autumn Reading');
  await newTask(ctx, `Vim long ${ctx.stamp}`);
  const desc = await descriptionField(page);
  await setNativeValue(desc, Array.from({ length: 80 }, (_, i) => `line ${i + 1} of a long description`).join('\n'));
  await caretAt(desc, 0);
  await until(async () => (await mark()) === 'INSERT', 'no INSERT mark in the description');
  await page.keyboard.press('Escape');
  const cursorShows = (line) =>
    desc.evaluate((e, line) => {
      const at = e.value.slice(0, e.selectionStart).split('\n').length;
      const c = document.querySelector('[data-vim-cursor]')?.getBoundingClientRect();
      if (!c) return `on line ${at}, no cursor drawn (out of view)`;
      // What of the field shows: its box clipped by every area around it that clips, and the window.
      let top = Math.max(0, e.getBoundingClientRect().top), bottom = Math.min(innerHeight, e.getBoundingClientRect().bottom);
      for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) {
        if (getComputedStyle(n).overflowY === 'visible') continue;
        const r = n.getBoundingClientRect();
        top = Math.max(top, r.top + n.clientTop);
        bottom = Math.min(bottom, r.top + n.clientTop + n.clientHeight);
      }
      if (at !== line) return `on line ${at}, not ${line}`;
      return c.top >= top - 1 && c.bottom <= bottom + 1 ? true : `line ${line} at ${Math.round(c.top)}–${Math.round(c.bottom)}, the field shows ${Math.round(top)}–${Math.round(bottom)}`;
    }, line);
  const shows = async (keys, line) => {
    await page.keyboard.type(keys);
    let why = true;
    await until(async () => (why = await cursorShows(line)) === true, () => `after ${keys} the cursor's line is out of view: ${why}`, 3000);
  };
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyG');
  await page.keyboard.up('Shift');
  let why = true;
  await until(async () => (why = await cursorShows(80)) === true, () => `after G the cursor's line is out of view: ${why}`, 3000);
  await shows('gg', 1);
  await shows('40j', 41);
  await page.keyboard.press('Escape');

  await setVim(false);
  box = await openComment(`Vim off ${ctx.stamp}`);
  await page.keyboard.type('abc');
  await page.keyboard.press('Escape');
  await page.keyboard.type('dd');
  expect((await value(box)) === 'abcdd', `with the switch off the keys were not typed: "${await value(box)}"`);
  expect((await mark()) === null, 'a mark shows with the switch off');
}

/**
 * Long dialogs scroll (Gilt's Modal): at a short window (700 high) "What's new" and the `?` shortcuts list scroll with
 * the wheel, Page Down, and the single keys j, G and gg; nothing behind them moves.
 */
async function dialogsPath(ctx) {
  const { page } = ctx;
  await page.setViewport({ width: 1440, height: 700 });
  await page.goto(ctx.base + '/', { waitUntil: 'load' });
  await page.evaluate(() => localStorage.setItem('ganban.keyboard', JSON.stringify({ v: 1, on: true, keys: {}, vim: false })));
  await page.goto(ctx.base + '/?preview=whats-new', { waitUntil: 'load' });
  await byRole(page, 'button', 'Home', { ms: 20000 });
  /** The open dialog's scrolling area: [offset, how far it can go]. */
  const area = () =>
    page.evaluate(() => {
      const d = [...document.querySelectorAll('[aria-modal="true"]')].pop();
      const s = d && [...d.querySelectorAll('*')].find((n) => /auto|scroll/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1);
      return s ? [Math.round(s.scrollTop), s.scrollHeight - s.clientHeight] : null;
    });
  const check = async (what) => {
    await until(async () => (await area()) != null, `the ${what} dialog has nothing that scrolls (its list is cut off)`);
    const box = await (await page.waitForSelector('[aria-modal="true"]')).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel({ deltaY: 400 });
    await until(async () => (await area())[0] > 0, `the wheel does not scroll the ${what} dialog`, 3000);
    await page.keyboard.type('gg');
    await until(async () => (await area())[0] === 0, `gg does not go to the top of the ${what} dialog`, 3000);
    await page.keyboard.press('PageDown');
    await until(async () => (await area())[0] > 100, `Page Down does not scroll the ${what} dialog`, 3000);
    await page.keyboard.type('gg');
    await page.keyboard.type('j');
    await until(async () => (await area())[0] > 0, `j does not scroll the ${what} dialog`, 3000);
    await page.keyboard.down('Shift');
    await page.keyboard.press('KeyG');
    await page.keyboard.up('Shift');
    await until(async () => {
      const [at, max] = await area();
      return at >= max - 1;
    }, `G does not go to the end of the ${what} dialog`, 3000);
  };
  await click(page, 'button', "What's new");
  await check("What's new");
  await click(page, 'button', 'Done');
  await until(async () => !(await page.$('[aria-modal="true"]')), "What's new did not close");
  await page.keyboard.type('?');
  await check('shortcuts');
}

/**
 * Leap (components/keyboard): with the switch on, the leader and a task row's label open the task; the leader's letter
 * typed in a field is typed, not acted on; Esc leaves the field and the text stays; J opens the next task and s d marks
 * it Done; with the switch off the leader does nothing.
 */
async function leapPath(ctx) {
  const { page } = ctx;
  const setOn = (on) => page.evaluate((on) => localStorage.setItem('ganban.keyboard', JSON.stringify({ v: 1, on, keys: {} })), on);
  await openHome(ctx);
  await setOn(true);
  await openProjectTasks(ctx, 'Studio Accounts');
  const title = `Leap task ${ctx.stamp}`;
  await click(page, 'button', 'New task');
  const input = await byRole(page, 'textbox', 'Task title…');
  await input.type(title);
  await input.press('Enter');
  await taskRow(page, title);
  await page.evaluate(() => document.activeElement?.blur());
  const labels = () =>
    page.evaluate(() => Array.from(document.querySelectorAll('[data-leap-layer] .g-leap')).map((e) => e.getAttribute('data-label')));
  // The leader labels the row (f f when a task is open beside the list: f alone labels only the pane); typing its
  // label opens the task.
  await page.keyboard.press('f');
  await sleep(100);
  if (await page.evaluate(() => !!window.__ganbanLeap && document.querySelector('[data-leap-layer]')?.textContent.includes('again for the whole window'))) {
    await page.keyboard.press('f');
  }
  const label = await until(
    () =>
      page.evaluate((title) => {
        const layer = document.querySelector('[data-leap-layer]');
        if (!layer) return null;
        const row = Array.from(document.querySelectorAll('[data-leap]')).find((r) => r.getAttribute('data-leap') === title);
        if (!row) return null;
        const r = row.getBoundingClientRect();
        // The label sits by the row's left edge, at its first line (or just above it).
        let best = null;
        for (const chip of layer.querySelectorAll('.g-leap')) {
          const c = chip.getBoundingClientRect();
          if (c.top >= r.top - 24 && c.top <= r.top + 40 && Math.abs(c.left - r.left) < 30) best = chip.getAttribute('data-label');
        }
        return best;
      }, title),
    'the leader showed no label on the new task',
  );
  expect((await labels()).length > 5, 'the leader labelled almost nothing');
  await page.keyboard.press(label[0]);
  await page.keyboard.press(label[1]);
  await until(async () => (await (await byLabel(page, 'Title')).evaluate((e) => e.value)) === title, `leap "${label}" did not open the task`);
  expect((await labels()).length === 0, 'the labels stayed after the pick');
  // With the task open beside the list, f labels only the pane; f f the whole window.
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('f');
  const inPane = () =>
    page.evaluate(() => {
      const pane = Array.from(document.querySelectorAll('[data-side-pane]')).find((p) => p.getBoundingClientRect().width > 0);
      const r = pane.getBoundingClientRect();
      const chips = Array.from(document.querySelectorAll('[data-leap-layer] .g-leap')).map((c) => c.getBoundingClientRect());
      return { all: chips.length, inside: chips.filter((c) => c.left >= r.left - 30 && c.right <= r.right + 30).length };
    });
  const here = await until(async () => ((await inPane()).all ? inPane() : null), 'f showed no labels with a task open');
  expect(here.all === here.inside, `with a task open, f labelled ${here.all - here.inside} things outside it`);
  await page.keyboard.press('f');
  const everywhere = await until(async () => ((await inPane()).all > here.all ? inPane() : null), 'f f did not widen the labels');
  expect(everywhere.inside < everywhere.all, 'f f labelled nothing outside the pane');
  await page.keyboard.press('Escape');
  expect((await labels()).length === 0, 'Esc did not put the labels away');
  // In a field the leader's letter is typed.
  const field = await byLabel(page, 'Title');
  await field.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' f');
  expect((await labels()).length === 0, 'the leader acted while typing in a field');
  expect((await field.evaluate((e) => e.value)) === `${title} f`, 'the leader letter was not typed into the field');
  // Esc leaves the field and does nothing else: the text stays, the task stays open.
  await page.keyboard.press('Escape');
  expect(await field.evaluate((e) => document.activeElement !== e), 'Esc did not leave the field');
  expect((await field.evaluate((e) => e.value)) === `${title} f`, 'Esc changed the text');
  expect(await field.evaluate((e) => e.isConnected), 'Esc closed the task');
  await page.keyboard.press('Backspace');
  // J opens the next task of the list (K the one before), as a click on its row would; s d marks it Done.
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.activeElement?.blur());
  const openItem = () =>
    page.evaluate(() => Array.from(document.querySelectorAll('[data-side-pane]')).find((p) => p.getBoundingClientRect().width > 0)?.getAttribute('data-open-item'));
  const rows = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-item^="task:"]'))
        .filter((e) => !e.closest('[data-side-pane]'))
        .map((e) => ({ item: e.getAttribute('data-item'), group: e.parentElement?.parentElement?.querySelector('button')?.innerText.trim().split('\n')[0] ?? '' })),
    );
  const before = await rows();
  const opened = await openItem();
  const at = before.findIndex((r) => r.item === opened);
  expect(at >= 0, 'the open task has no marked row in the list');
  const down = at + 1 < before.length && !/done/i.test(before[at + 1].group);
  const want = before[at + (down ? 1 : -1)];
  expect(!!want, 'the list has no other task to step to');
  // With Shift, as a keyboard sends it: a letter's case comes from Shift (Caps Lock alone gives j).
  await page.keyboard.down('Shift');
  await page.keyboard.press(down ? 'J' : 'K');
  await page.keyboard.up('Shift');
  await until(async () => (await openItem()) === want.item, async () => `${down ? 'J' : 'K'} opened ${await openItem()}, not ${want.item}`);
  await until(
    () => page.evaluate((id) => !!document.querySelector(`[data-side-pane] [data-task-editor="${id}"]`), want.item.split(':')[1]),
    'the editor did not switch to the next task',
  );
  await sleep(200);
  await page.keyboard.press('s');
  await page.keyboard.press('d');
  await until(async () => (await (await byLabel(page, 'Status')).evaluate((e) => e.value)) === 'Done', 's d did not set the Status to Done');
  // Saved: its row moves to the Done group (or out of view, when that group is closed).
  await until(
    async () => {
      const r = (await rows()).find((x) => x.item === want.item);
      return !r || r.group !== want.group;
    },
    `s d did not save: the row stayed in "${want.group}"`,
    10000,
  );
  // The description is a leap target: its label puts the cursor in it, ready to type.
  await page.evaluate(() => document.activeElement?.blur());
  const descOf = await openItem();
  await page.keyboard.press('f');
  const descLabel = await until(
    () =>
      page.evaluate(() => {
        const layer = document.querySelector('[data-leap-layer]');
        const box = Array.from(document.querySelectorAll('[data-side-pane] [data-leap="Description"], [data-side-pane] textarea[aria-label="Description"]')).find(
          (e) => e.getBoundingClientRect().width > 0,
        );
        if (!layer || !box) return null;
        const r = box.getBoundingClientRect();
        let best = null;
        for (const chip of layer.querySelectorAll('.g-leap')) {
          const c = chip.getBoundingClientRect();
          if (c.top >= r.top - 24 && c.top <= r.top + 40 && Math.abs(c.left - r.left) < 30) best = chip.getAttribute('data-label');
        }
        return best;
      }),
    'f showed no label on the description',
  );
  await page.keyboard.press(descLabel[0]);
  await page.keyboard.press(descLabel[1]);
  await until(
    () => page.evaluate(() => document.activeElement?.matches('textarea[aria-label="Description"]')),
    `leap "${descLabel}" did not put the cursor in the description`,
  );
  const typed = ` leapt${ctx.stamp.replace(/\D/g, '')}`;
  await page.keyboard.type(typed);
  // Ctrl+W then h goes to the list (the gold edge moves there), then l back to the task.
  const hereIs = () =>
    page.evaluate(() => {
      const h = document.querySelector('[data-kb-here]');
      return h ? (h.hasAttribute('data-side-pane') ? 'side' : h.hasAttribute('data-kb-main') ? 'main' : 'other') : null;
    });
  const ctrlW = async (key) => {
    await page.keyboard.down('Control');
    await page.keyboard.press('w');
    await page.keyboard.up('Control');
    await page.keyboard.press(key);
  };
  await ctrlW('h');
  await until(async () => (await hereIs()) === 'main', async () => `Ctrl+W h left the gold edge on ${await hereIs()}`);
  expect(await page.evaluate(() => !document.activeElement?.matches('textarea')), 'Ctrl+W h left the cursor in the description');
  expect(!(await page.evaluate(() => document.querySelector('textarea[aria-label="Description"]')?.value ?? '')).endsWith(`${typed}h`), 'the h of Ctrl+W h was typed');
  await ctrlW('l');
  await until(async () => (await hereIs()) === 'side', async () => `Ctrl+W l left the gold edge on ${await hereIs()}`);
  // e hides the pane and saves the description first; e again brings the task back.
  await page.keyboard.press('e');
  await until(
    () => page.evaluate(() => !Array.from(document.querySelectorAll('[data-side-pane]')).some((p) => p.getBoundingClientRect().width > 0)),
    'e did not hide the task pane',
  );
  const tid = Number(descOf.split(':')[1]);
  await until(
    () =>
      page.evaluate(
        async (tid, typed) => {
          const call = async (command, args) =>
            (await fetch('/invoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command, args }) })).json();
          const projects = await call('get_projects', {});
          for (const p of projects) {
            const t = (await call('get_tasks', { projectId: p.id })).find?.((x) => x.id === tid);
            if (t) return (t.description ?? '').endsWith(typed);
          }
          return false;
        },
        tid,
        typed,
      ),
    'hiding the pane with e did not save the description',
    10000,
  );
  await page.keyboard.press('e');
  await until(async () => (await openItem()) === descOf, 'e did not bring the task back');
  // Off: the leader does nothing.
  await setOn(false);
  await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'ganban.keyboard' })));
  await page.keyboard.press('f');
  await sleep(200);
  expect((await labels()).length === 0, 'with the switch off, the leader still showed labels');
}

async function searchPath(ctx) {
  const { page } = ctx;
  await openHome(ctx);
  const n = ctx.stamp.replace(/\D/g, '');
  const invoke = (command, args) =>
    page.evaluate(
      async (command, args) => {
        const r = await fetch('/invoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command, args }) });
        if (!r.ok) throw new Error(`${command}: ${r.status} ${await r.text()}`);
        return r.json();
      },
      command,
      args,
    );
  const projects = await invoke('get_projects', {});
  const pid = projects.find((p) => p.name === 'Harbour Gallery').id;
  const filler = 'We walked the rooms and agreed the order of the work before the opening. '.repeat(12);
  const deep = `${filler}\n\n![image](data:image/png;base64,${'QUJD'.repeat(400)})\n\nAt the very end: feed the quokka${n} by the door.`;
  const input = (title, description) => ({ input: { project_id: pid, title, description, status: 'To Do', priority: 'Low' } });
  const shop = await invoke('create_task', input(`Shopping list ${n}`, deep));
  await invoke('create_comment', { input: { task_id: shop.id, content: `${filler} The pangolin${n} crate arrived.` } });

  const search = async (q) => {
    await page.keyboard.down('Meta');
    await page.keyboard.press('k');
    await page.keyboard.up('Meta');
    const box = await byRole(page, 'combobox', 'Search').catch(() => byLabel(page, 'Search'));
    await box.evaluate((e) => e.select());
    await box.type(q, { delay: 5 });
    await until(
      () => page.evaluate((q) => !document.body.innerText.includes('Searching…') && !!document.querySelector('#search-results'), q),
      `no results for "${q}"`,
      15000,
    );
    return page.evaluate(() => {
      const groups = {};
      for (const s of document.querySelectorAll('#search-results section')) {
        groups[s.getAttribute('aria-label')] = [...s.querySelectorAll('[role="option"]')].map((o) => o.innerText.replace(/\s+/g, ' '));
      }
      return groups;
    });
  };

  let g = await search(`quokka${n}`);
  expect(g.Descriptions?.some((r) => r.includes(`Shopping list ${n}`) && r.includes(`quokka${n}`)), `a word deep in a description: ${JSON.stringify(g)}`);
  expect(!JSON.stringify(g).includes('QUJD'), 'the snippet shows a pasted image\'s data');
  g = await search(`shplst ${n}`);
  expect(g.Tasks?.some((r) => r.includes(`Shopping list ${n}`)), `a gappy name query: ${JSON.stringify(g)}`);
  g = await search(`pangolin${n}`);
  expect(g.Comments?.[0]?.includes(`pangolin${n}`), `a word in a comment: ${JSON.stringify(g)}`);
  expect(!g.Tasks && !g.Descriptions, `groups without a match show: ${Object.keys(g)}`);
  // Enter on the first row opens the task with that comment in view.
  await page.keyboard.press('Enter');
  await until(
    () => page.evaluate((w) => document.querySelector('.g-flash')?.innerText.includes(w), `pangolin${n}`),
    'the comment hit did not open its task with the comment in view',
    10000,
  );
  expect(await page.evaluate(() => !document.querySelector('#search-results')), 'the results stayed open after Enter');
  // The pane sits under the top bar, which stays whole: its top edge is at or below the bar's bottom edge, and
  // the magnifier still opens the search while the result is open.
  const edges = await page.evaluate(() => ({
    pane: document.querySelector('[data-search-pane]')?.getBoundingClientRect().top ?? null,
    bar: document.querySelector('header')?.getBoundingClientRect().bottom ?? null,
  }));
  expect(edges.pane !== null && edges.bar !== null && edges.pane >= edges.bar - 0.5, `the search's pane covers the top bar: ${JSON.stringify(edges)}`);
  const magnifier = await page.$('header button[aria-label="Search"]');
  expect(magnifier, 'no magnifier in the top bar');
  await magnifier.click();
  await until(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Search'), 'the magnifier did not open the search while a result was open', 5000);
  expect(await page.evaluate(() => !!document.querySelector('[data-search-pane]')), 'opening the search closed the open result');
  // Esc leaves the search field (its own Esc), a second Esc closes the pane.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await until(() => page.evaluate(() => !document.querySelector('[data-search-pane]')), 'Esc did not close the search pane', 5000);
}

const PATHS = {
  /** The app opens and Home shows the seeded projects. */
  async load(ctx) {
    await openHome(ctx);
    const text = await visibleText(ctx.page);
    for (const p of ['Harbour Gallery', 'Ganban Desktop', 'Kitchen Renovation', 'Studio Accounts', 'Autumn Reading']) {
      expect(text.includes(p), `Home does not show the project "${p}"`);
    }
  },

  /** From Home, a new task can't be saved without a project; with one it opens and Home counts it. */
  async 'home-new-task'(ctx) {
    const { page } = ctx;
    await openHome(ctx);
    const openCount = async () =>
      Number((await (await byRole(page, 'button', 'Open tasks', { exact: false })).evaluate((b) => b.innerText)).match(/\d+/)?.[0]);
    await until(async () => Number.isFinite(await openCount()), 'Home never counted its open tasks', 15000);
    const before = await openCount();
    await click(page, 'button', 'New task');
    const dialog = (await page.waitForSelector('[role="dialog"][aria-modal="true"]')).asElement();
    const title = `Home task ${ctx.stamp}`;
    await (await byLabel(page, 'Title', { within: dialog })).type(title);
    const create = await byRole(page, 'button', 'Create task', { within: dialog });
    expect(await create.evaluate((b) => b.disabled), 'a task without a project can be saved');
    await waitForText(page, 'Choose a project first');
    await choose(await byLabel(page, 'Project', { within: dialog }), 'Studio Accounts');
    expect(!(await create.evaluate((b) => b.disabled)), 'with a project and a title, the task still cannot be saved');
    await create.click();
    await until(
      async () => (await (await byLabel(page, 'Title')).evaluate((e) => e.value)) === title,
      'the new task did not open in the detail pane',
    );
    await until(async () => (await openCount()) === before + 1, async () => `Home's open tasks went from ${before} to ${await openCount()}`);
    await click(page, 'button', 'Open tasks', { exact: false });
    await waitForText(page, `${title} Studio Accounts`);
  },

  /** A new task in a project appears in its list. */
  async 'task-create'(ctx) {
    await openProjectTasks(ctx, 'Studio Accounts');
    const title = `Smoke task ${ctx.stamp}`;
    await newTask(ctx, title);
    await taskRow(ctx.page, title);
  },

  /** Edit title and description, switch to another task, reload: the edit is there. */
  async 'task-autosave'(ctx) {
    const { page } = ctx;
    await openProjectTasks(ctx, 'Kitchen Renovation');
    await newTask(ctx, `Autosave ${ctx.stamp}`);
    const title = `Autosaved ${ctx.stamp}`;
    const note = `Written by the smoke run ${ctx.stamp}, never saved by hand.`;
    await typeInto(await byLabel(page, 'Title'), title);
    const desc = await descriptionField(page);
    await desc.click();
    await desc.type(note);
    // Another task: the editor saves the one it leaves.
    await (await taskRow(page, 'Agree the tiling dates')).click();
    await until(
      async () => (await (await byLabel(page, 'Title')).evaluate((e) => e.value)) === 'Agree the tiling dates',
      'the other task did not open',
    );
    // The save of the task it left lands when the list shows the new title.
    await taskRow(page, title, 10000);
    await page.reload({ waitUntil: 'load' });
    await openProjectTasks(ctx, 'Kitchen Renovation');
    await (await taskRow(page, title, 10000)).click();
    await until(
      async () => (await (await byLabel(page, 'Title')).evaluate((e) => e.value)) === title,
      'the renamed task did not open after a reload',
    );
    await until(
      async () =>
        (await visibleText(page)).includes(note) ||
        (await (await descriptionField(page)).evaluate((e, note) => e.value.includes(note), note)),
      'the description edit was lost after switching tasks and reloading',
    );
  },

  /** Status, priority and deadline change in the detail pane and show in the list. */
  async 'task-fields'(ctx) {
    const { page } = ctx;
    await openProjectTasks(ctx, 'Harbour Gallery');
    const title = await newTask(ctx, `Fields ${ctx.stamp}`);
    expect((await rowText(page, title)).includes('To Do'), 'a new task is not To Do');
    await choose(await byLabel(page, 'Status'), 'Blocked');
    await choose(await byLabel(page, 'Priority'), 'High');
    const when = new Date();
    when.setDate(when.getDate() + 10);
    await setNativeValue(await byLabel(page, 'Deadline'), ymd(when));
    await click(page, 'button', 'Save changes');
    const dueLabel = await page.evaluate(
      (iso) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' }),
      when.toISOString(),
    );
    await until(
      async () => {
        const t = await rowText(page, title);
        return t.includes('Blocked') && t.includes('High') && t.includes(dueLabel);
      },
      async () => `the list row does not show Blocked, High and ${dueLabel}: "${await rowText(page, title)}"`,
    );
  },

  'task-repeat': repeatPath,
  search: searchPath,
  leap: leapPath,
  vim: vimPath,
  dialogs: dialogsPath,

  /** A comment is added and shows below the description. */
  async comment(ctx) {
    const { page } = ctx;
    await openProjectTasks(ctx, 'Autumn Reading');
    await newTask(ctx, `Comment ${ctx.stamp}`);
    const text = `A smoke comment ${ctx.stamp}`;
    await click(page, 'button', 'Add the first comment').catch(() => click(page, 'button', '+ New'));
    const box = await byRole(page, 'textbox', 'Write a comment', { exact: false });
    await box.type(text);
    await click(page, 'button', 'Add Comment');
    await waitForText(page, text);
    const [c, d] = await page.evaluate((text) => {
      const box = (el) => el && el.getBoundingClientRect().toJSON();
      const comment = [...document.querySelectorAll('p,div,span')].find((e) => e.childElementCount === 0 && e.textContent.trim() === text);
      const label = [...document.querySelectorAll('.g-flbl')].find((e) => e.textContent.trim() === 'Description');
      return [box(comment), box(label)];
    }, text);
    expect(c && d, 'could not find the comment or the description');
    expect(c.y > d.y, 'the comment is not below the description');
  },

  /** Upload a file to a task; /file lists it; picking it inserts a link at the caret. */
  async 'file-link'(ctx) {
    const { page } = ctx;
    await openProjectTasks(ctx, 'Studio Accounts');
    await newTask(ctx, `File link ${ctx.stamp}`);
    const name = `smoke-note-${ctx.stamp}.txt`;
    const file = path.join(ctx.tmp, name);
    writeFileSync(file, 'A fictional note for the smoke run.\n');
    await click(page, 'tab', 'Files', { exact: false });
    const input = await until(
      () => page.$('input[type="file"]:not([webkitdirectory])'),
      'the Files tab has no upload input',
    );
    await input.uploadFile(file);
    await waitForText(page, name, 15000);
    await click(page, 'tab', 'Details');
    const desc = await descriptionField(page);
    await desc.click();
    await desc.type('Start of text. End of text.');
    await caretAt(desc, 'Start of text. '.length);
    await page.keyboard.type('/file');
    await waitForText(page, 'Link a file').catch(() => {
      throw new SmokeError('typing /file opened no picker');
    });
    await click(page, 'button', name, { exact: false });
    const value = await desc.evaluate((e) => e.value);
    const at = value.indexOf(`[${name}]`);
    expect(at >= 0, `no link to ${name} in the description: "${value}"`);
    const after = value.slice(at).replace(/^\[[^\]]*\]\([^)]*\)/, '');
    expect(!(value.slice(0, at) + after).includes('/file'), `the /file trigger stayed in the text: "${value}"`);
    expect(
      value.slice(0, at).trimEnd() === 'Start of text.' && after.trim() === 'End of text.',
      `the link is not at the caret: "${value}"`,
    );
  },

  /** Paste a PNG with the caret in the middle of the text: the markdown lands at the caret. */
  async 'paste-image'(ctx) {
    const { page } = ctx;
    await openProjectTasks(ctx, 'Ganban Desktop');
    await newTask(ctx, `Paste ${ctx.stamp}`);
    const desc = await descriptionField(page);
    await desc.click();
    await desc.type('Intro line one. Second line here.');
    await caretAt(desc, 'Intro line one.'.length);
    await desc.evaluate((e, b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'smoke.png', { type: 'image/png' }));
      e.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, PNG_1X1.toString('base64'));
    // The markdown, wherever the editor shows it now.
    const value = await until(async () => {
      const v = await (await descriptionField(page)).evaluate((e) => e.value);
      return v.includes('![') ? v : null;
    }, 'the pasted image left no markdown in the description');
    const at = value.indexOf('![');
    const after = value.slice(at).replace(/^!\[[^\]]*\]\([^)]*\)/, '');
    expect(
      value.slice(0, at).trim() === 'Intro line one.' && after.trim() === 'Second line here.',
      `the image markdown is not at the caret: ${JSON.stringify(value)}`,
    );
  },

  /** Two statuses in Filter & sort narrow the list; the popover stays inside the window at list widths 300 and 220. */
  async filter(ctx) {
    const { page } = ctx;
    await openProjectTasks(ctx, 'Ganban Desktop');
    const statuses = () =>
      page.$$eval('button[title="Double-click to set as the active task"] .sr-only', (s) =>
        s.map((e) => e.textContent.replace(/:\s*$/, '').trim()),
      );
    const before = await until(async () => {
      const s = await statuses();
      return s.length ? s : null;
    }, 'the task list stayed empty');
    // The list pane's drag handle (role separator, min 220): arrow keys, Home and Enter size it.
    const handle = await until(
      () =>
        page
          .evaluateHandle(() =>
            [...document.querySelectorAll('[role="separator"][aria-valuemin="220"]')].find(
              (e) => e.getBoundingClientRect().height > 0,
            ),
          )
          .then(async (h) => h.asElement() || (await h.dispose(), null)),
      'the task list has no resize handle',
    );
    const popover = () =>
      page.evaluateHandle(() => {
        const head = [...document.querySelectorAll('.g-deco')].find((e) => e.textContent.trim() === 'Filter & sort');
        return head?.closest('.g-card') ?? null;
      });
    for (const [width, key] of [
      [300, 'Enter'],
      [220, 'Home'],
    ]) {
      await handle.focus();
      await page.keyboard.press(key);
      await until(
        async () => Number(await handle.evaluate((e) => e.getAttribute('aria-valuenow'))) === width,
        `the task list did not go to ${width} px`,
      );
      await click(page, 'button', 'Filter & sort', { exact: false });
      const pop = (await popover()).asElement();
      expect(pop, 'Filter & sort opened no popover');
      if (width === 300) {
        await click(page, 'button', 'To Do', { exact: false, within: pop });
        await click(page, 'button', 'Blocked', { exact: false, within: pop });
      }
      const box = await pop.evaluate((e) => e.getBoundingClientRect().toJSON());
      const win = await page.evaluate(() => ({ x: 0, y: 0, width: innerWidth, height: innerHeight }));
      expect(inside(box, win), `at ${width} px the popover leaves the window: ${JSON.stringify(box)}`);
      // Close it the way a person does: click away.
      await page.mouse.click(win.width - 5, win.height - 5);
      await until(async () => !(await popover()).asElement(), 'the popover did not close on a click away');
    }
    await handle.focus();
    await page.keyboard.press('Enter');
    const after = await statuses();
    expect(after.length > 0 && after.length < before.length, `the list did not narrow (${before.length} → ${after.length})`);
    const wrong = after.filter((s) => s !== 'To Do' && s !== 'Blocked');
    expect(!wrong.length, `the filtered list still shows ${wrong.join(', ')}`);
    expect(after.includes('To Do') && after.includes('Blocked'), `the list lost a chosen status: ${after.join(', ')}`);
    // Leave the list unfiltered for the next run.
    await click(page, 'button', 'Filter & sort', { exact: false });
    await click(page, 'button', 'All', { exact: false, within: (await popover()).asElement() });
  },

  /** A new event shows on its day. */
  async event(ctx) {
    const { page } = ctx;
    await openHome(ctx);
    await click(page, 'button', 'Events');
    await click(page, 'button', 'Day');
    await click(page, 'button', 'Add Event');
    const title = `Smoke event ${ctx.stamp}`;
    const field = await byRole(page, 'textbox', 'Event title...');
    await typeInto(field, title);
    await field.press('Tab');
    const save = await byRole(page, 'button', 'Save now', { ms: 1500 }).catch(() => null);
    if (save) await save.click();
    await click(page, 'button', 'Month');
    const today = await page.evaluate(() => new Date().getDate());
    await until(
      () =>
        page.evaluate(
          (title, day) =>
            [...document.querySelectorAll('div,section,button')].some((cell) => {
              const t = cell.innerText || '';
              return t.split('\n')[0].trim() === String(day) && t.includes(title) && cell.innerText.length < 400;
            }),
          title,
          today,
        ),
      `the event "${title}" does not show on today's day in the month`,
    );
  },

  /** Finance on; a 300-line statement through the column wizard; the inbox count; one payee sorted; an overlapping
   * file reports its duplicates. */
  async 'finance-import'(ctx) {
    const { page } = ctx;
    const bank = `Smoke Bank ${ctx.stamp}`;
    const first = path.join(ctx.tmp, 'statement-1.csv');
    const second = path.join(ctx.tmp, 'statement-2.csv');
    writeFileSync(first, statement(0, 300, ctx.stamp, 349));
    writeFileSync(second, statement(200, 150, ctx.stamp, 349)); // lines 200-299 again, and 50 new
    await openFinance(ctx);
    const before = await inboxBadge(page);

    const one = await importStatement(ctx, first, bank);
    expect(one.numbers.new === 300, `the first import says ${JSON.stringify(one.numbers)}, not 300 new`);
    await until(async () => (await inboxBadge(page)) === before + 300, async () => `the inbox shows ${await inboxBadge(page)}, not ${before + 300}`);

    expect(one.numbers['to sort'] === 300, `the first import leaves ${one.numbers['to sort']} to sort, not 300`);

    // Sort one payee from To sort's payee view: picking a category files it, and the payee learns it.
    await click(page, 'button', 'Sort 300 lines');
    await click(page, 'tab', 'By payee');
    const picker = await byRole(page, 'button', 'Category for Corner Bakery', { exact: false, ms: 15000 });
    await picker.click();
    await page.keyboard.type('Eating');
    await page.keyboard.press('Enter');
    // Categorised means done: the payee leaves To sort, and the toast offers Undo.
    await until(
      () =>
        page.evaluate(
          () => ![...document.querySelectorAll('button[title="Show these lines"]')].some((b) => b.innerText.startsWith('Corner Bakery')),
        ),
      'the payee Corner Bakery is still in To sort after it was sorted',
      15000,
    );
    await until(
      () => page.evaluate(() => [...document.querySelectorAll('[role="status"]')].some((e) => /Corner Bakery → Eating out from now on/.test(e.innerText))),
      'no "Corner Bakery → Eating out from now on" toast',
      5000,
    );
    await byRole(page, 'button', 'Undo');

    // One line from the Lines view: it leaves the list.
    await click(page, 'tab', 'Lines');
    const row = await byRole(page, 'button', 'Category: none', { ms: 15000 });
    const left = await inboxBadge(page);
    await row.click();
    await page.keyboard.type('Shopping');
    await page.keyboard.press('Enter');
    await until(async () => (await inboxBadge(page)) < left, async () => `To sort still counts ${await inboxBadge(page)} after a line was filed`, 15000);

    // A move to one of his own accounts: the picker's second group, here a new account. Transfers then lists it.
    const before2 = await inboxBadge(page);
    await (await byRole(page, 'button', 'Category: none', { ms: 15000 })).click();
    await click(page, 'menuitem', 'A new account…');
    await typeInto(await byLabel(page, 'Name of the new account'), `Smoke Savings ${ctx.stamp}`);
    await page.keyboard.press('Enter');
    await until(async () => (await inboxBadge(page)) < before2, 'a line filed as a move stayed in To sort', 15000);
    await click(page, 'tab', 'Transfers');
    await byRole(page, 'button', 'Not a transfer', { ms: 15000 });
    await click(page, 'tab', 'To sort', { exact: false });

    // The next file: Corner Bakery's new lines file themselves, and the number opens them.
    const two = await importStatement(ctx, second, bank);
    expect(
      two.numbers['already imported'] === 100 && two.numbers.new === 50,
      `the overlapping import says ${JSON.stringify(two.numbers)}, not 50 new and 100 already imported`,
    );
    expect(two.numbers['filed by your payees and rules'] > 0, `the second import filed nothing by payee: ${JSON.stringify(two.numbers)}`);
    await click(page, 'button', 'filed by your payees and rules', { exact: false });
    await byRole(page, 'button', 'Show all', { ms: 10000 });
    expect((await visibleText(page)).includes('Filed by this import'), 'the filed number did not open its lines');

    // Payees & rules lists the payee with what it files under.
    await click(page, 'button', 'Payees & rules');
    await until(
      () => page.evaluate(() => [...document.querySelectorAll('[role="row"]')].some((r) => /Corner Bakery/.test(r.innerText) && /Eating out/.test(r.innerText))),
      'Payees & rules does not list Corner Bakery under Eating out',
      10000,
    );

    // A rule can be made from Rules: words in the description, and a category.
    await click(page, 'tab', 'Rules');
    await click(page, 'button', 'New rule');
    await typeInto(await byLabel(page, 'Description or payee has'), 'Salary ref');
    await (await byRole(page, 'button', 'Files under: none')).click();
    await page.keyboard.type('Salary');
    await page.keyboard.press('Enter');
    await click(page, 'button', 'Add rule');
    await until(
      () => page.evaluate(() => [...document.querySelectorAll('[role="listitem"]')].some((r) => /Text has “Salary ref”/.test(r.innerText) && /Salary/.test(r.innerText))),
      'the new rule is not listed under Rules',
      10000,
    );
  },

  /** --full: 6,000 lines import in under 60 s, and the inbox opens in under 2 s. */
  async 'finance-large'(ctx) {
    const { page } = ctx;
    const file = path.join(ctx.tmp, 'statement-large.csv');
    writeFileSync(file, statement(0, 6000, `L${ctx.stamp}`, 5999));
    await openFinance(ctx);
    const before = await inboxBadge(page);
    const { numbers, secs } = await importStatement(ctx, file, `Smoke Bank large ${ctx.stamp}`, 60000, { keepOld: true });
    expect(numbers.new === 6000, `the import says ${JSON.stringify(numbers)}, not 6000 new`);
    expect(secs < 60, `6,000 lines took ${secs.toFixed(1)} s (limit 60 s)`);
    // The three payees finance-import sorted on this host (Corner Bakery, the payee of the line it filed, and the one
    // it filed as a move) file their lines: about three in eight.
    await until(async () => (await inboxBadge(page)) >= before + 3000, async () => `To sort grew by ${(await inboxBadge(page)) - before}, not about 3,600`);
    const started = Date.now();
    await click(page, 'button', 'Sort ', { exact: false });
    await byRole(page, 'checkbox', 'Tick every line shown', { ms: 10000 });
    const open = (Date.now() - started) / 1000;
    expect(open < 2, `the inbox took ${open.toFixed(1)} s to open (limit 2 s)`);
    ctx.note = `import ${secs.toFixed(1)} s, inbox ${open.toFixed(1)} s`;
  },

  /** At 800×900 no two items of the top bar overlap. */
  /** Settings › Updates › Patch notes lists the versions with this one marked, and opens up to every version; the
   * update offer and "What's new" previews (`?preview=…`, no updater) open their notes and close. */
  async 'patch-notes'(ctx) {
    const { page } = ctx;
    await openHome(ctx);
    await page.keyboard.down('Control');
    await page.keyboard.press(',');
    await page.keyboard.up('Control');
    await click(page, 'button', 'Updates');
    const card = await until(() => page.$('[data-testid="patch-notes"]'), 'Settings › Updates has no Patch notes card');
    const text = async () => card.evaluate((e) => e.innerText.replace(/\s+/g, ' '));
    expect((await text()).includes('This version'), 'the patch notes do not mark this version');
    expect(!(await text()).includes('Ganban 0.1.0'), 'the patch notes list every version before asked');
    await click(page, 'button', 'Show every version');
    await until(async () => (await text()).includes('Ganban 0.1.0'), '"Show every version" did not show the first release');
    await page.keyboard.press('Escape');

    // The update offer, as a preview: its notice opens the dialog with the notes and the three choices; Later closes it.
    await page.goto(ctx.base + '/?preview=update-offer', { waitUntil: 'load' });
    await click(page, 'button', 'Ganban 9.9.9 is available', { ms: 20000 });
    await byRole(page, 'button', 'Download and install');
    await byRole(page, 'button', 'Skip this version');
    const focused = await page.evaluate(() => document.activeElement?.innerText.trim());
    expect(focused === 'Later', `the offer opens with the focus on "${focused}", not Later: Enter would act on it`);
    await waitForText(page, 'PATCH NOTES');
    await click(page, 'button', 'Later');
    await until(async () => !(await visibleText(page)).includes('Ganban 9.9.9 is available'), 'Later did not hide the offer');
    // Downloaded: the focus is on Later too, not Restart to finish.
    await page.goto(ctx.base + '/?preview=update-ready', { waitUntil: 'load' });
    await click(page, 'button', 'Restart to finish the update', { ms: 20000 });
    await byRole(page, 'button', 'Restart to finish');
    const focusedReady = await page.evaluate(() => document.activeElement?.innerText.trim());
    expect(focusedReady === 'Later', `the downloaded step opens with the focus on "${focusedReady}", not Later`);
    await page.keyboard.press('Escape');

    // "What's new", as a preview: it opens the notes with the new entries marked; Done dismisses it.
    await page.goto(ctx.base + '/?preview=whats-new', { waitUntil: 'load' });
    await click(page, 'button', "What's new", { ms: 20000 });
    await waitForText(page, 'NEW');
    await click(page, 'button', 'Done');
    await until(async () => !(await byRole(page, 'button', "What's new", { ms: 300 }).catch(() => null)), '"What\'s new" stayed after Done');
  },

  async narrow(ctx) {
    const { page } = ctx;
    await page.setViewport({ width: 800, height: 900 });
    await openHome(ctx);
    await sleep(500);
    const items = await page.evaluate(() => {
      // The top bar: the band of controls along the top edge, above the content.
      const bar = [...document.querySelectorAll('header, [role="banner"], div')].find((e) => {
        const r = e.getBoundingClientRect();
        return r.top <= 1 && r.width >= innerWidth - 2 && r.height > 30 && r.height < 90;
      });
      if (!bar) return null;
      // Its leaves: the smallest boxes that show something (text, an icon, an image).
      const leaves = [...bar.querySelectorAll('*')].filter((e) => {
        const r = e.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || getComputedStyle(e).visibility === 'hidden') return false;
        const ownText = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        return ownText || /^(svg|img|canvas|input|button)$/i.test(e.tagName);
      });
      // An icon or text inside a button counts as the button.
      const top = leaves.filter((e) => !leaves.some((o) => o !== e && o.contains(e)));
      // The control a box belongs to: its nearest button or link. A badge pinned on a control (positioned, letting
      // clicks through, like the count on the avatar) belongs to the control in the box it's pinned to.
      const controls = [];
      const ctl = 'button, a, [role="button"], [role="link"]';
      const controlOf = (e) => {
        let c = e.closest(ctl);
        const cs = getComputedStyle(e);
        if (!c && cs.position === 'absolute' && cs.pointerEvents === 'none') c = e.offsetParent?.querySelector(ctl) ?? null;
        if (!c || !bar.contains(c)) return -1;
        if (!controls.includes(c)) controls.push(c);
        return controls.indexOf(c);
      };
      return top.map((e) => ({
        control: controlOf(e),
        name: (e.innerText || e.getAttribute('aria-label') || e.tagName).replace(/\s+/g, ' ').trim().slice(0, 30),
        ...e.getBoundingClientRect().toJSON(),
      }));
    });
    expect(items && items.length > 2, 'found no top bar');
    const hits = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        if (items[i].control >= 0 && items[i].control === items[j].control) continue;
        if (overlap(items[i], items[j]) > 4) hits.push(`"${items[i].name}" and "${items[j].name}"`);
      }
    }
    expect(!hits.length, `the top bar overlaps at 800 px: ${hits.slice(0, 4).join('; ')}`);
  },

  /** A phone, 390×844: Home loads, a task opens, Finance opens. */
  async phone(ctx) {
    const { page } = ctx;
    // Finance shows on a phone once it's switched on (a setting that follows the user): switch it on at a desk first.
    const desk = await ctx.browser.newPage();
    try {
      await desk.setViewport({ width: 1440, height: 900 });
      await openFinance({ ...ctx, page: desk });
    } finally {
      await desk.close();
    }
    await page.setUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    );
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await page.goto(ctx.base + '/', { waitUntil: 'load' });
    await waitForText(page, 'Studio Accounts', 20000).catch(async () => {
      throw new SmokeError(`Home on a phone does not show the seeded projects: ${(await visibleText(page)).slice(0, 200)}`);
    });
    // A task: a project, then one of its tasks.
    await (await byText(page, 'Studio Accounts')).tap();
    const task = 'Renew the studio insurance';
    await (await byText(page, task, 10000)).tap();
    // The task screen: its title on top, its status below (the phone shows them as text, not a form).
    await until(
      async () => {
        const t = (await visibleText(page)).toLowerCase();
        return t.includes(task.toLowerCase()) && t.includes('status') && !t.includes('book the accountant');
      },
      `tapping "${task}" opened no task`,
      10000,
    );
    // Finance lives under More on a phone once it's switched on.
    await click(page, 'button', 'More', { ms: 15000 });
    const fin = await byRole(page, 'button', 'Finance', { exact: false, ms: 3000 }).catch(() => null);
    expect(fin, 'More has no Finance');
    await fin.tap();
    await byRole(page, 'tab', 'Transactions', { exact: false, ms: 15000 });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(wide <= 391, `Finance on a phone is ${wide} px wide (window 390)`);
  },
  'pdf-studio': pdfStudio,
  viewer: viewerPath,
};

// ---------------------------------------------------------------- host, browser, lock

function findBrowser() {
  if (process.env.SMOKE_BROWSER) {
    if (!existsSync(process.env.SMOKE_BROWSER)) throw new Error(`SMOKE_BROWSER=${process.env.SMOKE_BROWSER} does not exist`);
    return process.env.SMOKE_BROWSER;
  }
  const candidates = [
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/brave-browser',
    '/usr/bin/brave',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ];
  const found = candidates.find((c) => existsSync(c));
  if (!found) throw new Error('no Brave, Chrome or Chromium found; set SMOKE_BROWSER to one');
  return found;
}

const cleanups = [];
/** What must happen even on a hard exit (no awaiting there): the lock and the child processes. */
const syncCleanups = [];
let cleaning = null;
function cleanup() {
  if (!cleaning) {
    cleaning = (async () => {
      for (const fn of cleanups.reverse()) {
        try {
          await fn();
        } catch {
          /* best effort */
        }
      }
    })();
  }
  return cleaning;
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, async () => {
    console.error(`\n${sig}: cleaning up`);
    await cleanup();
    process.exit(130);
  });
}
for (const ev of ['uncaughtException', 'unhandledRejection']) {
  process.on(ev, async (e) => {
    console.error(`\nsmoke run stopped: ${e?.stack ?? e}`);
    await cleanup();
    process.exit(1);
  });
}
// A last resort for the lock and the children if something exits hard.
process.on('exit', () => {
  for (const fn of syncCleanups) {
    try {
      fn();
    } catch {
      /* best effort */
    }
  }
});

/** Takes the shared browser lock (a folder; people take it by hand with mkdir too). A smoke run writes its pid in
 * it, so a lock left by a run that was killed outright is taken over; anyone else's lock is waited out. */
async function takeLock() {
  const started = Date.now();
  let said = 0;
  for (;;) {
    try {
      mkdirSync(LOCK);
      writeFileSync(`${LOCK}/smoke.pid`, String(process.pid));
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let holder = NaN;
      try {
        holder = Number(readFileSync(`${LOCK}/smoke.pid`, 'utf8'));
      } catch {
        /* someone else's lock: no pid in it */
      }
      if (holder && !alive(holder)) {
        console.log(`${LOCK} was left by a smoke run that died (pid ${holder}); taking it over`);
        rmSync(LOCK, { recursive: true, force: true });
        continue;
      }
      const mins = Math.floor((Date.now() - started) / 60000);
      if (said === 0 || mins >= said * 5) {
        console.log(`waiting for ${LOCK} (another browser run holds it${mins ? `, ${mins} min so far` : ''})…`);
        said = Math.max(1, Math.floor(mins / 5) + 1);
      }
      await sleep(2000);
    }
  }
  let held = true;
  const release = () => {
    // Once only: a second rmSync could delete the lock of the run that took it next.
    if (!held) return;
    held = false;
    rmSync(LOCK, { recursive: true, force: true });
  };
  cleanups.push(release);
  syncCleanups.push(release);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

async function health(base) {
  try {
    return (await fetch(`${base}/health`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

async function startHost(port) {
  const base = `http://127.0.0.1:${port}`;
  if (await health(base)) throw new Error(`something already listens on ${base}; pick another --port, or pass --url`);
  for (const bin of [path.join(REPO, 'target/debug/ganban-server'), path.join(REPO, 'dist/index.html')]) {
    if (!existsSync(bin)) {
      throw new Error(`no ${path.relative(REPO, bin)}: build first (cargo build -p ganban-server, npx vite build)`);
    }
  }
  warnIfStale();
  // Its own seed, fresh each run: the dates in it are relative to today, and nothing another run did leaks in.
  const seedDir = `/tmp/ganban-smoke-seed-${port}`;
  rmSync(seedDir, { recursive: true, force: true });
  const log = [];
  const host = spawn('nice', ['-n', '10', path.join(REPO, 'scripts/qa-host.sh'), String(port)], {
    cwd: REPO,
    env: { ...process.env, GILT_QA_DIR: seedDir, GILT_SEED_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Its own process group, so stopping it also stops the seed script's short-lived host.
    detached: true,
  });
  const kill = (sig) => {
    try {
      process.kill(-host.pid, sig);
    } catch {
      /* already gone */
    }
  };
  const keep = (d) => {
    log.push(String(d));
    if (log.length > 200) log.shift();
  };
  host.stdout.on('data', keep);
  host.stderr.on('data', keep);
  const stop = async () => {
    if (host.exitCode === null && host.signalCode === null) {
      // (The exit hook below kills it only while it still runs, so a reused process group is never hit.)
      const gone = new Promise((r) => host.once('exit', r));
      kill('SIGTERM');
      const t = setTimeout(() => kill('SIGKILL'), 5000);
      await gone;
      clearTimeout(t);
    }
    rmSync(`/tmp/ganban-qa-${port}`, { recursive: true, force: true });
    rmSync(seedDir, { recursive: true, force: true });
  };
  cleanups.push(stop);
  syncCleanups.push(() => host.exitCode === null && kill('SIGKILL'));
  const end = Date.now() + 90000;
  for (;;) {
    // The seed host answers /health on the same port before the real one, so wait for the line that says the
    // real host started.
    if (log.join('').includes('QA host on') && (await health(base))) break;
    if (host.exitCode !== null) throw new Error(`the QA host exited:\n${log.join('').slice(-2000)}`);
    if (Date.now() > end) throw new Error(`the QA host did not come up on ${base}:\n${log.join('').slice(-2000)}`);
    await sleep(300);
  }
  return { base, log };
}

/** A built web app older than the newest source file runs yesterday's code: say so (it doesn't fail the run). */
function warnIfStale() {
  try {
    const built = statSync(path.join(REPO, 'dist/index.html')).mtimeMs;
    const newest = Number(execFileSync('git', ['log', '-1', '--format=%ct', '--', 'src'], { cwd: REPO }).toString()) * 1000;
    if (newest > built) console.log('note: dist/ is older than the last commit to src/; run npx vite build for the current UI');
  } catch {
    /* no git: skip the hint */
  }
}

async function startBrowser(opts) {
  if (opts.browserUrl) {
    const browser = await puppeteer.connect({ browserURL: opts.browserUrl, defaultViewport: null });
    cleanups.push(() => browser.disconnect());
    return browser;
  }
  const executablePath = findBrowser();
  const profile = mkdtempSync('/tmp/ganban-smoke-profile-');
  cleanups.push(() => rmSync(profile, { recursive: true, force: true }));
  const browser = await puppeteer.launch({
    executablePath,
    headless: !opts.headed,
    userDataDir: profile,
    defaultViewport: null,
    args: [
      '--use-mock-keychain',
      '--password-store=basic',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate,MediaRouter',
      '--window-size=1440,1037',
    ],
  });
  const pid = browser.process()?.pid;
  cleanups.push(async () => {
    await Promise.race([browser.close(), sleep(5000)]);
    if (pid) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  });
  syncCleanups.push(() => pid && browser.process()?.exitCode === null && process.kill(pid, 'SIGKILL'));
  return browser;
}

// ---------------------------------------------------------------- running a path

/** Console lines that fail a path: errors, and React's key warning (a development build logs it). */
const isKeyWarning = (t) => /same key|unique "key" prop/i.test(t);

/** The most a path may take before it's called hung (the browser lock is held all the while). */
const PATH_LIMIT_S = { 'finance-large': 300 };

async function runPath(browser, base, name, fn, opts) {
  // A browser context of its own: no storage (pane widths, filters) carries over from the path before.
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const consoleLines = [];
  const problems = [];
  page.on('console', (m) => {
    const t = m.text();
    consoleLines.push(`[${m.type()}] ${t}`);
    if (m.type() === 'error' || isKeyWarning(t)) problems.push(`console ${m.type()}: ${t.slice(0, 300)}`);
  });
  page.on('pageerror', (e) => {
    consoleLines.push(`[pageerror] ${e.message}`);
    problems.push(`page error: ${e.message.slice(0, 300)}`);
  });
  // The app's confirm() and prompt() dialogs would freeze a headless page: say yes, keep the default.
  page.on('dialog', async (d) => {
    consoleLines.push(`[dialog ${d.type()}] ${d.message()}`);
    await d.accept(d.defaultValue()).catch(() => {});
  });
  const ctx = { page, base, browser: context, stamp: `${RUN.slice(-6)}-${Math.floor(Math.random() * 1e4)}`, opts, tmp: opts.tmp };
  const started = Date.now();
  let error = null;
  const limit = PATH_LIMIT_S[name] ?? 120;
  let timer;
  try {
    await Promise.race([
      fn(ctx),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new SmokeError(`hung: still running after ${limit} s`)), limit * 1000);
      }),
    ]);
    await sleep(250); // an error the last step caused can arrive a moment later
  } catch (e) {
    // A tool error (not a failed check) says where in this script it happened.
    const where = e instanceof SmokeError ? null : (e?.stack ?? '').match(/qa-smoke\.mjs:(\d+)/)?.[1];
    error = e instanceof SmokeError ? e.message : `${`${e?.message ?? e}`.split('\n')[0]}${where ? ` (qa-smoke.mjs:${where})` : ''}`;
  }
  clearTimeout(timer);
  // A path may expect some console lines (a sealed frame's blocked script): ctx.allowConsole.
  const left = problems.filter((p) => !(ctx.allowConsole ?? []).some((re) => re.test(p)));
  if (!error && left.length) error = left[0] + (left.length > 1 ? ` (+${left.length - 1} more)` : '');
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (error) {
    mkdirSync(OUT, { recursive: true });
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false }).catch(() => {});
    writeFileSync(`${OUT}/${name}.console.txt`, [`FAILED: ${error}`, ...problems, '', ...consoleLines].join('\n') + '\n');
  }
  await context.close().catch(() => {});
  return { name, ok: !error, error, secs, note: ctx.note };
}

// ---------------------------------------------------------------- main

const SLOW = new Set(['finance-large']);

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const names = Object.keys(PATHS);
  if (opts.list) {
    for (const n of names) console.log(`${n}${SLOW.has(n) ? '  (--full)' : ''}`);
    return 0;
  }
  for (const n of opts.only) if (!PATHS[n]) usage(`no path "${n}" (try --list)`);
  const chosen = opts.only.length ? opts.only : names.filter((n) => opts.full || !SLOW.has(n));

  let base = opts.url;
  if (base && /:(8765|8770)(\/|$)/.test(base)) {
    usage(`${base} looks like a real host (8765, 8770): the smoke run writes test data, so point it at a QA host`);
  }
  opts.tmp = mkdtempSync('/tmp/ganban-smoke-files-');
  cleanups.push(() => rmSync(opts.tmp, { recursive: true, force: true }));
  // The lock first: a run that waits for it holds no host meanwhile.
  if (!opts.browserUrl) await takeLock();
  if (!base) {
    process.stdout.write(`starting a QA host on ${opts.port}… `);
    ({ base } = await startHost(opts.port));
    console.log('up');
  } else if (!(await health(base))) {
    throw new Error(`nothing answers on ${base}/health`);
  }
  const browser = await startBrowser(opts);

  const results = [];
  for (const n of chosen) {
    const r = await runPath(browser, base, n, PATHS[n], opts);
    results.push(r);
    console.log(
      `${r.ok ? 'ok    ' : 'FAILED'}  ${n.padEnd(16)} ${r.secs.padStart(5)} s${r.ok ? (r.note ? `  (${r.note})` : '') : `  ${r.error}`}`,
    );
  }
  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n${results.length - failed.length} of ${results.length} paths ok` +
      (failed.length ? `; ${failed.length} failed: ${failed.map((r) => r.name).join(', ')}\nscreenshots and console: ${OUT}/` : ''),
  );
  return failed.length ? 1 : 0;
}

let code = 1;
try {
  code = await main();
} catch (e) {
  console.error(`\nsmoke run stopped: ${e?.message ?? e}`);
  code = 1;
} finally {
  await cleanup();
}
process.exit(code);
