// Builds the server (dist/server.mjs) and the UI (dist/public/app.js + app.css + index.html).
// The built dist/ is self-contained: `npm start` needs no node_modules.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync } from 'node:fs';

const OUT = process.env.OUT_DIR || 'dist';
mkdirSync(`${OUT}/public`, { recursive: true });

await build({
  entryPoints: ['src/server/server.ts'],
  outfile: `${OUT}/server.mjs`,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
});

if (existsSync('src/ui/main.tsx')) {
  await build({
    entryPoints: ['src/ui/main.tsx'],
    outfile: `${OUT}/public/app.js`,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    jsx: 'automatic',
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.css': 'css', '.svg': 'dataurl' },
    logLevel: 'info',
  });
  if (existsSync('src/ui/index.html')) cpSync('src/ui/index.html', `${OUT}/public/index.html`);
  if (existsSync('src/ui/assets')) cpSync('src/ui/assets', `${OUT}/public/assets`, { recursive: true }); // logo + icons
}
console.log('build ok');
