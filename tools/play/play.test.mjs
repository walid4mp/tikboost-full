// Offline test of play.mjs against a local fake of the Android Publisher API (node --test tools/play/play.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'play.mjs');

function fakePlay({ draftOnly = false, manualReview = false } = {}) {
  const state = { tracks: [{ track: 'internal', releases: [{ status: draftOnly ? 'draft' : 'completed', versionCodes: ['15'] }] }, { track: 'alpha', releases: [] }], listings: [{ language: 'en-US', title: 'TIKBOZ', shortDescription: 'قديم', fullDescription: 'نص عربي قديم', video: 'https://youtube.com/v' }], edits: {}, commits: 0 };
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/token') return send(200, { access_token: 'tok', expires_in: 3600 });
      if (req.headers.authorization !== 'Bearer tok') return send(401, { error: { message: 'no auth' } });
      const m = u.pathname.match(/applications\/([^/]+)\/edits(?:\/([^/:]+))?(?::commit)?(?:\/(tracks|bundles|listings)(?:\/([^/]+))?)?$/);
      if (!m) return send(404, { error: { message: `unknown ${u.pathname}` } });
      const [, , editId, kind, trackName] = m;
      if (req.method === 'POST' && !editId) { n += 1; state.edits[n] = { tracks: JSON.parse(JSON.stringify(state.tracks)), listings: JSON.parse(JSON.stringify(state.listings)) }; return send(200, { id: String(n) }); }
      const edit = state.edits[editId];
      if (!edit) return send(404, { error: { message: 'edit gone' } });
      if (req.method === 'DELETE') { delete state.edits[editId]; return send(204, {}); }
      if (u.pathname.endsWith(':commit')) {
        if (manualReview && u.searchParams.get('changesNotSentForReview') !== 'true') return send(400, { error: { message: 'Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true.' } });
        if (draftOnly && edit.tracks.some((t) => (t.releases || []).some((r) => r.status !== 'draft'))) return send(400, { error: { message: 'Only releases with status draft may be created on draft app.' } });
        state.tracks = edit.tracks; state.listings = edit.listings; state.commits += 1; delete state.edits[editId]; return send(200, { id: editId });
      }
      if (kind === 'bundles') { assert.ok(body.length > 0); return send(200, { versionCode: 17, sha256: 'abc' }); }
      if (kind === 'tracks' && req.method === 'GET') return send(200, { tracks: edit.tracks });
      if (kind === 'tracks' && req.method === 'PUT') {
        const t = JSON.parse(body); const i = edit.tracks.findIndex((x) => x.track === trackName);
        if (i >= 0) edit.tracks[i] = t; else edit.tracks.push(t); return send(200, t);
      }
      if (kind === 'listings' && req.method === 'GET') return send(200, { listings: edit.listings });
      if (kind === 'listings' && req.method === 'PUT') {
        const l = JSON.parse(body); const lang = decodeURIComponent(trackName); assert.equal(l.language, lang);
        const i = edit.listings.findIndex((x) => x.language === lang);
        if (i >= 0) edit.listings[i] = l; else edit.listings.push(l); return send(200, l);
      }
      return send(400, { error: { message: 'unexpected' } });
    });
  });
  return { server, state };
}

function run(root, args) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sa = JSON.stringify({ client_email: 'ci@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: `${root}/token` });
  return new Promise((resolve) => {
    execFile(process.execPath, [script, ...args], { env: { ...process.env, PLAY_API_ROOT: root, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: sa } }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, out: stdout ? (() => { try { return JSON.parse(stdout); } catch { return stdout; } })() : null, stderr });
    });
  });
}

async function withServer(opts, fn) {
  const { server, state } = fakePlay(opts);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { await fn(`http://127.0.0.1:${server.address().port}`, state); } finally { server.close(); }
}

const aab = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'play-')), 'app.aab');
fs.writeFileSync(aab, Buffer.alloc(1024, 1));

test('next version code is above every track', () => withServer({}, async (root) => {
  const r = await run(root, ['next-version-code', '--min', '16']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.out.nextVersionCode, 16);
  const r2 = await run(root, ['next-version-code', '--min', '3']);
  assert.equal(r2.out.nextVersionCode, 16);
}));

test('upload commits a completed release on the closed track and verify finds it', () => withServer({}, async (root, state) => {
  const up = await run(root, ['upload', '--aab', aab, '--track', 'alpha', '--name', '1.8.1 (17)']);
  assert.equal(up.code, 0, up.stderr);
  assert.equal(up.out.status, 'completed');
  assert.equal(state.commits, 1);
  const v = await run(root, ['verify', '--track', 'alpha', '--version-code', '17']);
  assert.equal(v.code, 0, v.stderr);
  assert.equal(v.out.found, true);
  const miss = await run(root, ['verify', '--track', 'alpha', '--version-code', '99']);
  assert.notEqual(miss.code, 0);
}));

