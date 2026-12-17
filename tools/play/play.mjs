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
 *   products                         lists the one-time products and subscriptions present in Play Console
 *   catalog-apply --file F [--dry-run]
 *                                    creates the products of catalog F that are missing in Play Console (one-time
 *                                    products, subscriptions with their base plan and introductory offer) with
 *                                    prices converted by Google from USD for every region, then activates them.
 *                                    Idempotent: a product that already exists is never modified (its price stays
 *                                    what the owner set), only activated if it is not active yet.
 *   catalog-verify --file F          read-only: every catalog product exists, is ACTIVE, has the catalog US price,
 *                                    base plan, billing period and offer; lists Play products not in the catalog.
 *                                    Exit 3 on any mismatch.
 *   listing                          read-only: store listing texts (every language) and app details
 *   listing-apply --file F [--commit]
 *                                    sets the store listing of every language in F (title, short and full
 *                                    description; the existing video is kept). Without --commit it is a dry run:
 *                                    Google validates the texts inside an edit that is then deleted, nothing changes.
 *   perms                            read-only: what the service account may do (testing tracks, products,
 *                                    purchase verification, refunds). Exit 4 if something is denied.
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

/* ------------------------------------------------------------------ catalog (monetization API) */

const money = (usd) => {
  const [u, f = ''] = String(usd).split('.');
  return { currencyCode: 'USD', units: String(Number(u)), nanos: Number((f + '000000000').slice(0, 9)) };
};
const q = (o) => `?${new URLSearchParams(o)}`;
const errText = (e) => (e instanceof PlayError ? `${e.message}${e.body && e.body.error && e.body.error.details ? ` details=${JSON.stringify(e.body.error.details).slice(0, 800)}` : ''}${e.body && e.body.error && e.body.error.status ? ` status=${e.body.error.status}` : ''}` : e.message);

async function convert(usd) {
  const r = await call('POST', `${app}/pricing:convertRegionPrices`, { body: { price: money(usd) } });
  const regions = Object.values(r.convertedRegionPrices || {}).map((x) => ({ regionCode: x.regionCode, price: x.price }));
  return { regions, other: r.convertedOtherRegionsPrice || null, version: (r.regionVersion && r.regionVersion.version) || '2022/02' };
}

async function getOrNull(path) {
  try { return await call('GET', path); } catch (e) { if (e instanceof PlayError && e.status === 404) return null; throw e; }
}

/** PATCH ...?allowMissing=true creates the product; some API front ends only route the batch form, used as fallback. */
async function createOneTime(path, body, version) {
  try {
    return await call('PATCH', `${path}${q({ allowMissing: 'true', 'regionsVersion.version': version, updateMask: 'listings,purchaseOptions' })}`, { body });
  } catch (e) {
    if (!(e instanceof PlayError) || e.status !== 404 || !(e.body && e.body.raw)) throw e;
    const r = await call('POST', `${app}/oneTimeProducts:batchUpdate`, { body: { requests: [{ oneTimeProduct: body, updateMask: 'listings,purchaseOptions', regionsVersion: { version }, allowMissing: true }] } });
    return (r.oneTimeProducts || [])[0] || body;
  }
}

