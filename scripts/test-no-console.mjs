#!/usr/bin/env node
// Guard: every program the host or the desktop app starts is built by ganban_core::process
// (crates/core/src/process.rs), which starts it without a console window on Windows. A bare
// `Command::new` anywhere else in the Rust code would flash one from the windowed app.
// Build scripts (build.rs) run on the developer's machine and are exempt.
// Second guard: a file with code that compiles differently on Windows (`cfg(windows)`, `cfg(unix)`,
// `cfg(target_os = …)`, `target_family`) must be on
// the path list of .github/workflows/windows-check.yml, so a change to it is compiled on Windows.
//   node scripts/test-no-console.mjs
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const helper = 'crates/core/src/process.rs';

function* rustFiles(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'target' || name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* rustFiles(p);
    else if (name.endsWith('.rs')) yield p;
  }
}

const offenders = [];
const windowsOnly = [];
const windowsCode = /cfg!?\((?:all\(|any\(|not\()?\s*(?:windows|unix|target_os|target_family)/;
let scanned = 0;
for (const top of ['crates', 'src-tauri/src']) {
  for (const file of rustFiles(join(root, top))) {
    const rel = relative(root, file).split('\\').join('/');
    if (rel.endsWith('/build.rs')) continue;
    scanned++;
    const text = readFileSync(file, 'utf8');
    if (windowsCode.test(text)) windowsOnly.push(rel);
    if (rel === helper) continue;
    text
      .split('\n')
      .forEach((line, i) => {
        if (/\bCommand::new\s*\(/.test(line) && !/^\s*\/\//.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
  }
}

if (scanned < 20) {
  console.log(`FAIL: scanned only ${scanned} Rust files; the walk is broken`);
  process.exit(1);
}
if (offenders.length) {
  console.log('FAIL: start programs with ganban_core::process::command / async_command (no console window on Windows):');
  for (const o of offenders) console.log(`  ${o}`);
  process.exit(1);
}
const workflow = readFileSync(join(root, '.github/workflows/windows-check.yml'), 'utf8');
const unchecked = windowsOnly.filter((f) => !workflow.includes(`'${f}'`));
if (!windowsOnly.includes(helper) || unchecked.length) {
  console.log('FAIL: files with OS-specific code missing from the paths of .github/workflows/windows-check.yml:');
  for (const f of unchecked) console.log(`  ${f}`);
  if (!windowsOnly.includes(helper)) console.log(`  (the Windows-code pattern no longer matches ${helper})`);
  process.exit(1);
}
console.log(`no-console: ${scanned} Rust files, every program started through ${helper}`);
console.log(`no-console: OS-specific code in ${windowsOnly.join(', ')}, all checked by windows-check.yml`);