test('a never-published app gets a draft release instead of failing', () => withServer({ draftOnly: true }, async (root, state) => {
  const up = await run(root, ['upload', '--aab', aab, '--track', 'alpha']);
  assert.equal(up.code, 0, up.stderr);
  assert.equal(up.out.status, 'draft');
  assert.equal(state.tracks.find((t) => t.track === 'alpha').releases[0].status, 'draft');
}));

test('production is refused', () => withServer({}, async (root) => {
  const up = await run(root, ['upload', '--aab', aab, '--track', 'production']);
  assert.notEqual(up.code, 0);
  assert.match(up.stderr, /never publishes to production/);
  const open = await run(root, ['upload', '--aab', aab, '--track', 'beta']);
  assert.notEqual(open.code, 0);
  assert.match(open.stderr, /never publishes to open testing/);
}));

test('when Google refuses automatic review the release is committed without sending it for review', () => withServer({ manualReview: true }, async (root, state) => {
  const up = await run(root, ['upload', '--aab', aab, '--track', 'alpha']);
  assert.equal(up.code, 0, up.stderr);
  assert.equal(up.out.sentForReview, false);
  assert.equal(state.commits, 1);
  const v = await run(root, ['verify', '--track', 'alpha', '--version-code', '17']);
  assert.equal(v.out.found, true);
}));

/* ---------------- products: TIKBOZ sells nothing, the check fails if Play Console holds any product ---------------- */
function fakeProducts(otp, subs) {
  return http.createServer((req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/token') return send(200, { access_token: 'tok', expires_in: 3600 });
    if (req.method !== 'GET') return send(400, { error: { message: 'products is read-only' } });
    const p = u.pathname.replace(/^.*\/applications\/[^/]+/, '');
    if (p === '/oneTimeProducts') return send(200, { oneTimeProducts: otp });
    if (p === '/subscriptions') return send(200, { subscriptions: subs });
    return send(404, { error: { message: `unexpected ${p}` } });
  });
}

test('products: passes with no products, exit 6 when any product or subscription exists', async () => {
  for (const [otp, subs, code] of [[[], [], 0], [[{ productId: 'points_100k', purchaseOptions: [] }], [], 6], [[], [{ productId: 'vip_monthly', basePlans: [] }], 6]]) {
    const server = fakeProducts(otp, subs);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const r = await run(`http://127.0.0.1:${server.address().port}`, ['products']);
      assert.equal(r.code, code, r.stderr);
      assert.equal(r.out.none, code === 0);
    } finally { server.close(); }
  }
});

test('the removed purchase commands are gone', () => withServer({}, async (root) => {
  for (const cmd of ['catalog-apply', 'catalog-verify', 'probe', 'perms']) {
    const r = await run(root, [cmd]);
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /usage:/);
  }
}));

const listingFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'listing.json');

test('listing-apply: dry run validates in an edit and changes nothing; --commit writes en-US (English) and ar, keeping the video', () => withServer({}, async (root, state) => {
  const dry = await run(root, ['listing-apply', '--file', listingFile]);
  assert.equal(dry.code, 0, dry.stderr);
  assert.equal(dry.out.dryRun, true); assert.equal(dry.out.committed, false);
  assert.deepEqual(dry.out.listings, [{ language: 'en-US', action: 'UPDATE' }, { language: 'ar', action: 'CREATE' }]);
  assert.equal(state.commits, 0); assert.equal(state.listings[0].shortDescription, 'قديم'); assert.deepEqual(Object.keys(state.edits), [], 'the dry-run edit was deleted');
  const real = await run(root, ['listing-apply', '--file', listingFile, '--commit']);
  assert.equal(real.code, 0, real.stderr);
  assert.equal(real.out.committed, true); assert.equal(state.commits, 1);
  const en = state.listings.find((l) => l.language === 'en-US'); const ar = state.listings.find((l) => l.language === 'ar');
  assert.ok(!/[\u0600-\u06FF]/.test(en.title + en.shortDescription + en.fullDescription), 'en-US is English');
  assert.match(ar.fullDescription, /TIKBOZ تطبيق مستقل/);
  assert.equal(en.video, 'https://youtube.com/v', 'the existing video is kept');
}));

test('listing-apply refuses Arabic text under en-US and texts over the Play limits, before any API call', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listing-'));
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, JSON.stringify({ listings: [
    { language: 'en-US', title: 'TIKBOZ', shortDescription: 'TIKBOZ – المتابعون والإعجابات والمشاهدات والتعليقات على TikTok.', fullDescription: 'مرحباً بك في TIKBOZ!' },
    { language: 'ar', title: 'x'.repeat(31), shortDescription: 'قصير', fullDescription: 'نص' },
  ] }));
  const r = await run('http://127.0.0.1:9', ['listing-apply', '--file', bad, '--commit']);
  assert.equal(r.code, 5);
  assert.ok(r.out.problems.some((p) => /en-US: the text is not English/.test(p)), JSON.stringify(r.out));
  assert.ok(r.out.problems.some((p) => /ar: title has 31 characters/.test(p)));
});