async function applyOneTime(p, kind, dry) {
  const id = p.productId;
  const path = `${app}/oneTimeProducts/${encodeURIComponent(id)}`;
  const existing = await getOrNull(path);
  const res = { productId: id, type: 'inapp', kind, existed: Boolean(existing), created: false, activated: false };
  let product = existing;
  if (!existing) {
    if (dry) return { ...res, dryRun: true };
    const conv = await convert(p.priceUsd);
    const titleAr = (p.titleAr || p.nameAr), titleEn = (p.titleEn || p.nameEn);
    const descAr = p.descriptionAr || `${Number(p.points) + Number(p.bonusPoints || 0)} نقطة TIKBOZ`;
    const descEn = p.descriptionEn || `${Number(p.points) + Number(p.bonusPoints || 0)} TIKBOZ points`;
    const body = {
      packageName: PACKAGE, productId: id,
      listings: [
        { languageCode: 'en-US', title: titleEn.slice(0, 55), description: descEn.slice(0, 200) },
        { languageCode: 'ar', title: titleAr.slice(0, 55), description: descAr.slice(0, 200) },
      ],
      purchaseOptions: [{
        purchaseOptionId: 'buy',
        buyOption: { legacyCompatible: true, multiQuantityEnabled: false },
        regionalPricingAndAvailabilityConfigs: conv.regions.map((r) => ({ regionCode: r.regionCode, price: r.price, availability: 'AVAILABLE' })),
        ...(conv.other ? { newRegionsConfig: { usdPrice: conv.other.usdPrice, eurPrice: conv.other.eurPrice, availability: 'AVAILABLE' } } : {}),
      }],
    };
    product = await createOneTime(path, body, conv.version);
    res.created = true;
    res.regions = conv.regions.length;
  }
  const options = (product.purchaseOptions || []);
  const inactive = options.filter((o) => o.state !== 'ACTIVE');
  if (inactive.length && !dry) {
    await call('POST', `${path}/purchaseOptions:batchUpdateStates`, { body: { requests: inactive.map((o) => ({ activatePurchaseOptionRequest: { packageName: PACKAGE, productId: id, purchaseOptionId: o.purchaseOptionId } })) } });
    res.activated = true;
  }
  const after = await getOrNull(path);
  res.state = ((after && after.purchaseOptions) || []).map((o) => `${o.purchaseOptionId}:${o.state}`).join(',');
  return res;
}

async function applySubscription(p, cat, dry) {
  const id = p.productId;
  const path = `${app}/subscriptions/${encodeURIComponent(id)}`;
  const existing = await getOrNull(path);
  const res = { productId: id, type: 'subs', existed: Boolean(existing), created: false, activated: [], offer: null };
  if (!existing) {
    if (dry) return { ...res, dryRun: true };
    const conv = await convert(p.priceUsd);
    const body = {
      packageName: PACKAGE, productId: id,
      listings: [
        { languageCode: 'en-US', title: p.nameEn.slice(0, 55), benefits: (cat.vipBenefitsEn || []).slice(0, 4).map((b) => b.slice(0, 40)), description: `TIKBOZ ${p.nameEn}`.slice(0, 80) },
        { languageCode: 'ar', title: p.nameAr.slice(0, 55), benefits: (cat.vipBenefitsAr || []).slice(0, 4).map((b) => b.slice(0, 40)), description: `اشتراك ${p.nameAr} في TIKBOZ`.slice(0, 80) },
      ],
      basePlans: [{
        basePlanId: p.basePlanId,
        autoRenewingBasePlanType: {
          billingPeriodDuration: p.period, gracePeriodDuration: 'P3D', resubscribeState: 'RESUBSCRIBE_STATE_ACTIVE',
          prorationMode: 'SUBSCRIPTION_PRORATION_MODE_CHARGE_ON_NEXT_BILLING_DATE', legacyCompatible: true,
        },
        regionalConfigs: conv.regions.map((r) => ({ regionCode: r.regionCode, newSubscriberAvailability: true, price: r.price })),
        ...(conv.other ? { otherRegionsConfig: { usdPrice: conv.other.usdPrice, eurPrice: conv.other.eurPrice, newSubscriberAvailability: true } } : {}),
      }],
    };
    await call('POST', `${app}/subscriptions${q({ productId: id, 'regionsVersion.version': conv.version })}`, { body });
    res.created = true;
    res.regions = conv.regions.length;
    res._regions = conv.regions.map((r) => r.regionCode);
    res._version = conv.version;
  }
  let sub = await call('GET', path);
  for (const bp of sub.basePlans || []) {
    if (bp.state !== 'ACTIVE' && !dry) {
      await call('POST', `${path}/basePlans/${encodeURIComponent(bp.basePlanId)}:activate`, { body: { packageName: PACKAGE, productId: id, basePlanId: bp.basePlanId } });
      res.activated.push(bp.basePlanId);
    }
  }
  if (p.offer && !dry) res.offer = await applyOffer(p, sub, res);
  sub = await call('GET', path);
  res.state = (sub.basePlans || []).map((b) => `${b.basePlanId}:${b.state}`).join(',');
  return res;
}

