import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(rootDir, 'src');
const publicDir = path.join(rootDir, 'public');
const distDir = path.join(rootDir, 'dist');

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

const commonOptions = {
  bundle: true,
  sourcemap: false,
  target: ['chrome116'],
  minify: true,
  define: {
    'process.env.NODE_ENV': '"production"',
  },
};

// 1. Background Service Worker (MV3 supports type: "module")
await esbuild.build({
  ...commonOptions,
  entryPoints: [path.join(srcDir, 'background', 'index.ts')],
  outfile: path.join(distDir, 'background.js'),
  format: 'esm',
});

// 2. Content scripts & UI pages (self-contained IIFE bundles — zero external chunk imports)
const iifeEntries = [
  ['content/web-bridge.ts', 'web-bridge.js'],
  ['content/page-overlay.ts', 'page-overlay.js'],
  ['offscreen/index.ts', 'offscreen.js'],
  ['popup/popup.ts', 'popup.js'],
  ['sidepanel/sidepanel.ts', 'sidepanel.js'],
];

await Promise.all(
  iifeEntries.map(([entry, out]) =>
    esbuild.build({
      ...commonOptions,
      entryPoints: [path.join(srcDir, entry)],
      outfile: path.join(distDir, out),
      format: 'iife',
    })
  )
);

// 3. Copy static manifest, icons, HTML & CSS assets
if (existsSync(publicDir)) {
  cpSync(publicDir, distDir, { recursive: true });
}

console.log(`[chrome-extension] Built MV3 bundle into ${distDir}`);
