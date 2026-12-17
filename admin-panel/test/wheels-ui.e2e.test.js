'use strict';
/**
 * Browser tests (real Chromium through Playwright) of «إدارة العجلات – Wheel Management» in the REAL, unmodified admin
 * panel (admin-panel/index.html + js/admin.js + js/wheels.js + css), talking to the REAL backend controllers through
 * test/real-api.js: production routes, middleware, controllers and services, on the in-memory Prisma stand-in of the
 * backend tests (read the header of real-api.js for what that proves). Every result shown comes from real spins.
 * Run from the repository root:
 *     NODE_PATH=$(npm root -g) node --test --test-concurrency=1 admin-panel/test/*.test.js
 *
 *  1. overview: 9 tabs, totals from real spins, rules, health checks   9. individual control: grants with a reason; a retry
 *  2. lucky wheel settings (dates, plays per period)                       after a network cut does not grant twice
 *  3. lucky prizes: editor for every type, toggle, safe delete        10. permissions: hidden without `wheels`; points / VIP
 *  4. odds: exactly 100 %, the server refuses a stale table               need their own permission; 403 then retry
 *  5. referral wheel: levels + preview, renewal, epoch, schedule      11. one failing card does not break the tab
 *  6. VIP offers: preset → real offer, targeted users                 12. API data is shown as text (stored XSS)
 *  7. participants: real counts, search, filter, pages, «تحكم»       13. leaderboard + invites (reject with a reason)
 *  8. winners: filters, corrections recorded with a reason, CSV       14. spins log: pages, search, dates, CSV
 *                                                                     15. phone 390px, and every page at 320–768px
 * Skipped (never "passed") when Playwright/Chromium is not installed. E2E_SHOTS=<dir> saves screenshots.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createReal } = require('./real-api');

function loadPlaywright() {
  const tries = ['playwright'];
  try { tries.push(path.join(require('child_process').execFileSync('npm', ['root', '-g'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(), 'playwright')); } catch (e) { /* no npm */ }
  for (const id of tries) { try { return require(id); } catch (e) { /* next */ } }
  return null;
}
const pw = loadPlaywright();
let browser = null; let why = pw ? '' : 'playwright is not installed';
const SHOTS = process.env.E2E_SHOTS || '';
const shot = async (page, name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true }); };
const DESK = { width: 1366, height: 900 }; const PHONE = { width: 390, height: 844 };
// Dates in these tests are Algiers wall-clock times (UTC+1 all year, no DST) — the browser below runs in that zone.
const iso = (local) => new Date(local + (local.length === 16 ? ':00' : '') + '+01:00').toISOString();

async function open(real, auth, { phone = false, width = 0 } = {}) {
  const base = await real.listen();
  const vp = width ? { width, height: 800 } : phone ? PHONE : DESK; const mobile = vp.width < 700;
  const ctx = await browser.newContext(Object.assign({ viewport: vp, locale: 'ar', timezoneId: 'Africa/Algiers', acceptDownloads: true }, mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}));
  await ctx.addInitScript(([t, m]) => { try { localStorage.setItem('tb_access', t); localStorage.setItem('tb_refresh', 'r'); localStorage.setItem('tb_me', JSON.stringify(m)); } catch (e) { /* blocked */ } }, [auth.token, auth.me]);
  // no network in tests: the panel's CDN scripts and web font are answered locally (Chart.js by a no-op stand-in)
  await ctx.route((u) => !u.href.startsWith(base), (r) => {
    const u = r.request().url();
    if (/chart(\.umd)?(\.min)?\.js/i.test(u)) return r.fulfill({ contentType: 'application/javascript', body: 'window.Chart=function(){this.destroy=function(){};this.update=function(){};};' });
    if (/\.js(\?|$)/.test(u)) return r.fulfill({ contentType: 'application/javascript', body: '' });
    if (/fonts\.googleapis|\.css(\?|$)/.test(u)) return r.fulfill({ contentType: 'text/css', body: '' });
    return r.fulfill({ status: 204, body: '' });
  });
  const page = await ctx.newPage(); const errs = [];
  page.on('console', (m) => { if (m.type() !== 'error' && m.type() !== 'warning') return; const at = (m.location() || {}).url || ''; if (!/favicon/.test(at)) errs.push(m.type() + ': ' + m.text() + (at ? ' @ ' + at : '')); });
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  page.on('requestfailed', (r) => { if (!/favicon/.test(r.url())) errs.push('requestfailed: ' + r.url()); });
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  return { base, ctx, page, errs };
}
// the visible tab has finished loading: no "جاري التحميل…" anywhere, prize tables and lists filled
const settled = (page) => page.waitForFunction(() => {
  const root = document.getElementById('wheelsRoot'); const body = document.getElementById('wBody');
  if (!root || !body || !root.querySelector('.wtab') || !body.children.length) return false;
  if (root.querySelector('p.muted')) return false;
  if ([...root.querySelectorAll('.wprizes')].some((n) => !n.children.length)) return false;
  return true;
}, null, { timeout: 10000 });
async function tab(page, name, how = 'click') {
  await page.locator('.wtab[data-tab="' + name + '"]')[how](); await page.waitForSelector('.wtab.on[data-tab="' + name + '"]'); await settled(page);
}
async function openWheels(s, name) {
  await s.page.click('button.nav-btn[data-page="wheels"]'); await s.page.waitForSelector('#wheelsRoot .wtab'); await settled(s.page);
  if (name && name !== 'overview') await tab(s.page, name);
}
const clearToast = (page) => page.evaluate(() => { const t = document.getElementById('toast'); t.classList.add('hidden'); t.classList.remove('success', 'err'); t.textContent = ''; });
async function toastAfter(page, act) {
  await clearToast(page); await act();
  await page.waitForFunction(() => { const t = document.getElementById('toast'); return t && !t.classList.contains('hidden') && t.textContent.trim().length > 0; }, null, { timeout: 8000 });
  return page.evaluate(() => { const t = document.getElementById('toast'); return { text: t.textContent.trim(), kind: t.classList.contains('err') ? 'err' : t.classList.contains('success') ? 'success' : '' }; });
}
const prizeRows = (page, wheel) => page.locator('[data-prizes="' + wheel + '"] .wprize-table tbody tr');
const rowCount = (page, sel, n) => page.waitForFunction(([q, k]) => document.querySelectorAll(q).length === k, [sel, n]);
const chances = (page, wheel) => page.locator('[data-prizes="' + wheel + '"] .wprize-table .wchance').allInnerTexts();
const overflow = (page, width) => page.evaluate((w) => document.documentElement.scrollWidth - w, width);
const textOf = (page, sel) => page.locator(sel).innerText();
const M = (page) => page.locator('.wmodal');
async function alertIn(page, re) { await page.waitForSelector('.wmodal .werr:not(.hidden)'); assert.match(await textOf(page, '.wmodal .werr'), re); }
const confirmYes = async (page) => { await page.waitForSelector('.wmodal [data-v="true"]'); await page.click('.wmodal [data-v="true"]'); };
const http4xx = (e) => /status of 4\d\d|Failed to load resource/.test(e);

