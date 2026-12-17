#!/usr/bin/env node
/**
 * TIKBOZ — Google Play Developer API (Android Publisher v3) client for CI. Node 20+, no dependencies.
 *
 * Credentials: the service-account JSON is read from the GOOGLE_PLAY_SERVICE_ACCOUNT_JSON environment variable
 * (a GitHub secret). Nothing secret is ever printed: only the service-account e-mail domain is shown.
 *
 * Commands (all print one JSON object on stdout; logs go to stderr):
 *   next-version-code [--min N]      highest versionCode in any track (and N) + 1
 *   upload --aab F --track T --name S [--notes-file F] [--status completed|draft]
 *                                    uploads the bundle to track T in one edit and commits it. With status
 *                                    "completed" on an app that was never published, Google answers that only
 *                                    draft releases are allowed: the release is then created as a draft and the
 *                                    answer says so (the owner sends it for review in Play Console).
 *   verify --track T --version-code V
 *                                    reads the track back (new read-only edit, deleted afterwards) and fails
 *                                    unless a release on T contains V
 *   tracks                           lists every track with its releases (read-only)
 *   products                         read-only check that Play Console holds NO in-app products or subscriptions
 *                                    (TIKBOZ is free since 2.0.0: no purchases of any kind). Exit 6 if any exist.
 *   listing                          read-only: store listing texts (every language) and app details
 *   listing-apply --file F [--commit]
 *                                    sets the store listing of every language in F (title, short and full
 *                                    description; the existing video is kept). Without --commit it is a dry run:
 *                                    Google validates the texts inside an edit that is then deleted, nothing changes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

const PACKAGE = process.env.PLAY_PACKAGE_NAME || 'com.whsto.tikboz';
// Overridable only for the offline test (tools/play/play.test.mjs).
const ROOT = process.env.PLAY_API_ROOT || 'https://androidpublisher.googleapis.com';
const API = `${ROOT}/androidpublisher/v3`;
const UPLOAD_API = `${ROOT}/upload/androidpublisher/v3`;
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

const log = (...a) => console.error('[play]', ...a);

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      // a bare flag (--commit, --dry-run at the end or before another option) is true
      if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true; else { out[a.slice(2)] = next; i += 1; }
    } else out._.push(a);
  }
  return out;
}

function serviceAccount() {
  const raw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || '';
  if (!raw.trim()) throw new Error('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is empty: add the service-account key as a GitHub Actions secret.');
  let sa;
  try {
    sa = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
  } catch {
    throw new Error('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is not valid JSON (nor base64 of JSON).');
  }
  if (!sa.client_email || !sa.private_key) throw new Error('The service-account JSON has no client_email / private_key.');
  return sa;
}

const b64url = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

let cachedToken = null;
async function accessToken() {
  if (cachedToken && cachedToken.exp > Date.now() + 60000) return cachedToken.value;
  const sa = serviceAccount();
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({
    iss: sa.client_email, scope: SCOPE, aud: tokenUri, iat: now, exp: now + 3600,
  }))}`;
  const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key);
  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64url(signature)}` }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new Error(`OAuth token request failed (${res.status}): ${body.error || ''} ${body.error_description || ''}`.trim());
  log(`authenticated as a service account of ${String(sa.client_email).split('@')[1] || '?'}`);
  cachedToken = { value: body.access_token, exp: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
  return cachedToken.value;
}

class PlayError extends Error {
  constructor(status, body, where) {
    const msg = body?.error?.message || JSON.stringify(body).slice(0, 500);
    super(`${where} -> HTTP ${status}: ${msg}`);
    this.status = status;
    this.body = body;
  }
}

async function call(method, path, { body, base = API, headers = {}, raw } = {}) {
  const token = await accessToken();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(raw ? {} : { 'content-type': 'application/json' }), ...headers },
    body: raw || (body === undefined ? undefined : JSON.stringify(body)),
    ...(raw ? { duplex: 'half' } : {}),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text.slice(0, 500) }; }
  if (!res.ok) throw new PlayError(res.status, parsed, `${method} ${path.split('?')[0]}`);
  return parsed;
}

const app = `/applications/${encodeURIComponent(PACKAGE)}`;
const newEdit = async () => (await call('POST', `${app}/edits`, { body: {} })).id;
const deleteEdit = (id) => call('DELETE', `${app}/edits/${id}`).catch(() => null);

function explainAccessError(err) {
  if (err.status === 404) return `${err.message}\n=> Google Play does not know the package ${PACKAGE} for this service account: check the package name in Play Console.`;
  if (err.status === 401 || err.status === 403) {
    return `${err.message}\n=> The service account has no access to ${PACKAGE}. Play Console -> Users and permissions -> invite the service-account e-mail with "Release to testing tracks" (and "View app information").`;
  }
  return err.message;
}

async function listTracks() {
  const edit = await newEdit();
  try {
    return (await call('GET', `${app}/edits/${edit}/tracks`)).tracks || [];
  } finally {
    await deleteEdit(edit);
  }
}

async function nextVersionCode(min) {
  const tracks = await listTracks();
  let max = 0;
  for (const t of tracks) for (const r of t.releases || []) for (const v of r.versionCodes || []) max = Math.max(max, Number(v));
  const next = Math.max(max + 1, Number(min || 0));
  return { packageName: PACKAGE, highestInPlay: max, nextVersionCode: next, tracks: tracks.map((t) => t.track) };
}

async function upload({ aab, track, name, notesFile, status = 'completed' }) {
  if (!aab || !fs.existsSync(aab)) throw new Error(`AAB not found: ${aab}`);
  if (!track) throw new Error('--track is required');
  if (['production'].includes(String(track).toLowerCase())) throw new Error('This tool never publishes to production.');
  // "beta" is Google Play's Open testing track: TIKBOZ ships to closed testing only
  if (['beta'].includes(String(track).toLowerCase())) throw new Error('This tool never publishes to open testing (beta).');
  const notes = notesFile && fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8').trim().slice(0, 500) : '';

  const edit = await newEdit();
  log(`edit ${edit} opened`);
  try {
    const size = fs.statSync(aab).size;
    log(`uploading ${aab} (${(size / 1048576).toFixed(1)} MB)...`);
    const bundle = await call('POST', `${app}/edits/${edit}/bundles?uploadType=media&ackBundleInstallationWarning=true`, {
      base: UPLOAD_API,
      raw: fs.createReadStream(aab),
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(size) },
    });
    const versionCode = Number(bundle.versionCode);
    log(`bundle accepted: versionCode ${versionCode}, sha256 ${bundle.sha256}`);

    const release = (st) => ({
      name: name || String(versionCode),
      versionCodes: [String(versionCode)],
      status: st,
      ...(notes ? { releaseNotes: [{ language: 'ar', text: notes }, { language: 'en-US', text: notes }] } : {}),
    });

    const finalStatus = status;
    let sentForReview = true;
    try {
      await call('PUT', `${app}/edits/${edit}/tracks/${encodeURIComponent(track)}`, { body: { track, releases: [release(status)] } });
      try {
        await call('POST', `${app}/edits/${edit}:commit`);
      } catch (err) {
        // Google refuses to send these changes for review automatically (e.g. other changes of the app are
        // waiting in Publishing overview). The release is committed to the track; the owner presses
        // "Send for review" in Play Console.
        if (!/changesNotSentForReview/i.test(err.message)) throw err;
        log('Google Play does not send these changes for review automatically: committing with changesNotSentForReview=true.');
        await call('POST', `${app}/edits/${edit}:commit?changesNotSentForReview=true`);
        sentForReview = false;
      }
    } catch (err) {
      const draftOnly = /draft app|only releases with status draft/i.test(err.message);
      if (!draftOnly || status === 'draft') throw err;
      log('Google Play allows only DRAFT releases for this app (it has never been published): retrying as a draft.');
      await deleteEdit(edit);
      return upload({ aab, track, name, notesFile, status: 'draft' });
    }
    log(`edit committed: track ${track}, status ${finalStatus}${sentForReview ? '' : ' (NOT sent for review: send it from Play Console -> Publishing overview)'}`);
    return { packageName: PACKAGE, track, versionCode, status: finalStatus, sha256: bundle.sha256, committed: true, sentForReview };
  } catch (err) {
    await deleteEdit(edit);
    throw err;
  }
}

async function verify({ track, versionCode }) {
  const tracks = await listTracks();
  const t = tracks.find((x) => x.track === track);
  const releases = (t && t.releases) || [];
  const hit = releases.find((r) => (r.versionCodes || []).map(String).includes(String(versionCode)));
  const out = {
    packageName: PACKAGE,
    track,
    versionCode: Number(versionCode),
    found: Boolean(hit),
    release: hit ? { name: hit.name, status: hit.status, versionCodes: hit.versionCodes, userFraction: hit.userFraction } : null,
    trackReleases: releases.map((r) => ({ name: r.name, status: r.status, versionCodes: r.versionCodes })),
  };
  if (!hit) {
    console.log(JSON.stringify(out, null, 2));
    throw new Error(`versionCode ${versionCode} is not on track "${track}"`);
  }
  return out;
}

async function products() {
  const out = { packageName: PACKAGE, oneTimeProducts: [], subscriptions: [], errors: [] };
  try {
    // monetization.onetimeproducts (the legacy inappproducts API answers "Please migrate to the new publishing API")
    const r = await call('GET', `${app}/oneTimeProducts?pageSize=1000`);
    out.oneTimeProducts = (r.oneTimeProducts || []).map((p) => ({
      productId: p.productId,
      purchaseOptions: (p.purchaseOptions || []).map((o) => ({ purchaseOptionId: o.purchaseOptionId, state: o.state })),
    }));
  } catch (e) { out.errors.push(e.message); }
  try {
    const r = await call('GET', `${app}/subscriptions`);
    out.subscriptions = (r.subscriptions || []).map((s) => ({
      productId: s.productId,
      basePlans: (s.basePlans || []).map((b) => ({ basePlanId: b.basePlanId, state: b.state })),
    }));
  } catch (e) { out.errors.push(e.message); }
  return out;
}

/* ------------------------------------------------------------------ checks (read-only) */

