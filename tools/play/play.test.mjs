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
  const state = { tracks: [{ track: 'internal', releases: [{ status: draftOnly ? 'draft' : 'completed', versionCodes: ['15'] }] }, { track: 'alpha', releases: [] }], edits: {}, commits: 0 };
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/token') return send(200, { access_token: 'tok', expires_in: 3600 });
      if (req.headers.authorization !== 'Bearer tok') return send(401, { error: { message: 'no auth' } });
      const m = u.pathname.match(/applications\/([^/]+)\/edits(?:\/([^/:]+))?(?::commit)?(?:\/(tracks|bundles)(?:\/([^/]+))?)?$/);
      if (!m) return send(404, { error: { message: `unknown ${u.pathname}` } });
      const [, , editId, kind, trackName] = m;
      if (req.method === 'POST' && !editId) { n += 1; state.edits[n] = { tracks: JSON.parse(JSON.stringify(state.tracks)) }; return send(200, { id: String(n) }); }
      const edit = state.edits[editId];
      if (!edit) return send(404, { error: { message: 'edit gone' } });
      if (req.method === 'DELETE') { delete state.edits[editId]; return send(204, {}); }
      if (u.pathname.endsWith(':commit')) {
        if (manualReview && u.searchParams.get('changesNotSentForReview') !== 'true') return send(400, { error: { message: 'Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true.' } });
        if (draftOnly && edit.tracks.some((t) => (t.releases || []).some((r) => r.status !== 'draft'))) return send(400, { error: { message: 'Only releases with status draft may be created on draft app.' } });
        state.tracks = edit.tracks; state.commits += 1; delete state.edits[editId]; return send(200, { id: editId });
      }
      if (kind === 'bundles') { assert.ok(body.length > 0); return send(200, { versionCode: 17, sha256: 'abc' }); }
      if (kind === 'tracks' && req.method === 'GET') return send(200, { tracks: edit.tracks });
      if (kind === 'tracks' && req.method === 'PUT') {
        const t = JSON.parse(body); const i = edit.tracks.findIndex((x) => x.track === trackName);
        if (i >= 0) edit.tracks[i] = t; else edit.tracks.push(t); return send(200, t);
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
}));

test('when Google refuses automatic review the release is committed without sending it for review', () => withServer({ manualReview: true }, async (root, state) => {
  const up = await run(root, ['upload', '--aab', aab, '--track', 'alpha']);
  assert.equal(up.code, 0, up.stderr);
  assert.equal(up.out.sentForReview, false);
  assert.equal(state.commits, 1);
  const v = await run(root, ['verify', '--track', 'alpha', '--version-code', '17']);
  assert.equal(v.out.found, true);
}));
