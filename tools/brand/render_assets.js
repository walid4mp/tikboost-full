#!/usr/bin/env node
/**
 * Rasterises the TIKBOZ master SVGs (brand/*.svg, built by tools/brand/build_brand.py) into every
 * asset folder of the project: Flutter assets, Android launcher / adaptive / notification icons,
 * Flutter web icons, the admin panel and the docs site.
 *
 *   npm i sharp            (one-off, anywhere on NODE_PATH)
 *   node tools/brand/render_assets.js [--site /path/to/whsto-site]
 *
 * Nothing here talks to the network and nothing is downloaded: the SVGs are the single source of truth.
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.resolve(__dirname, '..', '..');
const BRAND = path.join(ROOT, 'brand');
const siteArg = process.argv.indexOf('--site');
const SITE = siteArg > -1 ? path.resolve(process.argv[siteArg + 1]) : null;

const svg = (name) => fs.readFileSync(path.join(BRAND, name));
const out = (...p) => path.join(ROOT, ...p);
const ensure = (file) => fs.mkdirSync(path.dirname(file), { recursive: true });
const written = [];

async function png(srcName, file, w, h, opts = {}) {
  ensure(file);
  const buf = svg(srcName);
  const meta = await sharp(buf).metadata();          // intrinsic size at 72 dpi
  const scale = Math.max(1, Math.max(w, h || w) / Math.max(meta.width, meta.height));
  let img = sharp(buf, { density: Math.min(1200, Math.round(72 * scale)) })
    .resize(w, h || w, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } });
  if (opts.flatten) img = img.flatten({ background: opts.flatten });
  if (opts.circle) {
    const r = Math.round(w / 2);
    const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${w}"><circle cx="${r}" cy="${r}" r="${r}" fill="#fff"/></svg>`);
    img = img.composite([{ input: mask, blend: 'dest-in' }]);
  }
  const fmt = opts.format || 'png';
  const encoded = fmt === 'webp'
    ? await img.webp({ quality: opts.quality || 90 }).toBuffer()
    : fmt === 'jpg'
      ? await img.jpeg({ quality: opts.quality || 90, mozjpeg: true }).toBuffer()
      : await img.png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  fs.writeFileSync(file, encoded);
  written.push(path.relative(process.cwd(), file));
}

function copy(srcName, file) {
  ensure(file);
  fs.copyFileSync(path.join(BRAND, srcName), file);
  written.push(path.relative(process.cwd(), file));
}

(async () => {
  // ---------------------------------------------------------------- Flutter assets
  const A = 'flutter-app/assets/icons';
  await png('tikboz-icon.svg', out(A, 'tikboz_master_icon.png'), 1024);          // splash (rounded, transparent corners)
  await png('tikboz-icon-square.svg', out(A, 'icon_original.png'), 1024);          // login header (clipped by the widget)
  await png('tikboz-icon-square.svg', out(A, 'play_store_icon_512.png'), 512);     // Google Play listing icon
  await png('tikboz-welcome.svg', out(A, 'tikboz_welcome.png'), 1080, 1920, { flatten: '#0B0D17' });

  // ---------------------------------------------------------------- Android launcher icons
  const RES = 'flutter-app/android/app/src/main/res';
  const legacy = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
  const adaptive = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 };
  for (const [d, px] of Object.entries(legacy)) {
    await png('tikboz-icon.svg', out(RES, `mipmap-${d}`, 'ic_launcher.png'), px);
    await png('tikboz-icon-square.svg', out(RES, `mipmap-${d}`, 'ic_launcher_round.png'), px, px, { circle: true });
  }
  for (const [d, px] of Object.entries(adaptive)) {
    await png('tikboz-adaptive-foreground.svg', out(RES, `mipmap-${d}`, 'ic_launcher_foreground.png'), px);
    await png('tikboz-adaptive-monochrome.svg', out(RES, `mipmap-${d}`, 'ic_launcher_monochrome.png'), px);
    await png('tikboz-adaptive-background.svg', out(RES, `mipmap-${d}`, 'ic_launcher_background.png'), px, px, { flatten: '#0B0D17' });
  }
  const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@mipmap/ic_launcher_monochrome" />
</adaptive-icon>
`;
  for (const n of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
    const f = out(RES, 'mipmap-anydpi-v26', n);
    ensure(f); fs.writeFileSync(f, adaptiveXml); written.push(path.relative(process.cwd(), f));
  }
  copy('ic_stat_notify.xml', out(RES, 'drawable', 'ic_stat_notify.xml'));

  // ---------------------------------------------------------------- Flutter web
  const W = 'flutter-app/web';
  await png('tikboz-favicon.svg', out(W, 'favicon.png'), 64);
  await png('tikboz-icon-square.svg', out(W, 'icons', 'Icon-192.png'), 192);
  await png('tikboz-icon-square.svg', out(W, 'icons', 'Icon-512.png'), 512);
  await png('tikboz-icon-maskable.svg', out(W, 'icons', 'Icon-maskable-192.png'), 192);
  await png('tikboz-icon-maskable.svg', out(W, 'icons', 'Icon-maskable-512.png'), 512);

  // ---------------------------------------------------------------- admin panel
  copy('tikboz-logo-horizontal.svg', out('admin-panel', 'img', 'tikboz-logo.svg'));
  copy('tikboz-favicon.svg', out('admin-panel', 'img', 'favicon.svg'));
  await png('tikboz-favicon.svg', out('admin-panel', 'img', 'favicon-32.png'), 32);
  await png('tikboz-icon-square.svg', out('admin-panel', 'img', 'apple-touch-icon.png'), 180);
  await png('tikboz-icon.svg', out('admin-panel', 'img', 'icon-192.png'), 192);

  // ---------------------------------------------------------------- docs site (GitHub Pages)
  copy('tikboz-favicon.svg', out('docs', 'favicon.svg'));
  await png('tikboz-og.svg', out('docs', 'og-image.png'), 1200, 630, { flatten: '#0B0D17' });

  // ---------------------------------------------------------------- WHSTO website (optional)
  if (SITE) {
    const I = path.join(SITE, 'public', 'assets', 'img');
    copy('tikboz-icon.svg', path.join(I, 'tikboz-icon.svg'));
    copy('tikboz-logo-horizontal.svg', path.join(I, 'tikboz-logo.svg'));
    copy('tikboz-logo-horizontal-dark.svg', path.join(I, 'tikboz-logo-dark.svg'));
    await png('tikboz-icon.svg', path.join(I, 'tikboz-icon-192.png'), 192);
    await png('tikboz-icon.svg', path.join(I, 'tikboz-icon-512.png'), 512);
    await png('tikboz-icon.svg', path.join(I, 'tikboz-icon.webp'), 512, 512, { format: 'webp', quality: 92 });
    await png('tikboz-og.svg', path.join(I, 'tikboz-og.jpg'), 1200, 630, { format: 'jpg', flatten: '#0B0D17', quality: 88 });
    await png('tikboz-welcome.svg', path.join(I, 'tikboz-hero.webp'), 720, 1280, { format: 'webp', quality: 88, flatten: '#0B0D17' });
  }

  console.log(`wrote ${written.length} files`);
  for (const f of written) console.log('  ' + f);
})().catch((e) => { console.error(e); process.exit(1); });