/** Store listing texts and app details as Google Play holds them (read-only edit, deleted afterwards). */
async function listing() {
  const id = await newEdit();
  try {
    const details = await call('GET', `${app}/edits/${id}/details`);
    const listings = (await call('GET', `${app}/edits/${id}/listings`)).listings || [];
    return {
      packageName: PACKAGE,
      details: { defaultLanguage: details.defaultLanguage, hasContactEmail: Boolean(details.contactEmail), contactWebsite: details.contactWebsite || null, hasContactPhone: Boolean(details.contactPhone) },
      listings: listings.map((l) => ({ language: l.language, title: l.title, shortDescription: l.shortDescription, fullDescription: l.fullDescription, video: l.video || null })),
    };
  } finally { await deleteEdit(id); }
}

const LISTING_LIMITS = { title: 30, shortDescription: 80, fullDescription: 4000 };
const ARABIC = /[\u0600-\u06FF]/g;

/** Pure: problems of a listing file (lengths, empty texts, duplicate languages, wrong script for en-US / ar). */
function listingProblems(file) {
  const out = [];
  const list = file && Array.isArray(file.listings) ? file.listings : [];
  if (!list.length) out.push('no listings');
  const seen = new Set();
  for (const l of list) {
    const lang = String((l && l.language) || '');
    if (!lang) { out.push('a listing without language'); continue; }
    if (seen.has(lang)) out.push(`${lang}: duplicate`);
    seen.add(lang);
    for (const [k, max] of Object.entries(LISTING_LIMITS)) {
      const v = String(l[k] || '').trim();
      if (!v) out.push(`${lang}: ${k} is empty`);
      else if ([...v].length > max) out.push(`${lang}: ${k} has ${[...v].length} characters (max ${max})`);
    }
    const text = `${l.title || ''} ${l.shortDescription || ''} ${l.fullDescription || ''}`;
    const arabicShare = (text.match(ARABIC) || []).length / Math.max(1, text.replace(/\s/g, '').length);
    if (lang.startsWith('en') && arabicShare > 0.02) out.push(`${lang}: the text is not English (${Math.round(arabicShare * 100)}% Arabic letters)`);
    if (lang === 'ar' && arabicShare < 0.5) out.push(`${lang}: the text is not Arabic`);
  }
  return out;
}