describe('admin panel — Wheel Management v1.7 (real browser, real controllers)', { concurrency: false }, () => {
  before(async () => { if (!pw) return; try { browser = await pw.chromium.launch(); } catch (e) { why = 'chromium cannot start: ' + String(e.message).split('\n')[0]; } });
  after(async () => { if (browser) await browser.close(); });
  const run = (name, fn, opts = {}) => it(name, async (t) => {
    if (!browser) return t.skip(why);
    const real = createReal(); const F = await real.start(); let s;
    try { const auth = await real.tokenFor(opts.as || {}); if (opts.prepare) await opts.prepare(real, F, auth); s = await open(real, auth, opts.open); await fn(s, real, F, auth); } finally { if (s) await s.ctx.close(); await real.close(); }
  });

  it('the wheels router sits behind the same middleware chain the test harness uses', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'src', 'routes', 'admin.routes.js'), 'utf8');
    assert.match(src, /r\.use\(authRequired, requireRole\('MODERATOR', 'FINANCE', 'ADMIN', 'SUPER_ADMIN'\)\);/);
    assert.match(src, /r\.use\('\/wheels', P\('wheels'\), require\('\.\/wheelAdmin\.routes'\)\);/);
  });

  run('1. overview: nine tabs; both wheels with totals computed by the server from real spins; rules and health checks', async (s, real) => {
    const { page, errs } = s; await openWheels(s);
    assert.equal(await page.locator('.wtab').count(), 9);
    assert.equal(await textOf(page, '#wheelsRoot .wtitle'), 'إدارة العجلات – Wheel Management');
    const cards = page.locator('#wBody > .wgrid > .wcard');
    assert.match(await cards.nth(0).innerText(), /عجلة الحظ[\s\S]*مفتوحة الآن/);
    assert.deepEqual(await cards.nth(0).locator('.kpi-value').allInnerTexts(), ['26', '26', '1,000'], '26 players, 26 spins, 20 × 50 points');
    const ref = await cards.nth(1).innerText();
    assert.match(ref, /قواعد المشاركة: 3 إحالة = 1 مشاركة · 5 إحالة = 1 مشاركة · 10 إحالة = 3 مشاركة · 20 إحالة = 5 مشاركة \(تتكرر\)/);
    assert.doesNotMatch(ref, /تُغلق: —/, 'an always-open wheel has no closing time');
    assert.deepEqual(await cards.nth(1).locator('.kpi-value').allInnerTexts(), ['1', '2', '200']);
    const health = await cards.nth(2).innerText();
    assert.match(health, /✅ عجلة الحظ: 5 جائزة مفعّلة، مجموع الاحتمالات 100%/); assert.match(health, /✅ عجلة الإحالات: 3 جائزة مفعّلة/); assert.match(health, /2 هدية مخصصة بانتظار التسليم/);
    await shot(page, 'v17-overview');
    // the shortcut opens the winners already filtered on "waiting for delivery"
    await page.locator('#wBody [data-go="winners"]').click(); await page.waitForSelector('.wtab.on[data-tab="winners"]'); await settled(page);
    assert.equal(await page.inputValue('#wBody select[name=wStatus]'), 'PENDING');
    await rowCount(page, '#wBody .wwin-table tbody tr', 2);
    for (const name of ['main', 'referral', 'offers', 'participants', 'winners', 'control', 'board', 'invites', 'overview']) await tab(page, name);
    assert.deepEqual(errs, [], 'no console / page errors');
    assert.ok(real.calls().length > 15 && real.calls().every((c) => c.authed), 'every request carried the admin token');
  });

  run('2. lucky wheel settings: on/off, plays per period, limits, dates (local time -> ISO); the server message is shown', async (s, real) => {
    const { page, errs } = s; await openWheels(s, 'main'); const f = '#mainCfg ';
    const lucky = require('../../backend/src/services/luckyWheel.service');
    assert.equal(await page.isChecked(f + '[name=enabled]'), true); assert.equal(await page.inputValue(f + '[name=dailySpinsLimit]'), '1');
    await page.uncheck(f + '[name=enabled]'); await page.fill(f + '[name=dailySpinsLimit]', '3'); await page.fill(f + '[name=periodHours]', '12'); await page.fill(f + '[name=maxTotalSpinsPerUser]', '10');
    await page.fill(f + '[name=startsAt]', '2026-12-10T08:00'); await page.fill(f + '[name=endsAt]', '2026-12-20T20:00');
    let t = await toastAfter(page, () => page.click(f + '[data-act=save-config]')); assert.equal(t.kind, 'success', t.text);
    let cfg = await lucky.getConfig();
    assert.deepEqual([cfg.enabled, cfg.dailySpinsLimit, cfg.periodHours, cfg.maxTotalSpinsPerUser, cfg.startsAt, cfg.endsAt], [false, 3, 12, 10, iso('2026-12-10T08:00'), iso('2026-12-20T20:00')]);
    assert.equal(cfg.startsAt, '2026-12-10T07:00:00.000Z', '08:00 in Algiers is 07:00 UTC');
    // an end before the start: refused by the server, nothing changes
    await page.fill(f + '[name=endsAt]', '2026-12-01T08:00');
    t = await toastAfter(page, () => page.click(f + '[data-act=save-config]')); assert.equal(t.kind, 'err'); assert.match(t.text, /نهاية الفعالية يجب أن تكون بعد بدايتها/);
    assert.equal((await lucky.getConfig()).endsAt, iso('2026-12-20T20:00'));
    await page.fill(f + '[name=startsAt]', ''); await page.fill(f + '[name=endsAt]', ''); await page.check(f + '[name=enabled]');
    t = await toastAfter(page, () => page.click(f + '[data-act=save-config]')); assert.equal(t.kind, 'success');
    cfg = await lucky.getConfig(); assert.deepEqual([cfg.startsAt, cfg.endsAt, cfg.enabled], [null, null, true]);
    await tab(page, 'overview'); assert.match(await page.locator('#wBody > .wgrid > .wcard').nth(0).innerText(), /مفتوحة الآن/);
    assert.deepEqual(errs.filter((e) => !http4xx(e)), []);
  });

  run('3. lucky prizes: the editor shows only the fields of each type, checks before sending, saves real rows; toggle; safe delete', async (s, real, F) => {
    const { page, errs } = s; await openWheels(s, 'main');
    assert.equal(await prizeRows(page, 'main').count(), 5);
    assert.deepEqual(await chances(page, 'main'), ['70%', '5%', '5%', '5%', '15%']);
    assert.match(await prizeRows(page, 'main').nth(1).innerText(), /VIP 7 أيام[\s\S]*عرض VIP[\s\S]*VIP 7 يوم[\s\S]*تُضاف الأيام إلى نهاية اشتراكه الحالي/);
    const addBtn = page.locator('.wcard:has([data-prizes="main"]) [data-act=add-prize]');
    const vis = (name) => M(page).locator('[name="' + name + '"]').isVisible();
    // ---- VIP 30 days, converted to points for current subscribers
    await addBtn.click(); await M(page).waitFor();
    assert.deepEqual([await vis('points'), await vis('vipDays'), await vis('discountPct'), await vis('giftText')], [true, false, false, false], 'points prize: only the points field');
    const sent = real.calls('POST').length;
    await page.click('.wmodal [data-act=submit]'); await alertIn(page, /اسم الجائزة مطلوب/);
    await M(page).locator('[name=label]').fill('VIP 30 يوماً'); await M(page).locator('[name=type]').selectOption('VIP_DAYS');
    assert.deepEqual([await vis('points'), await vis('vipDays'), await vis('existingVipPolicy'), await vis('vipPlanKey'), await vis('fallbackPoints')], [false, true, true, true, false]);
    assert.equal(await M(page).locator('[name=icon]').inputValue(), '👑', 'the default icon follows the type');
    await page.click('.wmodal [data-act=submit]'); await alertIn(page, /مدة VIP بالأيام/);
    await M(page).locator('[data-chip="vipDays-30"]').click(); assert.equal(await M(page).locator('[name=vipDays]').inputValue(), '30');
    await M(page).locator('[name=existingVipPolicy]').selectOption('CONVERT_TO_POINTS'); assert.equal(await vis('fallbackPoints'), true);
    await page.click('.wmodal [data-act=submit]'); await alertIn(page, /نقاط الاستبدال/);
    await M(page).locator('[name=fallbackPoints]').fill('300'); await M(page).locator('[name=vipPlanKey]').selectOption('vip_pro_monthly');
    await M(page).locator('[name=stockTotal]').fill('10'); await M(page).locator('[name=maxWinners]').fill('10'); await M(page).locator('[name=maxWinsPerUser]').fill('1');
    await M(page).locator('[name=imageUrl]').fill('http://insecure.example/x.png');
    await page.click('.wmodal [data-act=submit]'); await alertIn(page, /https/);
    assert.equal(real.calls('POST').length, sent, 'every refusal above happened before sending');
    await M(page).locator('[name=imageUrl]').fill('https://cdn.example.test/vip.png');
    let t = await toastAfter(page, () => page.click('.wmodal [data-act=submit]')); assert.equal(t.kind, 'success', t.text);
    assert.equal(await M(page).count(), 0, 'the dialog closes once the server accepted it');
    let row = real.rows('wheelPrize').find((p) => p.label === 'VIP 30 يوماً');
    assert.deepEqual({ type: row.type, d: row.vipDays, plan: row.vipPlanKey, pol: row.existingVipPolicy, fb: String(row.fallbackPoints), st: row.stockTotal, mw: row.maxWinners, mpu: row.maxWinsPerUser, w: row.weight, img: row.imageUrl, pts: String(row.points) },
      { type: 'VIP_DAYS', d: 30, plan: 'vip_pro_monthly', pol: 'CONVERT_TO_POINTS', fb: '300', st: 10, mw: 10, mpu: 1, w: 0, img: 'https://cdn.example.test/vip.png', pts: '0' });
    await rowCount(page, '[data-prizes="main"] .wprize-table tbody tr', 6);
    const newRow = page.locator('[data-prizes="main"] .wprize-table tbody tr[data-id="' + row.id + '"]');
    assert.match(await newRow.innerText(), /احتمالها 0%[\s\S]*فاز بها 0/, 'a 0 % prize is shown as not winnable');
    assert.match(await newRow.innerText(), /متبقٍ 10 من 10[\s\S]*0 من 10 فائز · 1 لكل مستخدم/);
    // ---- VIP discount: its own fields; then edit it (the server keeps the type rules)
    await addBtn.click(); await M(page).waitFor();
    await M(page).locator('[name=label]').fill('خصم 50%'); await M(page).locator('[name=type]').selectOption('VIP_DISCOUNT');
    assert.deepEqual([await vis('discountPct'), await vis('rewardValidDays'), await vis('vipDays'), await vis('vipPlanKey')], [true, true, false, true]);
    await M(page).locator('[data-chip="discountPct-50"]').click(); await M(page).locator('[name=rewardValidDays]').fill('14');
    t = await toastAfter(page, () => page.click('.wmodal [data-act=submit]')); assert.equal(t.kind, 'success', t.text);
    row = real.rows('wheelPrize').find((p) => p.label === 'خصم 50%'); assert.deepEqual([row.type, row.discountPct, row.rewardValidDays, row.vipDays], ['VIP_DISCOUNT', 50, 14, null]);
    await rowCount(page, '[data-prizes="main"] .wprize-table tbody tr', 7);
    await page.locator('[data-prizes="main"] tr[data-id="' + row.id + '"] [data-act=edit]').click(); await M(page).waitFor();
    assert.equal(await M(page).locator('[name=discountPct]').inputValue(), '50', 'the editor opens with the saved values');
    await M(page).locator('[name=discountPct]').fill('95');
    await page.click('.wmodal [data-act=submit]'); await alertIn(page, /نسبة الخصم \(1 – 90%\)/);
    await M(page).locator('[name=discountPct]').fill('40');
    t = await toastAfter(page, () => page.click('.wmodal [data-act=submit]')); assert.equal(t.kind, 'success');
    assert.equal(real.rows('wheelPrize').find((p) => p.id === row.id).discountPct, 40);
    // ---- a custom gift needs its description; targeting an unknown user is refused BY THE SERVER, inside the dialog
    await addBtn.click(); await M(page).waitFor();
    await M(page).locator('[name=label]').fill('شارة ذهبية'); await M(page).locator('[name=type]').selectOption('CUSTOM');
    await page.click('.wmodal [data-act=submit]'); await alertIn(page, /وصف الهدية/);
    await M(page).locator('[name=giftText]').fill('شارة ذهبية داخل التطبيق'); await M(page).locator('[name=audience]').selectOption('SELECTED');
    await M(page).locator('[name=targetUsers]').fill(F.users[4].email + '\nnobody@example.test');
    await page.click('.wmodal [data-act=submit]'); await alertIn(page, /مستخدمون غير موجودين: nobody@example\.test/);
    assert.equal(await M(page).locator('[name=giftText]').inputValue(), 'شارة ذهبية داخل التطبيق', 'nothing typed is lost after a refusal');
    await M(page).locator('[name=targetUsers]').fill(F.users[4].email);
    t = await toastAfter(page, () => page.click('.wmodal [data-act=submit]')); assert.equal(t.kind, 'success');
    row = real.rows('wheelPrize').find((p) => p.label === 'شارة ذهبية'); assert.deepEqual([row.type, row.giftText, row.audience, row.targetUserIds], ['CUSTOM', 'شارة ذهبية داخل التطبيق', 'SELECTED', [F.users[4].id]]);
    // ---- toggle: the 70 % prize off -> the server shows the real (proportional) chances and the banner explains it
    const pts = page.locator('[data-prizes="main"] tr[data-id="' + F.prizes.pts.id + '"]');
    t = await toastAfter(page, () => pts.locator('[data-act=toggle]').click()); assert.equal(t.kind, 'success');
    assert.equal(real.rows('wheelPrize').find((p) => p.id === F.prizes.pts.id).isActive, false);
    await page.waitForSelector('[data-prizes="main"] .wwarn'); assert.match(await textOf(page, '[data-prizes="main"] .wwarn'), /30%[\s\S]*وليس 100%/);
    // ---- safe delete: a prize that was won is archived (history and winners kept), a never-won prize is deleted
    await page.locator('[data-prizes="main"] tr[data-id="' + F.prizes.pts.id + '"] [data-act=delete]').click();
    await page.waitForSelector('.wmodal .wmsg'); assert.match(await textOf(page, '.wmodal .wmsg'), /50 نقطة[\s\S]*ستُؤرشف فقط/);
    t = await toastAfter(page, () => page.click('.wmodal [data-v="true"]')); assert.equal(t.kind, 'success'); assert.match(t.text, /أُخفيت وبقي سجلها/);
    const kept = real.rows('wheelPrize').find((p) => p.id === F.prizes.pts.id); assert.ok(kept && kept.deletedAt, 'archived, not removed');
    assert.equal(real.rows('wheelReward').filter((r) => r.prizeId === F.prizes.pts.id).length, 20, 'its 20 winners are untouched');
    const vip30 = real.rows('wheelPrize').find((p) => p.label === 'VIP 30 يوماً');
    await page.locator('[data-prizes="main"] tr[data-id="' + vip30.id + '"] [data-act=delete]').click();
    t = await toastAfter(page, () => page.click('.wmodal [data-v="true"]')); assert.match(t.text, /تم حذف الجائزة/);
    assert.equal(real.rows('wheelPrize').some((p) => p.id === vip30.id), false, 'never won: really deleted');
    await page.check('.wcard:has([data-prizes="main"]) [name=showArchived]');
    await page.waitForFunction((id) => !!document.querySelector('[data-prizes="main"] tr[data-id="' + id + '"]'), F.prizes.pts.id);
    assert.match(await page.locator('[data-prizes="main"] tr[data-id="' + F.prizes.pts.id + '"]').innerText(), /مؤرشفة/);
    await shot(page, 'v17-lucky-prizes');
    assert.deepEqual(errs.filter((e) => !http4xx(e)), []);
  });

  run('4. odds: saved only at exactly 100 %; "equal" splits; the server refuses a table that no longer matches the active prizes', async (s, real, F) => {
    const { page } = s; await openWheels(s, 'main');
    const O = page.locator('[data-odds="main"]'); const ins = O.locator('input[data-id]'); const save = O.locator('[data-act=save-odds]');
    assert.equal(await ins.count(), 5); assert.equal(await O.locator('.wtotal').innerText(), '100.00%'); assert.equal(await save.isEnabled(), true);
    await ins.nth(0).fill('60'); assert.equal(await O.locator('.wtotal').innerText(), '90.00%'); assert.equal(await save.isDisabled(), true);
    assert.match(await O.locator('.wodds-msg').innerText(), /الفرق 10\.00%/);
    await ins.nth(0).fill('69.555'); assert.equal(await save.isDisabled(), true); assert.match(await O.locator('.wodds-msg').innerText(), /برقمين عشريين/);
    await O.locator('[data-act=equal-odds]').click();
    assert.deepEqual(await ins.evaluateAll((n) => n.map((x) => x.value)), ['20', '20', '20', '20', '20']);
    let t = await toastAfter(page, () => save.click()); assert.equal(t.kind, 'success', t.text);
    assert.deepEqual(real.rows('wheelPrize').map((p) => p.weight), [2000, 2000, 2000, 2000, 2000], 'basis points: 20 % each');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-prizes="main"] .wprize-table .wchance')].every((x) => x.textContent === '20%'));
    // meanwhile another admin switches a prize off: the table in this browser is now stale
    await real.T.fake.wheelPrize.update({ where: { id: F.prizes.none.id }, data: { isActive: false } });
    await O.locator('input[data-id]').nth(0).fill('25'); await O.locator('input[data-id="' + F.prizes.none.id + '"]').fill('15');
    t = await toastAfter(page, () => O.locator('[data-act=save-odds]').click()); assert.equal(t.kind, 'err'); assert.match(t.text, /غير مفعّلة أو غير موجودة/);
    assert.deepEqual(real.rows('wheelPrize').map((p) => p.weight), [2000, 2000, 2000, 2000, 2000], 'nothing changed');
    const log = real.rows('adminLog').filter((l) => l.action === 'WHEEL_ODDS_SAVE'); assert.equal(log.length, 1); assert.equal(log[0].actorId, F.owner.id);
  });

  run('5. referral wheel: levels with a preview identical to the server, renewal options, a rule change starts a new epoch, schedule', async (s, real, F) => {
    const { page, errs } = s; await openWheels(s, 'referral'); const f = '#refCfg ';
    const rw = require('../../backend/src/services/referralWheel.service');
    const before = (await rw.getConfig({ fresh: true })).participation;
    const lv = page.locator(f + '.wlevels-table tbody tr');
    assert.equal(await lv.count(), 4);
    assert.deepEqual(await page.locator(f + '.wlevels-table input').evaluateAll((n) => n.map((x) => x.value)), ['3', '1', '5', '1', '10', '3', '20', '5']);
    const preview = () => textOf(page, '#levelsPreview');
    assert.match(await preview(), /من لديه 10 إحالة مؤهلة يحصل على 5 مشاركة، ويحتاج 10 إحالة أخرى ليحصل على 5 مشاركة إضافية/);
    await page.fill(f + '[name=previewRefs]', '25'); assert.match(await preview(), /يحصل على 12 مشاركة، ويحتاج 5 إحالة أخرى ليحصل على 3 مشاركة/, 'cumulative levels, then a new cycle');
    // the preview agrees with the server for the inviter (12 qualified referrals)
    await page.fill(f + '[name=previewRefs]', '12');
    const st = await rw.status(F.inviter.id);
    assert.equal(st.me.spinsAvailable + 2, 5, 'server: 5 participations granted (2 used)'); assert.match(await preview(), /يحصل على 5 مشاركة، ويحتاج 8 إحالة أخرى/);
    await page.uncheck(f + '[name=repeat]'); await page.fill(f + '[name=previewRefs]', '40'); assert.match(await preview(), /يحصل على 10 مشاركة، واكتملت المستويات/);
    await page.check(f + '[name=repeat]');
    // change the rules: remove the last level, 10 -> 2
    await lv.nth(3).locator('[data-act=remove-level]').click(); assert.equal(await lv.count(), 3);
    await lv.nth(2).locator('[data-f=spins]').fill('2');
    await page.uncheck(f + '[name=keepUnusedSpins]'); assert.equal(await page.isEnabled(f + '[name=unusedSpinsValidDays]'), true); await page.fill(f + '[name=unusedSpinsValidDays]', '3');
    assert.equal(await page.locator(f + '[name=showOdds]').count(), 0, 'odds switch removed: odds are admin-only');
    await page.click(f + '[data-act=save-config]');
    await page.waitForSelector('.wmodal .wmsg'); assert.match(await textOf(page, '.wmodal .wmsg'), /ستبدأ قواعد مشاركة جديدة/);
    let t = await toastAfter(page, () => page.click('.wmodal [data-v="true"]')); assert.equal(t.kind, 'success', t.text);
    let cfg = await rw.getConfig({ fresh: true });
    assert.deepEqual(cfg.participation.levels, [{ referrals: 3, spins: 1 }, { referrals: 5, spins: 1 }, { referrals: 10, spins: 2 }]);
    assert.deepEqual([cfg.participation.epoch, cfg.participation.keepUnusedSpins, cfg.participation.unusedSpinsValidDays, cfg.showOdds, cfg.requiredInvites], [before.epoch + 1, false, 3, false, 3]);
    assert.equal(real.rows('wheelSpinCredit').filter((c) => c.userId === F.inviter.id).length, 3, 'participations already granted are kept');
    assert.equal(real.rows('referralInvite').filter((i) => i.referrerId === F.inviter.id).length, 12, 'referral history kept');
    // the server refuses two levels with the same number of referrals (the screen only checks numbers)
    await lv.nth(1).locator('[data-f=referrals]').fill('3'); await page.click(f + '[data-act=save-config]');
    t = await toastAfter(page, () => confirmYes(page)); assert.equal(t.kind, 'err'); assert.match(t.text, /مستويان بنفس عدد الإحالات/);
    assert.equal((await rw.getConfig({ fresh: true })).participation.epoch, before.epoch + 1, 'refused: nothing changed');
    await lv.nth(1).locator('[data-f=referrals]').fill('5');
    // count new referrals only, from a date; schedule weekly; a bad time zone is refused by the server
    await page.check(f + '[name=newOnly]'); await page.fill(f + '[name=countFrom]', '2026-12-08T00:00');
    await page.selectOption(f + '[name=schType]', 'WEEKLY'); await page.selectOption(f + '[name=weekday]', '4'); await page.fill(f + '[name=timeOfDay]', '21:30'); await page.fill(f + '[name=timezone]', 'Mars/Phobos');
    await page.click(f + '[data-act=save-config]');
    t = await toastAfter(page, () => confirmYes(page)); assert.equal(t.kind, 'err'); assert.match(t.text, /المنطقة الزمنية غير صالحة/);
    await page.fill(f + '[name=timezone]', 'Africa/Algiers'); await page.click(f + '[data-act=save-config]');
    t = await toastAfter(page, () => confirmYes(page)); assert.equal(t.kind, 'success', t.text);
    cfg = await rw.getConfig({ fresh: true });
    assert.deepEqual([cfg.participation.countFrom, cfg.participation.epoch, cfg.schedule.type, cfg.schedule.weekday, cfg.schedule.timeOfDay], [iso('2026-12-08T00:00'), before.epoch + 2, 'WEEKLY', 4, '21:30']);
    await page.waitForFunction(() => /الخميس 21:30/.test(document.getElementById('refScheduleLabel').textContent));
    // the wheel cannot run without an active prize (server rule)
    for (const p of real.rows('referralWheelPrize')) await real.T.fake.referralWheelPrize.update({ where: { id: p.id }, data: { isActive: false } }); // eslint-disable-line no-await-in-loop
    t = await toastAfter(page, () => page.click(f + '[data-act=save-config]')); assert.equal(t.kind, 'err'); assert.match(t.text, /أضف جائزة مفعّلة واحدة على الأقل/);
    await shot(page, 'v17-referral');
    assert.deepEqual(errs.filter((e) => !http4xx(e)), []);
  });

  run('6. VIP offers: a preset only fills the editor; the offer becomes a real prize on the chosen wheel, for targeted users', async (s, real, F) => {
    const { page, errs } = s; await openWheels(s, 'offers');
    const offers = page.locator('.wcard', { hasText: 'العروض الحالية' }).locator('tbody tr');
    assert.equal(await offers.count(), 2); assert.match(await offers.nth(0).innerText(), /VIP 7 أيام[\s\S]*عجلة الحظ/);
    await page.selectOption('#wBody [name=offerWheel]', 'referral');
    const posts = real.calls('POST').length;
    await page.click('#wBody [data-preset="VIP_DAYS-30"]'); await M(page).waitFor();
    assert.deepEqual([await M(page).locator('[name=label]').inputValue(), await M(page).locator('[name=type]').inputValue(), await M(page).locator('[name=vipDays]').inputValue(), await M(page).locator('[name=isOffer]').isChecked()],
      ['VIP مجاني 30 يوماً', 'VIP_DAYS', '30', true]);
    await page.click('.wmodal [data-act=cancel]'); assert.equal(await M(page).count(), 0); assert.equal(real.calls('POST').length, posts, 'a preset creates nothing by itself');
    await page.click('#wBody [data-preset="VIP_DAYS-30"]'); await M(page).waitFor();
    await M(page).locator('[name=chancePct]').fill('2.5'); await M(page).locator('[name=stockTotal]').fill('50'); await M(page).locator('[name=endsAt]').fill('2026-12-31T23:59');
    await M(page).locator('[name=audience]').selectOption('SELECTED'); await M(page).locator('[name=targetUsers]').fill(F.users[3].email + ', ' + F.users[4].id);
    const t = await toastAfter(page, () => page.click('.wmodal [data-act=submit]')); assert.equal(t.kind, 'success', t.text);
    const row = real.rows('referralWheelPrize').find((p) => p.label === 'VIP مجاني 30 يوماً');
    assert.deepEqual({ type: row.type, d: row.vipDays, offer: row.isOffer, w: row.weight, st: row.stockTotal, end: new Date(row.endsAt).toISOString(), aud: row.audience, ids: row.targetUserIds.slice().sort() },
      { type: 'VIP_DAYS', d: 30, offer: true, w: 250, st: 50, end: iso('2026-12-31T23:59'), aud: 'SELECTED', ids: [F.users[3].id, F.users[4].id].sort() });
    assert.equal(real.rows('wheelPrize').some((p) => p.label === 'VIP مجاني 30 يوماً'), false, 'only on the chosen wheel');
    await page.waitForFunction(() => [...document.querySelectorAll('.wcard')].some((c) => /العروض الحالية/.test(c.textContent) && c.querySelectorAll('tbody tr').length === 3));
    assert.match(await page.locator('.wcard', { hasText: 'العروض الحالية' }).locator('tr', { hasText: 'VIP مجاني 30 يوماً' }).innerText(), /عجلة الإحالات[\s\S]*2\.5%[\s\S]*متبقٍ 50 من 50[\s\S]*مستخدمون محددون[\s\S]*2 مستخدم/);
    await shot(page, 'v17-offers');
    assert.deepEqual(errs.filter((e) => !http4xx(e)), []);
  });

  run('7. participants: real referral and participation counts; search, filters and pages; «تحكم» opens the user', async (s, real, F) => {
    const { page, errs } = s; await openWheels(s, 'participants');
    const R = page.locator('#wBody .wlist tbody tr'); const info = () => textOf(page, '#wBody .wpage-info');
    assert.equal(await R.count(), 1);
    const c0 = await R.nth(0).locator('td').allInnerTexts(); // user, referrals, participations, spins, last spin, prizes, points, VIP prizes
    assert.match(c0[0], new RegExp(F.inviter.email.replace('.', '\\.')));
    assert.deepEqual([c0[1], c0[2].replace(/\s+/g, ' '), c0[3], c0[5], c0[6], c0[7]], ['12', 'متاحة 3 ممنوحة 5 · مستخدمة 2', '2', '2', '200', '0'], '12 referrals => 5 participations, 2 used');
    await page.selectOption('#wBody [name=pWheel]', 'LUCKY'); await page.waitForFunction(() => /26 سجل/.test((document.querySelector('#wBody .wpage-info') || {}).textContent || ''));
    assert.equal(await info(), 'صفحة 1 من 2 — 26 سجل'); assert.equal(await R.count(), 25);
    await page.click('#wBody [data-act=next]'); await page.waitForFunction(() => /صفحة 2 من 2/.test(document.querySelector('#wBody .wpage-info').textContent)); assert.equal(await R.count(), 1);
    await page.selectOption('#wBody [name=filter]', 'vip'); await page.waitForFunction(() => /— 2 سجل/.test(document.querySelector('#wBody .wpage-info').textContent));
    assert.deepEqual((await R.allInnerTexts()).map((x) => /👑 VIP/.test(x)), [true, true], 'the two VIP winners are VIP now');
    await page.selectOption('#wBody [name=filter]', 'never'); await page.waitForFunction(() => /لا يوجد مشاركون مطابقون/.test(document.querySelector('#wBody .wlist').textContent));
    await page.selectOption('#wBody [name=filter]', ''); await page.fill('#wBody [name=q]', F.users[9].email); await page.press('#wBody [name=q]', 'Enter');
    await page.waitForFunction(() => /— 1 سجل/.test(document.querySelector('#wBody .wpage-info').textContent));
    const q = real.calls('GET', /wheels\/participants/).pop().query; assert.deepEqual([q.wheel, q.q, q.limit], ['LUCKY', F.users[9].email, '25']);
    await R.nth(0).locator('[data-act=control]').click(); await page.waitForSelector('.wtab.on[data-tab="control"]'); await settled(page);
    await page.waitForSelector('[data-grant=SPINS]'); assert.match(await textOf(page, '#ctlOut'), new RegExp(F.users[9].email.replace('.', '\\.')));
    assert.deepEqual(errs, []);
  });

  run('8. winners: status and operation id; filters; corrections need a reason, are recorded and never edit the original result; CSV', async (s, real, F) => {
    const { page, errs } = s; await openWheels(s, 'winners');
    const R = page.locator('#wBody .wwin-table tbody tr'); const info = () => textOf(page, '#wBody .wpage-info');
    assert.equal(await info(), 'صفحة 1 من 2 — 27 سجل', '25 lucky + 2 referral prizes delivered (the "better luck" spin delivers nothing)');
    await page.selectOption('#wBody [name=wType]', 'VIP_DAYS'); await page.waitForFunction(() => /— 2 سجل/.test(document.querySelector('#wBody .wpage-info').textContent));
    assert.match(await R.nth(0).innerText(), /VIP 7 أيام[\s\S]*سُلِّمت[\s\S]*حتى[\s\S]*اشتراك جديد[\s\S]*VIP الآن/);
    // a custom gift: confirm the delivery (reason required)
    await page.selectOption('#wBody [name=wType]', ''); await page.selectOption('#wBody [name=wStatus]', 'PENDING'); await rowCount(page, '#wBody .wwin-table tbody tr', 2);
    const g1 = await R.nth(0).getAttribute('data-id'); const g2 = await R.nth(1).getAttribute('data-id');
    await R.nth(0).locator('[data-act=MARK_DELIVERED]').click(); await M(page).waitFor();
    const posts = real.calls('POST').length;
    await page.click('.wmodal [data-act=submit]'); await alertIn(page, /اكتب سبب العملية/); assert.equal(real.calls('POST').length, posts);
    await M(page).locator('[name=reason]').fill('سُلّمت عبر البريد');
    let t = await toastAfter(page, () => page.click('.wmodal [data-act=submit]')); assert.equal(t.kind, 'success', t.text);
    let r = real.rows('wheelReward').find((x) => x.id === g1); assert.equal(r.status, 'DELIVERED'); assert.ok(r.deliveredAt);
    const log = real.rows('adminLog').find((l) => l.action === 'WHEEL_REWARD_MARK_DELIVERED'); assert.equal(log.actorId, F.owner.id); assert.equal(log.details.reason, 'سُلّمت عبر البريد');
    // the other gift is replaced by 50 points: a CORRECTION reward linked to it; the spin itself is not edited
    await rowCount(page, '#wBody .wwin-table tbody tr', 1);
    const spinBefore = JSON.stringify(real.rows('spinLog').find((x) => x.id === real.rows('wheelReward').find((y) => y.id === g2).spinId));
    const owner2 = real.rows('wheelReward').find((y) => y.id === g2).userId; const pts0 = BigInt(real.rows('user').find((u) => u.id === owner2).points);
    await R.nth(0).locator('[data-act=REPLACE]').click(); await M(page).waitFor();
    await M(page).locator('[name=prizeId]').selectOption(F.prizes.pts.id); await M(page).locator('[name=reason]').fill('الهدية نفدت، عوّضناه بنقاط');
    t = await toastAfter(page, () => page.click('.wmodal [data-act=submit]')); assert.equal(t.kind, 'success', t.text);
    r = real.rows('wheelReward').find((x) => x.id === g2); assert.equal(r.status, 'CANCELLED');
    const fix = real.rows('wheelReward').find((x) => x.correctsId === g2); assert.deepEqual([fix.source, fix.prizeType, String(fix.points), fix.actorId], ['CORRECTION', 'POINTS', '50', F.owner.id]);
    assert.equal(BigInt(real.rows('user').find((u) => u.id === owner2).points), pts0 + 50n, 'the correction delivered the points');
    assert.equal(JSON.stringify(real.rows('spinLog').find((x) => x.id === r.spinId)), spinBefore, 'the original spin result is unchanged');
    // points taken back from one winner (search by e-mail), recorded in the points ledger
    const victim = F.users[5];
    await page.selectOption('#wBody [name=wStatus]', ''); await page.fill('#wBody [name=q]', victim.email); await page.press('#wBody [name=q]', 'Enter');
    await page.waitForFunction(() => /— 1 سجل/.test(document.querySelector('#wBody .wpage-info').textContent));
    const vp0 = BigInt(real.rows('user').find((u) => u.id === victim.id).points);
    await R.nth(0).locator('[data-act=REVOKE_POINTS]').click(); await M(page).waitFor(); await M(page).locator('[name=reason]').fill('لفّة من حساب مكرر');
    t = await toastAfter(page, () => page.click('.wmodal [data-act=submit]')); assert.equal(t.kind, 'success', t.text);
    assert.equal(BigInt(real.rows('user').find((u) => u.id === victim.id).points), vp0 - 50n);
    assert.ok(real.rows('pointLog').some((l) => l.userId === victim.id && l.refType === 'WheelReward' && BigInt(l.delta) === -50n && l.actorId === F.owner.id), 'in the points ledger');
    await page.waitForFunction(() => /أُلغيت/.test(document.querySelector('#wBody .wwin-table tbody tr').textContent));
    // CSV of the current filters, downloaded with the admin token
    await page.fill('#wBody [name=q]', ''); await page.selectOption('#wBody [name=wType]', 'VIP_DAYS');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#wBody [data-act=csv]')]);
    assert.equal(dl.suggestedFilename(), 'tikboz-wheel-winners.csv'); const csv = fs.readFileSync(await dl.path(), 'utf8');
    assert.ok(csv.startsWith('﻿operationId,createdAt,wheel,user'), 'CSV with a BOM so spreadsheets read Arabic');
    assert.equal(csv.trim().split('\n').length - 1, 2, 'only the filtered rows'); const exp = real.calls('GET', /winners\/export\.csv/).pop(); assert.equal(exp.authed, true); assert.equal(exp.query.type, 'VIP_DAYS');
    await shot(page, 'v17-winners');
    assert.deepEqual(errs.filter((e) => !http4xx(e)), []);
  });

  run('9. individual control: open by e-mail; participations / points / VIP / an offer with a reason; a retry after a network cut grants once', async (s, real, F) => {
    const { page, errs } = s; await openWheels(s, 'control');
    const u = F.users[27];
    await page.fill('#ctlFind [name=who]', u.email.toUpperCase()); await page.click('#ctlFind [data-act=find-user]');
    await page.waitForSelector('[data-grant=SPINS]'); await settled(page);
    assert.match(await textOf(page, '#ctlOut'), /ليس مشتركاً في VIP/);
    const kpis = () => page.locator('#ctlOut .wcard').first().locator('.kpi-value').allInnerTexts();
    assert.deepEqual((await kpis()).slice(0, 3), ['0', '0', '0']);
    const form = (k) => page.locator('[data-grant="' + k + '"]');
    // no reason: nothing is sent
    const posts = real.calls('POST').length;
    let t = await toastAfter(page, () => form('SPINS').locator('[data-act=grant]').click()); assert.equal(t.kind, 'err'); assert.match(t.text, /سبب العملية/); assert.equal(real.calls('POST').length, posts);
    // participations in the lucky wheel
    await form('SPINS').locator('[name=wheel]').selectOption('LUCKY'); await form('SPINS').locator('[name=quantity]').fill('2'); await form('SPINS').locator('[name=reason]').fill('تعويض عن عطل');
    await form('SPINS').locator('[data-act=grant]').click(); await page.waitForSelector('.wmodal .wmsg'); assert.match(await textOf(page, '.wmodal .wmsg'), /منح 2 مشاركة في عجلة الحظ/);
    t = await toastAfter(page, () => page.click('.wmodal [data-v="true"]')); assert.equal(t.kind, 'success', t.text);
    const credit = real.rows('wheelSpinCredit').find((c) => c.userId === u.id);
    assert.deepEqual([credit.wheel, credit.quantity, credit.source, credit.reason, credit.actorId], ['LUCKY', 2, 'ADMIN_GRANT', 'تعويض عن عطل', F.owner.id]);
    await page.waitForFunction(() => document.querySelectorAll('#ctlOut .wcard')[0].querySelectorAll('.kpi-value')[1].textContent === '2');
    // points — the answers are lost on the way back (the server already granted them); then the admin presses again
    real.state.dropNext = { prefix: '/admin/wheels/users/', method: 'POST' };
    await form('POINTS').locator('[name=points]').fill('500'); await form('POINTS').locator('[name=reason]').fill('مسابقة التيليغرام');
    await form('POINTS').locator('[data-act=grant]').click();
    t = await toastAfter(page, () => confirmYes(page)); assert.equal(t.kind, 'err', 'the browser saw a network error');
    const cut = real.state.dropNext.hits; real.state.dropNext = null;
    const tries = real.calls('POST', /\/grant$/).slice(-cut);
    assert.ok(cut >= 1 && tries.every((c) => c.body.idempotencyKey === tries[0].body.idempotencyKey), 'every attempt (also a silent browser re-send) carried the same key');
    assert.equal(BigInt(real.rows('user').find((x) => x.id === u.id).points), 500n, 'the server granted once');
    await form('POINTS').locator('[data-act=grant]').click();
    t = await toastAfter(page, () => confirmYes(page)); assert.equal(t.kind, 'success'); assert.match(t.text, /نُفّذت سابقاً ولم تتكرر/);
    assert.equal(BigInt(real.rows('user').find((x) => x.id === u.id).points), 500n, 'the retry did not grant twice');
    assert.equal(real.rows('wheelReward').filter((x) => x.userId === u.id && x.prizeType === 'POINTS').length, 1);
    // VIP 7 days: a real subscription with its dates
    await form('VIP').locator('[name=days]').fill('7'); await form('VIP').locator('[name=planKey]').selectOption('vip_monthly'); await form('VIP').locator('[name=reason]').fill('فائز مسابقة');
    await form('VIP').locator('[data-act=grant]').click(); t = await toastAfter(page, () => confirmYes(page)); assert.equal(t.kind, 'success', t.text);
    const me = real.rows('user').find((x) => x.id === u.id); const days = (new Date(me.vipProUntil) - Date.now()) / 86400000;
    assert.ok(days > 6.9 && days <= 7.01, 'VIP until now + 7 days: ' + days); assert.equal(me.vipPlanKey, 'vip_monthly');
    const sub = real.rows('vipSubscription').find((x) => x.userId === u.id); assert.equal(sub.status, 'ACTIVE'); assert.ok(sub.startsAt && sub.expiresAt);
    await page.waitForFunction(() => /👑 VIP حتى/.test(document.getElementById('ctlOut').textContent));
    // an offer of the lucky wheel, given directly (kind OFFER, counted in its stock)
    await form('PRIZE').locator('[name=wheel]').selectOption('LUCKY');
    await page.waitForFunction((id) => !!document.querySelector('[data-grant="PRIZE"] option[value="' + id + '"]'), F.prizes.disc.id);
    await form('PRIZE').locator('[name=prizeId]').selectOption(F.prizes.disc.id); await form('PRIZE').locator('[name=reason]').fill('عرض ترحيبي');
    await form('PRIZE').locator('[data-act=grant]').click(); t = await toastAfter(page, () => confirmYes(page)); assert.equal(t.kind, 'success', t.text);
    assert.equal(real.calls('POST', /\/grant$/).pop().body.kind, 'OFFER');
    const coupon = real.rows('wheelReward').find((x) => x.userId === u.id && x.prizeType === 'VIP_DISCOUNT'); assert.deepEqual([coupon.status, coupon.isOffer, coupon.discountPct, coupon.source], ['ACTIVE', true, 20, 'ADMIN_GRANT']);
    const acts = real.rows('adminLog').filter((l) => l.target === u.id).map((l) => l.action).sort();
    assert.deepEqual(acts, ['WHEEL_GRANT_OFFER', 'WHEEL_GRANT_POINTS', 'WHEEL_GRANT_SPINS', 'WHEEL_GRANT_VIP'], 'each grant once in the audit log');
    await page.waitForFunction(() => document.querySelectorAll('#ctlOut .wwin-table tbody tr').length === 3);
    await shot(page, 'v17-control');
    assert.deepEqual(errs.filter((e) => !http4xx(e) && !/requestfailed/.test(e)), []);
  });

  run('10a. permissions: an admin without `wheels` does not see the section and nothing is requested', async (s, real) => {
    const { page } = s;
    assert.equal(await page.locator('button.nav-btn[data-page="wheels"]').isHidden(), true);
    assert.equal(await page.locator('button.nav-btn[data-page="users"]').isVisible(), true);
    assert.equal(real.calls('GET', /wheel/).length, 0);
    assert.equal(real.calls('GET', /^\/admin\/me$/).length, 1, 'the panel asked the server for the permissions');
  }, { as: { role: 'ADMIN', adminPermissions: ['users'], name: 'Mod' } });

  run('10b. permissions: with `wheels` only, participations can be granted but points and VIP need their own permission', async (s, real, F) => {
    const { page } = s; await openWheels(s, 'control');
    const u = F.users[28];
    await page.fill('#ctlFind [name=who]', u.id); await page.click('#ctlFind [data-act=find-user]'); await page.waitForSelector('[data-grant=POINTS]'); await settled(page);
    const form = (k) => page.locator('[data-grant="' + k + '"]');
    await form('POINTS').locator('[name=points]').fill('100'); await form('POINTS').locator('[name=reason]').fill('اختبار الصلاحية'); await form('POINTS').locator('[data-act=grant]').click();
    let t = await toastAfter(page, () => confirmYes(page)); assert.equal(t.kind, 'err'); assert.match(t.text, /صلاحية «النقاط»/);
    await form('VIP').locator('[name=reason]').fill('اختبار الصلاحية'); await form('VIP').locator('[data-act=grant]').click();
    t = await toastAfter(page, () => confirmYes(page)); assert.equal(t.kind, 'err'); assert.match(t.text, /صلاحية «VIP»/);
    await form('SPINS').locator('[name=reason]').fill('اختبار الصلاحية'); await form('SPINS').locator('[data-act=grant]').click();
    t = await toastAfter(page, () => confirmYes(page)); assert.equal(t.kind, 'success', t.text);
    assert.equal(BigInt(real.rows('user').find((x) => x.id === u.id).points), 0n); assert.equal(real.rows('wheelSpinCredit').filter((c) => c.userId === u.id).length, 1);
  }, { as: { role: 'ADMIN', adminPermissions: ['wheels'], name: 'Wheels admin' } });

  run('10c. permissions: revoked while the panel is open — the server refuses with a readable message; "retry" works once allowed again', async (s, real, F, auth) => {
    const { page } = s;
    assert.equal(await page.locator('button.nav-btn[data-page="wheels"]').isVisible(), true, 'allowed when the panel loaded');
    await real.T.fake.user.update({ where: { id: auth.user.id }, data: { adminPermissions: ['users'] } });
    await page.click('button.nav-btn[data-page="wheels"]'); await page.waitForSelector('#wBody .wwarn');
    assert.match(await textOf(page, '#wBody .wwarn'), /Missing admin permission: wheels/); assert.equal(await textOf(page, '#wBody button.primary'), 'إعادة المحاولة');
    await real.T.fake.user.update({ where: { id: auth.user.id }, data: { adminPermissions: ['users', 'wheels'] } });
    await page.click('#wBody button.primary'); await settled(page);
    assert.match(await textOf(page, '#wBody'), /عجلة الحظ[\s\S]*عجلة الإحالات/);
  }, { as: { role: 'ADMIN', adminPermissions: ['users', 'wheels'], name: 'Revoked' } });

  run('11. one failing card (an outage) does not break the tab', async (s, real) => {
    const { page } = s; real.state.failNext = { prefix: '/admin/wheels/referral/stats', status: 500, message: 'خطأ داخلي مؤقت' };
    await openWheels(s, 'referral');
    assert.match(await page.locator('.wcard', { hasText: 'إحصاءات عجلة الإحالات' }).innerText(), /خطأ داخلي مؤقت/);
    assert.equal(await page.locator('#refCfg').count(), 1); assert.equal(await prizeRows(page, 'referral').count(), 3);
  });

  run('12. data coming from the API is shown as text, never as HTML (stored XSS)', async (s, real) => {
    const { page } = s;
    for (const name of ['main', 'participants', 'winners']) {
      if (name === 'main') await openWheels(s, 'main'); else await tab(page, name);
      if (name === 'participants') { await page.selectOption('#wBody [name=pWheel]', 'LUCKY'); await page.waitForFunction(() => /26 سجل/.test((document.querySelector('#wBody .wpage-info') || {}).textContent || '')); }
      const r = await page.evaluate(() => ({ evil: document.querySelectorAll('#wheelsRoot img[src="x"], #wheelsRoot [onerror]').length, flag: window.__xss, text: document.getElementById('wheelsRoot').innerText }));
      assert.equal(r.evil, 0, name); assert.equal(r.flag, undefined, name); assert.ok(r.text.includes(real.XSS_NAME), name + ': shown literally');
    }
    await tab(page, 'main');
    await page.click('.wcard:has([data-prizes="main"]) [data-act=add-prize]'); await M(page).waitFor();
    await M(page).locator('[name=label]').fill('<b id="inj">x</b>'); await M(page).locator('[name=points]').fill('5');
    await toastAfter(page, () => page.click('.wmodal [data-act=submit]'));
    await rowCount(page, '[data-prizes="main"] .wprize-table tbody tr', 6);
    const id = real.rows('wheelPrize').find((p) => p.label === '<b id="inj">x</b>').id;
    await page.locator('[data-prizes="main"] tr[data-id="' + id + '"] [data-act=delete]').click(); await page.waitForSelector('.wmodal .wmsg');
    assert.equal(await page.locator('#inj').count(), 0); assert.match(await textOf(page, '.wmodal .wmsg'), /<b id="inj">x<\/b>/); await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.__xss), undefined);
  });

  run('13. leaderboard settings and invites: duplicate ranks / bad period refused; saving them keeps the participation rules; reject needs a reason', async (s, real) => {
    const { page } = s; await openWheels(s, 'board'); const f = '#boardCfg ';
    const rw = require('../../backend/src/services/referralWheel.service');
    const epoch0 = (await rw.getConfig({ fresh: true })).participation.epoch;
    for (let i = 0; i < 2; i += 1) await page.click(f + '[data-act=add-rank]');
    const r = page.locator('.wranks tbody tr'); await r.nth(0).locator('[data-f=points]').fill('5000'); await r.nth(1).locator('[data-f=points]').fill('1000'); await r.nth(1).locator('[data-f=rank]').fill('1');
    let t = await toastAfter(page, () => page.click(f + '[data-act=save-config]')); assert.equal(t.kind, 'err'); assert.match(t.text, /المركز 1 مكرر/);
    await r.nth(1).locator('[data-f=rank]').fill('2'); await page.fill(f + '[name=lbStart]', '2026-12-01T00:00'); await page.fill(f + '[name=lbEnd]', '2026-11-01T00:00');
    t = await toastAfter(page, () => page.click(f + '[data-act=save-config]')); assert.equal(t.kind, 'err'); assert.match(t.text, /نهاية المسابقة يجب أن تكون بعد بدايتها/);
    await page.fill(f + '[name=lbEnd]', '2026-12-31T23:59');
    t = await toastAfter(page, () => page.click(f + '[data-act=save-config]')); assert.equal(t.kind, 'success', t.text);
    const cfg = await rw.getConfig({ fresh: true });
    assert.deepEqual(cfg.rankPrizes.map((x) => [x.rank, x.points]), [[1, '5000'], [2, '1000']]);
    assert.equal(cfg.participation.epoch, epoch0, 'the contest tab sends the rules unchanged: no new epoch');
    await settled(page);
    assert.match(await page.locator('.wcard', { hasText: 'الترتيب الحالي' }).locator('tbody').innerText(), /^1\s+مستخدم 2\s+user2@example\.test\s+12$/);
    // invites: 12 qualified + 2 waiting; a rejection needs a reason
    await tab(page, 'invites'); const R = page.locator('#wBody tbody tr'); assert.equal(await R.count(), 14);
    await page.selectOption('#wBody select[name=status]', 'PENDING'); await page.waitForFunction(() => document.querySelectorAll('#wBody tbody tr').length === 2);
    await page.locator('[data-act=reject]').first().click(); await page.waitForSelector('.wmodal');
    t = await toastAfter(page, () => page.click('.wmodal [data-v="true"]')); assert.equal(t.kind, 'err'); assert.match(t.text, /سبب الرفض مطلوب/);
    const id = await page.locator('[data-act=reject]').first().getAttribute('data-id');
    await page.locator('[data-act=reject]').first().click(); await page.waitForSelector('.wmodal'); await page.fill('.wmodal [name=reason]', 'حساب مشبوه');
    t = await toastAfter(page, () => page.click('.wmodal [data-v="true"]')); assert.equal(t.kind, 'success', t.text);
    const inv = real.rows('referralInvite').find((i) => i.id === id); assert.deepEqual([inv.status, inv.rejectReason], ['REJECTED', 'حساب مشبوه']);
  });

  run('14. spins log: pages, search, date filter, and an authenticated CSV with the same dates', async (s, real) => {
    const { page } = s; await openWheels(s, 'main');
    const card = page.locator('.wcard', { has: page.locator('[data-act=csv]') }).first(); const info = () => card.locator('.wpage-info').innerText();
    assert.equal(await card.locator('tbody tr').count(), 25); assert.equal(await info(), 'صفحة 1 من 2 — 26 سجل');
    await card.locator('[data-act=next]').click(); await page.waitForFunction(() => /صفحة 2 من 2/.test(document.querySelector('.wcard .wpage-info') && [...document.querySelectorAll('.wpage-info')].map((x) => x.textContent).join('|')));
    assert.equal(await card.locator('tbody tr').count(), 1);
    await card.locator('input[name=q]').fill('user12@'); await card.locator('input[name=q]').press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('.wpage-info')].some((x) => /صفحة 1 من 1 — 1 سجل/.test(x.textContent)));
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Algiers' });
    const y = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Algiers' });
    await card.locator('input[name=q]').fill(''); await card.locator('input[name=from]').fill(y); await card.locator('input[name=to]').fill(y); await card.locator('[data-act=search]').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.wpage-info')].some((x) => /— 0 سجل/.test(x.textContent)));
    await card.locator('input[name=from]').fill(today); await card.locator('input[name=to]').fill(today); await card.locator('[data-act=search]').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.wpage-info')].some((x) => /— 26 سجل/.test(x.textContent)));
    const [dl] = await Promise.all([page.waitForEvent('download'), card.locator('[data-act=csv]').click()]);
    assert.equal(dl.suggestedFilename(), 'tikboz-lucky-wheel.csv'); const csv = fs.readFileSync(await dl.path(), 'utf8');
    assert.ok(csv.charCodeAt(0) === 0xFEFF, 'BOM'); assert.equal(csv.trim().split(/\r?\n/).length - 1, 26);
    const exp = real.calls('GET', /main\/export\.csv/).pop(); assert.equal(exp.authed, true); assert.ok(exp.query.from && exp.query.to);
  });

  run('15a. phone 390px: no sideways scrolling in any tab; tables scroll inside their boxes; the prize editor fits', async (s) => {
    const { page, errs } = s;
    await page.tap('#toggleSidebar'); await page.waitForSelector('#sidebar.open'); await page.locator('button.nav-btn[data-page="wheels"]').tap(); await page.waitForSelector('#wheelsRoot .wtab'); await settled(page);
    await page.waitForFunction(() => !document.getElementById('sidebar').classList.contains('open'));
    for (const name of ['overview', 'main', 'referral', 'offers', 'participants', 'winners', 'control', 'board', 'invites']) {
      await page.locator('.wtab[data-tab="' + name + '"]').scrollIntoViewIfNeeded(); await tab(page, name, 'tap');
      if (name === 'control') { await page.fill('#ctlFind [name=who]', 'user2@example.test'); await page.locator('#ctlFind [data-act=find-user]').tap(); await page.waitForSelector('[data-grant=SPINS]'); await settled(page); }
      assert.ok(await overflow(page, PHONE.width) <= 0, name + ' scrolls sideways on a phone (' + await overflow(page, PHONE.width) + 'px)'); await shot(page, 'v17-phone-' + name);
    }
    assert.ok(await page.evaluate(() => { const b = document.querySelector('.wtabs'); return b.scrollWidth > b.clientWidth; }), 'the tab strip scrolls inside itself');
    await tab(page, 'main', 'tap');
    assert.ok(await page.evaluate(() => { const w = document.querySelector('[data-prizes="main"] .table-wrap'); return w.scrollWidth > w.clientWidth; }), 'the prize table scrolls inside its card');
    const add = page.locator('.wcard:has([data-prizes="main"]) [data-act=add-prize]'); await add.scrollIntoViewIfNeeded(); await add.tap(); await M(page).waitFor();
    for (const ty of ['VIP_DAYS', 'VIP_DISCOUNT', 'CUSTOM']) { await M(page).locator('[name=type]').selectOption(ty); const box = await page.locator('.wmodal .modal-card').boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= PHONE.width + 1, ty + ' dialog inside the screen: ' + JSON.stringify(box)); assert.ok(await overflow(page, PHONE.width) <= 0); }
    await shot(page, 'v17-phone-editor');
    await page.locator('.wmodal [data-act=cancel]').tap(); assert.equal(await M(page).count(), 0);
    assert.deepEqual(errs, [], 'no errors on the phone');
  }, { open: { phone: true } });

  it('15b. every page of the panel (not only this section) fits 320 / 360 / 390px phones and a 768px tablet', async (t) => {
    if (!browser) return t.skip(why);
    for (const width of [320, 360, 390, 768]) {
      const real = createReal(); await real.start(); let s;
      try {
        s = await open(real, await real.tokenFor(), { width });
        const pages = await s.page.$$eval('button.nav-btn', (bs) => bs.filter((b) => !b.classList.contains('hidden')).map((b) => b.dataset.page));
        assert.ok(pages.length >= 15 && pages.includes('wheels'), 'the owner sees every section: ' + pages.join(','));
        for (const p of pages) {
          await s.page.evaluate((n) => document.querySelector('button.nav-btn[data-page="' + n + '"]').click(), p);
          if (p === 'wheels') await settled(s.page); else await s.page.waitForTimeout(300);
          const over = await overflow(s.page, width); assert.ok(over <= 0, '«' + p + '» is ' + over + 'px wider than a ' + width + 'px screen');
        }
        for (const name of ['main', 'referral', 'offers', 'participants', 'winners', 'control']) {
          await s.page.evaluate(() => document.querySelector('button.nav-btn[data-page="wheels"]').click()); await settled(s.page);
          await s.page.evaluate((n) => document.querySelector('.wtab[data-tab="' + n + '"]').click(), name); await s.page.waitForSelector('.wtab.on[data-tab="' + name + '"]'); await settled(s.page);
          const over = await overflow(s.page, width); assert.ok(over <= 0, 'wheels/' + name + ' is ' + over + 'px wider than ' + width + 'px');
        }
      } finally { if (s) await s.ctx.close(); await real.close(); }
    }
  });
});