async function applyOffer(p, sub, res) {
  const o = p.offer;
  const path = `${app}/subscriptions/${encodeURIComponent(p.productId)}/basePlans/${encodeURIComponent(p.basePlanId)}/offers`;
  let offer = await getOrNull(`${path}/${encodeURIComponent(o.offerId)}`);
  const out = { offerId: o.offerId, existed: Boolean(offer), created: false, activated: false };
  if (!offer) {
    const bp = (sub.basePlans || []).find((b) => b.basePlanId === p.basePlanId) || {};
    const regions = (bp.regionalConfigs || []).map((r) => r.regionCode);
    const version = res._version || (await convert(p.priceUsd)).version;
    const pricing = o.type === 'free_trial' ? { free: {} } : { relativeDiscount: o.relativeDiscount };
    const body = {
      packageName: PACKAGE, productId: p.productId, basePlanId: p.basePlanId, offerId: o.offerId,
      phases: [{ recurrenceCount: 1, duration: o.duration, regionalConfigs: regions.map((regionCode) => ({ regionCode, ...pricing })), otherRegionsConfig: pricing }],
      targeting: { acquisitionRule: { scope: { thisSubscription: {} } } },
      regionalConfigs: regions.map((regionCode) => ({ regionCode, newSubscriberAvailability: true })),
      otherRegionsConfig: { otherRegionsNewSubscriberAvailability: true },
    };
    offer = await call('POST', `${path}${q({ offerId: o.offerId, 'regionsVersion.version': version })}`, { body });
    out.created = true;
  }
  if (offer.state !== 'ACTIVE') {
    await call('POST', `${path}/${encodeURIComponent(o.offerId)}:activate`, { body: { packageName: PACKAGE, productId: p.productId, basePlanId: p.basePlanId, offerId: o.offerId } });
    out.activated = true;
  }
  return out;
}

/** Diagnoses why products cannot be created: tries a temporary US-only product (deleted right after). */
async function probe() {
  const out = { steps: [] };
  const step = async (name, fn) => { try { out.steps.push({ name, ok: true, result: await fn() }); } catch (e) { out.steps.push({ name, ok: false, error: errText(e) }); } };
  await step('list oneTimeProducts', async () => ((await call('GET', `${app}/oneTimeProducts?pageSize=10`)).oneTimeProducts || []).length);
  await step('convertRegionPrices', async () => Object.keys((await convert('0.99')).regions || {}).length);
  const id = 'tikboz_probe_tmp';
  await step('create US-only product', async () => {
    const body = { packageName: PACKAGE, productId: id, listings: [{ languageCode: 'en-US', title: 'Probe', description: 'Temporary probe product' }],
      purchaseOptions: [{ purchaseOptionId: 'buy', buyOption: { legacyCompatible: true }, regionalPricingAndAvailabilityConfigs: [{ regionCode: 'US', price: money('0.99'), availability: 'AVAILABLE' }] }] };
    return (await call('PATCH', `${app}/oneTimeProducts/${id}${q({ allowMissing: 'true', 'regionsVersion.version': '2022/02', updateMask: 'listings,purchaseOptions' })}`, { body })).productId;
  });
  await step('delete probe product', async () => { await call('DELETE', `${app}/oneTimeProducts/${id}`); return 'deleted'; });
  return out;
}

