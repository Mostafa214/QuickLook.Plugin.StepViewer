/**
 * Runs every deterministic (non-Playwright) Node test suite in tests/ as a child process,
 * prints a summary and exits non-zero if any suite fails.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const testsDir = join(root, 'tests');
// Browser/WebGL (Playwright) or server-bound suites are excluded from the deterministic run.
const EXCLUDE = new Set(['test_realview_and_colors.js', 'test_server.js']);
const TIMEOUT_MS = 180000;

const files = readdirSync(testsDir)
  .filter((f) => /^(test_.*|run_all_.*)\.js$/.test(f) && !EXCLUDE.has(f))
  // run_all_stl_e2e_tests already wraps the stl_e2e_* suites
  .filter((f) => !/^test_stl_e2e_/.test(f))
  .sort();

const results = [];
for (const f of files) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [join('tests', f)], { cwd: root, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  const ok = r.status === 0;
  results.push({ f, ok, ms: Date.now() - t0 });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${f}  (${Date.now() - t0} ms)`);
  if (!ok) {
    const out = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split('\n').slice(-25).join('\n');
    console.log(out.replace(/^/gm, '      | '));
    if (r.error) console.log(`      | ${r.error.message}`);
  }
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} suites passed`);
if (failed.length) {
  console.log('FAILED: ' + failed.map((r) => r.f).join(', '));
  process.exit(1);
}
