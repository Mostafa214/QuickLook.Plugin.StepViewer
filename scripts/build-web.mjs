/**
 * Bundles the web app with esbuild.
 *  - src/web/main.js  -> Assets/dist/app.bundle.js (ESM, code splitting) once it exists (Wave 3)
 *  - src/web/workers/*.js -> Assets/dist/workers/
 *  - Before main.js exists, bundles src/web/core/index.js to verify the core builds with 0 errors.
 * Flags: --prod (minify, no sourcemaps)   Env: NODE_ENV=production also enables prod mode.
 */
import { build } from 'esbuild';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const prod = process.argv.includes('--prod') || process.env.NODE_ENV === 'production';
const outdir = join(root, 'Assets', 'dist');
const common = {
  absWorkingDir: root,
  bundle: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
  minify: prod,
  sourcemap: prod ? false : true,
  legalComments: 'none',
  logLevel: 'info'
};

const mainEntry = join(root, 'src/web/main.js');
const coreEntry = join(root, 'src/web/core/index.js');
const workersDir = join(root, 'src/web/workers');

try {
  rmSync(outdir, { recursive: true, force: true });
  if (existsSync(mainEntry)) {
    await build({
      ...common,
      entryPoints: { 'app.bundle': mainEntry },
      outdir,
      splitting: true,
      chunkNames: 'chunks/[name]-[hash]'
    });
  } else {
    console.log('[build-web] src/web/main.js not present yet; verifying core bundle');
    await build({
      ...common,
      entryPoints: { 'core.bundle': coreEntry },
      outdir,
      splitting: true
    });
  }

  if (existsSync(workersDir)) {
    const entries = readdirSync(workersDir).filter((f) => f.endsWith('.js'));
    if (entries.length > 0) {
      await build({
        ...common,
        format: 'iife',
        entryPoints: Object.fromEntries(entries.map((f) => [f.replace(/\.js$/, ''), join(workersDir, f)])),
        outdir: join(outdir, 'workers'),
        splitting: false
      });
    }
  }
  console.log(`[build-web] done (${prod ? 'production' : 'development'})`);
} catch (err) {
  console.error('[build-web] FAILED:', err && err.message ? err.message : err);
  process.exit(1);
}