async function listingApply({ file, commit }) {
  if (!file) throw new Error('listing-apply needs --file');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const problems = listingProblems(data);
  if (problems.length) return { packageName: PACKAGE, ok: false, committed: false, problems };
  const id = await newEdit();
  let committed = false; let sentForReview = null;
  try {
    const before = (await call('GET', `${app}/edits/${id}/listings`)).listings || [];
    const results = [];
    for (const l of data.listings) {
      const old = before.find((b) => b.language === l.language) || null;
      const body = { language: l.language, title: l.title.trim(), shortDescription: l.shortDescription.trim(), fullDescription: l.fullDescription.trim(), ...(l.video || (old && old.video) ? { video: l.video || old.video } : {}) };
      // eslint-disable-next-line no-await-in-loop
      await call('PUT', `${app}/edits/${id}/listings/${encodeURIComponent(l.language)}`, { body });
      results.push({ language: l.language, action: old ? 'UPDATE' : 'CREATE' });
    }
    if (commit) {
      try { await call('POST', `${app}/edits/${id}:commit`); sentForReview = true; } catch (err) {
        if (!/changesNotSentForReview/i.test(err.message)) throw err;
        await call('POST', `${app}/edits/${id}:commit?changesNotSentForReview=true`); sentForReview = false;
      }
      committed = true;
    }
    return { packageName: PACKAGE, ok: true, dryRun: !commit, committed, sentForReview, listings: results };
  } finally { if (!committed) await deleteEdit(id); }
}

