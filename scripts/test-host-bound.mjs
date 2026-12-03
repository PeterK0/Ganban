#!/usr/bin/env node
// Guard: every call the editors make names its host (src/lib/hostApi.ts).
//
// Task, event and project ids repeat across workspaces, so TaskEditor, EventEditor and
// ProjectDetailPanel, and every component mounted inside them, call through the API bound
// to their item's workspace (useHostApi / hostApi), never a plain import that goes to
// whichever workspace is active. This fails when:
//   1. a component of those trees imports a call (anything not on PURE) from a calling
//      module (lib/api, lib/daemon, or a helper that chains their calls), in any form:
//      named, default, namespace, re-export, dynamic import or require;
//   2. a component of those trees imports another module that imports a call from a calling
//      module, and that module isn't on REVIEWED (each entry says why it is safe);
//   3. a file other than src/lib/daemon.ts names one of the transport's storage keys.
// The trees are found from the three editors by following the components' value imports.
//   node scripts/test-host-bound.mjs
import { readdirSync, readFileSync, existsSync, statSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => relative(root, p).split('\\').join('/');

const ROOTS = ['src/components/TaskEditor.tsx', 'src/components/EventEditor.tsx', 'src/components/ProjectDetailPanel.tsx'];

/** The modules whose exports make requests. Their calls come through the bound API. */
const CALLING = new Set(['src/lib/api.ts', 'src/lib/daemon.ts', 'src/lib/eventSeries.ts', 'src/lib/eventCopy.ts', 'src/lib/emoji.ts', 'src/lib/giphy.ts', 'src/lib/shell.ts', 'src/lib/fileAccess.ts']);

/** Exports of the calling modules that make no request and read no transport. */
const PURE = new Set([
  // lib/daemon
  'DaemonError', 'isTauri', 'isWebClient', 'isMobilePlatform', 'isUnloading', 'canUploadFromDisk', 'listUploadFiles',
  'guessContentType', 'isUnauthorized', 'KNOWLEDGE_ENGINE_CHANGED',
  // lib/emoji
  'EMOJI_PALETTE', 'QUICK_REACTIONS', 'customEmojiUrl', 'injectCustomEmojis', 'setCustomEmojiMap',
  // lib/eventCopy, lib/eventSeries
  'localDay', 'movedEventDate', 'singleDayOf', 'shortDay', 'setEventClipboard', 'getEventClipboard', 'occurrenceKey',
  // lib/giphy
  'GifsNotConfigured', 'getGiphyKey', 'setGiphyKey',
  // lib/shell (what this device is; a local path on it)
  'shellOverride', 'setShellOverride', 'preferredShell', 'isStandaloneDisplay', 'hasFilePaths', 'hasHostControls', 'revealLocalPath',
  // lib/fileAccess (the refusal codes and caps it re-exports)
  'FILE_CHANGED', 'FILE_TOO_LARGE', 'NOT_TEXT', 'TEXT_CAP_DEFAULT', 'TEXT_MAX_BYTES',
]);

/** Other modules the trees import that import a calling module, and why that is safe. */
const REVIEWED = {
  'src/lib/hostApi.ts': 'the bound API itself',
  'src/lib/workspaces.ts': 'the workspace registry: reads the active workspace, sends nothing',
  'src/lib/systemOpen.ts': 'opens local paths and links on this machine',
  'src/lib/restartFlush.ts': 'runs the editors\' own (bound) saves before a restart',
};

const parse = (file) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

function resolveSpec(from, spec) {
  if (!spec.startsWith('.')) return null;
  const b = resolve(dirname(from), spec);
  for (const c of [b + '.tsx', b + '.ts', join(b, 'index.tsx'), join(b, 'index.ts'), b]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

/** Every value import of a file: { spec, names (null = the whole module), line }. */
function valueImports(file) {
  const sf = parse(file);
  const out = [];
  const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (n) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const c = n.importClause;
      if (!c) out.push({ spec: n.moduleSpecifier.text, names: [], line: line(n) }); // side-effect import
      else if (!c.isTypeOnly) {
        const names = [];
        let whole = !!c.name; // a default import
        const b = c.namedBindings;
        if (b && ts.isNamespaceImport(b)) whole = true;
        if (b && ts.isNamedImports(b)) for (const e of b.elements) if (!e.isTypeOnly) names.push((e.propertyName ?? e.name).text);
        out.push({ spec: n.moduleSpecifier.text, names: whole ? null : names, line: line(n) });
      }
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier) && !n.isTypeOnly) {
      const names = n.exportClause && ts.isNamedExports(n.exportClause) ? n.exportClause.elements.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName ?? e.name).text) : null;
      out.push({ spec: n.moduleSpecifier.text, names, line: line(n) });
    } else if (ts.isCallExpression(n) && n.arguments.length && ts.isStringLiteralLike(n.arguments[0])) {
      const isImport = n.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(n.expression) && n.expression.text === 'require';
      if (isImport || isRequire) out.push({ spec: n.arguments[0].text, names: null, line: line(n) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

// The import reader sees every form (a check that it does: these must all count as calls).
{
  const dir = mkdtempSync(join(tmpdir(), 'hostbound-'));
  const probe = join(dir, 'probe.tsx');
  writeFileSync(probe, [
    "import * as all from '../lib/api';",
    "import whole from '../lib/daemon';",
    "import { getTasks as renamed, type Task } from '../lib/api';",
    "import type { Event } from '../lib/api';",
    "export { createTask } from '../lib/api';",
    "const later = () => import('../lib/daemon');",
    "const old = require('../lib/api');",
  ].join('\n'));
  const seenForms = valueImports(probe).map((i) => (i.names === null ? '*' : i.names.join(',')));
  const want = ['*', '*', 'getTasks', 'createTask', '*', '*'];
  if (JSON.stringify(seenForms) !== JSON.stringify(want)) {
    console.error(`FAIL: the import reader missed a form: got ${JSON.stringify(seenForms)}, want ${JSON.stringify(want)}`);
    process.exit(1);
  }
}

const isComponent = (r) => r.startsWith('src/components/') || r.endsWith('.tsx');

const problems = [];
const seen = new Set();
const queue = ROOTS.map((r) => join(root, r));
const others = new Map(); // non-component module -> the component that imports it
while (queue.length) {
  const file = queue.shift();
  const r = rel(file);
  if (seen.has(r)) continue;
  seen.add(r);
  for (const imp of valueImports(file)) {
    const target = resolveSpec(file, imp.spec);
    if (!target) continue;
    const t = rel(target);
    if (CALLING.has(t)) {
      const calls = imp.names === null ? ['the whole module'] : imp.names.filter((n) => !PURE.has(n));
      if (calls.length) problems.push(`${r}:${imp.line} imports ${calls.join(', ')} from ${t}: call it through useHostApi() (src/lib/hostApi.ts)`);
    } else if (isComponent(t)) queue.push(target);
    else if (!others.has(t)) others.set(t, r);
  }
}
const importsCalls = (mod) =>
  valueImports(join(root, mod)).some((imp) => {
    const t = resolveSpec(join(root, mod), imp.spec);
    return t && CALLING.has(rel(t)) && (imp.names === null || imp.names.some((n) => !PURE.has(n)));
  });
for (const [mod, by] of others) {
  if (!REVIEWED[mod] && importsCalls(mod)) problems.push(`${mod} (imported by ${by}) imports a call from a calling module: route its calls through the bound API, or review it and add it to REVIEWED in this script`);
}
// The list stays honest: an entry the trees no longer reach, or that makes no call, goes.
for (const mod of Object.keys(REVIEWED)) {
  if (!others.has(mod) || !importsCalls(mod)) problems.push(`REVIEWED lists ${mod}, which the editor trees don't import or which imports no call: remove it`);
}

// The bound API looks a name up in these modules in turn (src/lib/hostApi.ts): a name two of
// them export would silently reach the first. And a class must stay itself (instanceof), so
// it is on PURE, which hostApi hands out unwrapped too (NOT_CALLS).
{
  const owner = new Map();
  for (const mod of CALLING) {
    const sf = parse(join(root, mod));
    for (const st of sf.statements) {
      const exported = st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      const names = [];
      if (exported && (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) names.push(st.name.text);
      if (exported && ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) names.push(d.name.text);
      if (ts.isExportDeclaration(st) && !st.isTypeOnly && st.exportClause && ts.isNamedExports(st.exportClause))
        for (const e of st.exportClause.elements) if (!e.isTypeOnly) names.push(e.name.text);
      for (const n of names) {
        if (owner.has(n) && owner.get(n) !== mod) problems.push(`${n} is exported by both ${owner.get(n)} and ${mod}: the bound API would reach only one`);
        owner.set(n, mod);
      }
      if (exported && ts.isClassDeclaration(st) && st.name && !PURE.has(st.name.text))
        problems.push(`${mod} exports the class ${st.name.text}: add it to PURE here and to NOT_CALLS in src/lib/hostApi.ts`);
    }
  }
}

// 3. The transport's storage keys belong to src/lib/daemon.ts.
const KEYS = ['ganban-daemon-url', 'ganban-device-token', 'ganban-transport-mode'];
function* sources(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* sources(p);
    else if (/\.(tsx?|mjs|js)$/.test(name)) yield p;
  }
}
for (const file of sources(join(root, 'src'))) {
  const r = rel(file);
  if (r === 'src/lib/daemon.ts') continue;
  const text = readFileSync(file, 'utf8');
  for (const k of KEYS) if (text.includes(k)) problems.push(`${r} names the transport key "${k}": only src/lib/daemon.ts reads it (currentTransport)`);
}

const comps = [...seen].filter(isComponent).length;
if (problems.length) {
  for (const p of problems) console.error('FAIL: ' + p);
  console.error(`${problems.length} problem(s) in ${comps} components of the editor trees`);
  process.exit(1);
}
console.log(`ok: ${comps} components of the editor trees call through the bound API; the transport keys stay in src/lib/daemon.ts`);