async function catalogApply({ file, dryRun }) {
  const cat = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = { packageName: PACKAGE, dryRun: Boolean(dryRun), results: [], errors: [] };
  const run = async (label, fn) => {
    try { const r = await fn(); delete r._regions; delete r._version; out.results.push(r); }
    catch (e) { out.errors.push({ productId: label, error: errText(e) }); log(`${label}: ${errText(e)}`); }
  };
  for (const p of cat.points || []) await run(p.productId, () => applyOneTime(p, 'points', dryRun));
  for (const p of cat.offers || []) await run(p.productId, () => applyOneTime(p, 'offer', dryRun));
  for (const p of cat.vip || []) await run(p.productId, () => applySubscription(p, cat, dryRun));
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

const usdOf = (price) => (price && price.currencyCode === 'USD' ? `${Number(price.units || 0)}.${String(Math.round(Number(price.nanos || 0) / 1e7)).padStart(2, '0')}` : null);
const sameUsd = (a, b) => a !== null && Number(a).toFixed(2) === Number(b).toFixed(2);

/**
 * Compares Play Console with catalog F, product by product: it exists, it is ACTIVE, the US price equals the catalog
 * price, a subscription has the catalog base plan with the catalog billing period and the introductory offer ACTIVE.
 * Also lists products in Play Console that the catalog does not know. Read-only.
 */
async function catalogVerify({ file }) {
  const cat = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = { packageName: PACKAGE, ok: true, checked: 0, products: [], notInCatalog: [], errors: [] };
  const add = (r) => { r.ok = r.problems.length === 0; if (!r.ok) out.ok = false; out.products.push(r); out.checked += 1; };
  const known = new Set();
  for (const [kind, list] of [['points', cat.points || []], ['offer', cat.offers || []]]) {
    for (const p of list) {
      known.add(p.productId);
      const r = { productId: p.productId, type: 'inapp', kind, expectedUsd: p.priceUsd, problems: [] };
      try {
        const prod = await getOrNull(`${app}/oneTimeProducts/${encodeURIComponent(p.productId)}`);
        if (!prod) { r.problems.push('MISSING in Play Console'); add(r); continue; }
        const opt = (prod.purchaseOptions || []).find((o) => o.purchaseOptionId === 'buy') || (prod.purchaseOptions || [])[0];
        r.state = opt ? opt.state : 'NO_PURCHASE_OPTION';
        if (!opt || opt.state !== 'ACTIVE') r.problems.push(`purchase option not ACTIVE (${r.state})`);
        const us = ((opt && opt.regionalPricingAndAvailabilityConfigs) || []).find((x) => x.regionCode === 'US');
        r.playUsd = us ? usdOf(us.price) : null;
        if (!sameUsd(r.playUsd, p.priceUsd)) r.problems.push(`US price ${r.playUsd} != catalog ${p.priceUsd}`);
        r.regions = ((opt && opt.regionalPricingAndAvailabilityConfigs) || []).length;
      } catch (e) { r.problems.push(errText(e)); }
      add(r);
    }
  }
  for (const p of cat.vip || []) {
    known.add(p.productId);
    const r = { productId: p.productId, type: 'subs', basePlanId: p.basePlanId, expectedPeriod: p.period, expectedUsd: p.priceUsd, problems: [] };
    try {
      const sub = await getOrNull(`${app}/subscriptions/${encodeURIComponent(p.productId)}`);
      if (!sub) { r.problems.push('MISSING in Play Console'); add(r); continue; }
      const bp = (sub.basePlans || []).find((b) => b.basePlanId === p.basePlanId);
      if (!bp) { r.problems.push(`base plan ${p.basePlanId} MISSING`); add(r); continue; }
      r.state = bp.state;
      if (bp.state !== 'ACTIVE') r.problems.push(`base plan not ACTIVE (${bp.state})`);
      r.playPeriod = bp.autoRenewingBasePlanType && bp.autoRenewingBasePlanType.billingPeriodDuration;
      if (r.playPeriod !== p.period) r.problems.push(`billing period ${r.playPeriod} != catalog ${p.period}`);
      const us = (bp.regionalConfigs || []).find((x) => x.regionCode === 'US');
      r.playUsd = us ? usdOf(us.price) : null;
      if (!sameUsd(r.playUsd, p.priceUsd)) r.problems.push(`US price ${r.playUsd} != catalog ${p.priceUsd}`);
      r.regions = (bp.regionalConfigs || []).length;
      if (p.offer) {
        const offer = await getOrNull(`${app}/subscriptions/${encodeURIComponent(p.productId)}/basePlans/${encodeURIComponent(p.basePlanId)}/offers/${encodeURIComponent(p.offer.offerId)}`);
        r.offer = offer ? `${p.offer.offerId}:${offer.state}` : `${p.offer.offerId}:MISSING`;
        if (!offer || offer.state !== 'ACTIVE') r.problems.push(`offer ${r.offer}`);
        else if (((offer.phases || [])[0] || {}).duration !== p.offer.duration) r.problems.push(`offer duration ${((offer.phases || [])[0] || {}).duration} != catalog ${p.offer.duration}`);
      }
    } catch (e) { r.problems.push(errText(e)); }
    add(r);
  }
  try {
    const listed = await products();
    for (const x of [...listed.oneTimeProducts, ...listed.subscriptions]) if (!known.has(x.productId)) out.notInCatalog.push(x.productId);
    out.errors.push(...listed.errors);
  } catch (e) { out.errors.push(errText(e)); }
  return out;
}

/**
 * What the service account may do on this app, tested with harmless read calls (a made-up purchase token is never
 * valid: Google answers 400/404 when the account is allowed to look, 401/403 when it is not).
 * The server needs: purchases (verify, acknowledge, consume) and voided purchases (refunds).
 */
async function perms() {
  const fake = 'tikboz-permission-check-not-a-real-token';
  const out = { packageName: PACKAGE, ok: true, checks: [] };
  const check = async (name, need, fn, okStatuses = []) => {
    const r = { name, needs: need };
    try { await fn(); r.result = 'ALLOWED'; } catch (e) {
      if (e instanceof PlayError && okStatuses.includes(e.status)) r.result = 'ALLOWED';
      else if (e instanceof PlayError && (e.status === 401 || e.status === 403)) { r.result = 'DENIED'; r.error = e.message; out.ok = false; }
      else { r.result = 'UNKNOWN'; r.error = errText(e); out.ok = false; }
    }
    out.checks.push(r);
  };
  try { serviceAccount(); } catch (e) { return { ...out, ok: false, error: e.message }; }
  await check('read tracks (upload to testing)', 'Release to testing tracks', async () => { const id = await newEdit(); await call('GET', `${app}/edits/${id}/tracks`); await deleteEdit(id); });
  await check('read store products', 'View app information', () => call('GET', `${app}/oneTimeProducts?pageSize=1`));
  await check('verify a one-time purchase', 'Manage orders and subscriptions', () => call('GET', `${app}/purchases/products/points_100k/tokens/${fake}`), [400, 404, 410]);
  await check('verify a subscription', 'Manage orders and subscriptions', () => call('GET', `${app}/purchases/subscriptionsv2/tokens/${fake}`), [400, 404, 410]);
  await check('read refunds (voided purchases)', 'View financial data + Manage orders and subscriptions', () => call('GET', `${app}/purchases/voidedpurchases?maxResults=1`));
  return out;
}

async function main() {
  const a = args(process.argv.slice(2));
  const cmd = a._[0];
  let result;
  if (cmd === 'next-version-code') result = await nextVersionCode(a.min);
  else if (cmd === 'upload') result = await upload({ aab: a.aab, track: a.track, name: a.name, notesFile: a['notes-file'], status: a.status || 'completed' });
  else if (cmd === 'verify') result = await verify({ track: a.track, versionCode: a['version-code'] });
  else if (cmd === 'products') result = await products();
  else if (cmd === 'probe') result = await probe();
  else if (cmd === 'catalog-apply') {
    result = await catalogApply({ file: a.file, dryRun: Boolean(a['dry-run']) });
    console.log(JSON.stringify(result, null, 2));
    if (result.errors.length) process.exit(2);
    return;
  }
  else if (cmd === 'catalog-verify') {
    result = await catalogVerify({ file: a.file });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exit(3);
    return;
  }
  else if (cmd === 'listing') result = await listing();
  else if (cmd === 'listing-apply') {
    result = await listingApply({ file: a.file, commit: Boolean(a.commit) });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exit(5);
    return;
  }
  else if (cmd === 'perms') {
    result = await perms();
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exit(4);
    return;
  }
  else if (cmd === 'tracks') {
    result = { packageName: PACKAGE, tracks: (await listTracks()).map((t) => ({ track: t.track, releases: (t.releases || []).map((r) => ({ name: r.name, status: r.status, versionCodes: r.versionCodes, userFraction: r.userFraction })) })) };
  }
  else throw new Error('usage: play.mjs next-version-code|upload|verify|tracks|products|probe|catalog-apply|catalog-verify|listing|listing-apply|perms [options]');
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(`::error::${err instanceof PlayError ? explainAccessError(err) : err.message}`);
  process.exit(1);
});