async function main() {
  const a = args(process.argv.slice(2));
  const cmd = a._[0];
  let result;
  if (cmd === 'next-version-code') result = await nextVersionCode(a.min);
  else if (cmd === 'upload') result = await upload({ aab: a.aab, track: a.track, name: a.name, notesFile: a['notes-file'], status: a.status || 'completed' });
  else if (cmd === 'verify') result = await verify({ track: a.track, versionCode: a['version-code'] });
  else if (cmd === 'products') {
    result = await products();
    result.none = !result.errors.length && !result.oneTimeProducts.length && !result.subscriptions.length;
    console.log(JSON.stringify(result, null, 2));
    if (!result.none) process.exit(6);
    return;
  }
  else if (cmd === 'listing') result = await listing();
  else if (cmd === 'listing-apply') {
    result = await listingApply({ file: a.file, commit: Boolean(a.commit) });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exit(5);
    return;
  }
  else if (cmd === 'tracks') {
    result = { packageName: PACKAGE, tracks: (await listTracks()).map((t) => ({ track: t.track, releases: (t.releases || []).map((r) => ({ name: r.name, status: r.status, versionCodes: r.versionCodes, userFraction: r.userFraction })) })) };
  }
  else throw new Error('usage: play.mjs next-version-code|upload|verify|tracks|products|listing|listing-apply [options]');
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(`::error::${err instanceof PlayError ? explainAccessError(err) : err.message}`);
  process.exit(1);
});
