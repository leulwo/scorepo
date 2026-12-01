import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const QRCODE_SCRIPT_RE = /<script\b([^>]*\bsrc=["'](?:\.\/)?qrcode\.min\.js["'][^>]*)>\s*<\/script>/gi;
const QRCODE_PLACEHOLDER_PREFIX = '<!-- scorepo:qrcode-script:';
const QRCODE_PLACEHOLDER_SUFFIX = ' -->';
const QRCODE_PLACEHOLDER_RE = /<!-- scorepo:qrcode-script:(\d+) -->/g;

const ROOT_RUNTIME_ASSETS = [
  'qrcode.min.js',
  'sw.js',
  'logo.png',
  'icon.png',
  'robots.txt',
  'sitemap.xml',
  'CNAME',
  'firebase-applet-config.json',
];

function legacyRuntimeAssetsPlugin() {
  const preservedTags = new Map();
  let nextTagId = 0;

  return [
    {
      name: 'scorepo-qrcode-classic-pre',
      apply: 'build',
      buildStart() {
        preservedTags.clear();
        nextTagId = 0;
      },
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          QRCODE_SCRIPT_RE.lastIndex = 0;
          return html.replace(QRCODE_SCRIPT_RE, (match) => {
            const id = String(++nextTagId);
            const placeholder = `${QRCODE_PLACEHOLDER_PREFIX}${id}${QRCODE_PLACEHOLDER_SUFFIX}`;
            preservedTags.set(id, match);
            return placeholder;
          });
        },
      },
    },
    {
      name: 'scorepo-qrcode-classic-post-and-assets',
      apply: 'build',
      transformIndexHtml: {
        order: 'post',
        handler(html) {
          QRCODE_PLACEHOLDER_RE.lastIndex = 0;
          return html.replace(QRCODE_PLACEHOLDER_RE, (token, id) => {
            if (!preservedTags.has(id)) return token;
            const original = preservedTags.get(id);
            preservedTags.delete(id);
            return original;
          });
        },
      },
      generateBundle(_options, bundle) {
        for (const fileName of ROOT_RUNTIME_ASSETS) {
          if (bundle[fileName]) continue;
          const srcPath = path.resolve(__dirname, fileName);
          if (!fs.existsSync(srcPath)) continue;
          this.emitFile({
            type: 'asset',
            fileName,
            source: fs.readFileSync(srcPath),
          });
        }
      },
      closeBundle() {
        preservedTags.clear();
        nextTagId = 0;
      },
    },
  ];
}

export default defineConfig({
  base: './',
  appType: 'mpa',
  publicDir: false,
  plugins: [...legacyRuntimeAssetsPlugin()],
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        index: path.resolve(__dirname, 'index.html'),
        admin_tracker: path.resolve(__dirname, 'admin_tracker.html'),
        broadcast_overlay: path.resolve(__dirname, 'broadcast_overlay.html'),
        graphics: path.resolve(__dirname, 'graphics.html'),
        possession: path.resolve(__dirname, 'possession.html'),
        weather: path.resolve(__dirname, 'weather.html'),
        photo: path.resolve(__dirname, 'photo.html'),
        predictor: path.resolve(__dirname, 'predictor.html'),
        scorer: path.resolve(__dirname, 'scorer.html'),
      },
    },
  },
});
