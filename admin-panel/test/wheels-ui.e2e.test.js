'use strict';
/**
 * Browser tests (real Chromium through Playwright) of «إدارة العجلات والمسابقات» in the REAL, unmodified admin panel
 * (admin-panel/index.html + js/admin.js + js/wheels.js + css), talking to test/mock-api.js — a stand-in that implements the
 * contract of backend/src/controllers/wheelAdmin.controller.js (read the header of mock-api.js for what that does and does
 * not prove). Run from the repository root:
 *     NODE_PATH=$(npm root -g) node --test admin-panel/test/*.test.js
 *
 *  1. overview + tabs                       7. spins log: search, pages, dates, CSV download (authenticated)
 *  2. main wheel settings (dates, plays)    8. data from the API is shown as text (stored XSS)
 *  3. main wheel prizes + probabilities     9. phone 390px: no sideways scrolling, dialogs fit
 *  4. referral wheel + schedule builder    10. permissions: hidden without `wheels`
 *  5. leaderboard contest + rank prizes    11. server refusals / outages are shown, with "retry"
 *  6. invites: filter, reject with a mandatory reason      12. every page of the panel fits 320–768px screens
 * Skipped (never "passed") when Playwright/Chromium is not installed. E2E_SHOTS=<dir> saves screenshots.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { createMock, TOKEN } = require('./mock-api');

function loadPlaywright() {
  const tries = ['playwright'];
  try { tries.push(path.join(require('child_process').execFileSync('npm', ['root', '-g'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(), 'playwright')); } catch (e) { /* no npm */ }
  for (const id of tries) { try { return require(id); } catch (e) { /* next */ } }
  return null;
}
const pw = loadPlaywright();
let browser = null, why = pw ? '' : 'playwright is not installed';
const SHOTS = process.env.E2E_SHOTS || '';
const shot = async (page, name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true }); };
const DESK = { width: 1366, height: 860 }, PHONE = { width: 390, height: 844 };
const ME = { name: 'Owner', role: 'SUPER_ADMIN', email: 'owner@example.test', adminPermissions: [] };
// Dates in these tests are Algiers wall-clock times (UTC+1 all year, no DST) — the browser below runs in that zone.
const iso = local => new Date(local + (local.length === 16 ? ':00' : '') + '+01:00').toISOString();

async function open(mock, { phone = false, me = ME, width = 0 } = {}) {
  const base = await mock.listen();
  const vp = width ? { width, height: 800 } : phone ? PHONE : DESK; const mobile = vp.width < 700;
  const ctx = await browser.newContext(Object.assign({ viewport: vp, locale: 'ar', timezoneId: 'Africa/Algiers', acceptDownloads: true }, mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}));
  await ctx.addInitScript(([t, m]) => { try { localStorage.setItem('tb_access', t); localStorage.setItem('tb_refresh', 'r'); localStorage.setItem('tb_me', JSON.stringify(m)); } catch (e) { /* blocked */ } }, [TOKEN, me]);
  // no network in tests: the panel's CDN scripts and web font are answered locally (Chart.js by a no-op stand-in)
  await ctx.route(u => !u.href.startsWith(base), r => {
    const u = r.request().url();
    if (/chart(\.umd)?(\.min)?\.js/i.test(u)) return r.fulfill({ contentType: 'application/javascript', body: 'window.Chart=function(){this.destroy=function(){};this.update=function(){};};' });
    if (/\.js(\?|$)/.test(u)) return r.fulfill({ contentType: 'application/javascript', body: '' });
    if (/fonts\.googleapis|\.css(\?|$)/.test(u)) return r.fulfill({ contentType: 'text/css', body: '' });
    return r.fulfill({ status: 204, body: '' });
  });
  const page = await ctx.newPage(); const errs = [];
  page.on('console', m => { if (m.type() !== 'error' && m.type() !== 'warning') return; const at = (m.location() || {}).url || ''; if (!/favicon/.test(at)) errs.push(m.type() + ': ' + m.text() + (at ? ' @ ' + at : '')); });
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('requestfailed', r => { if (!/favicon/.test(r.url())) errs.push('requestfailed: ' + r.url()); });
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  return { base, ctx, page, errs };
}
// the visible tab has finished loading: no "جاري التحميل…", the prize editors and the logs are filled
const settled = page => page.waitForFunction(() => {
  const root = document.getElementById('wheelsRoot'); const body = document.getElementById('wBody');
  if (!root || !body || !root.querySelector('.wtab')) return false;
  if (root.querySelector('p.muted')) return false;
  if ([...root.querySelectorAll('.wprizes')].some(n => !n.children.length)) return false;
  if ([...root.querySelectorAll('.wtool')].some(t => t.nextElementSibling && !t.nextElementSibling.children.length)) return false;
  return true;
}, null, { timeout: 10000 });
async function tab(page, name, how = 'click') {
  await page.locator('.wtab[data-tab="' + name + '"]')[how](); await page.waitForSelector('.wtab.on[data-tab="' + name + '"]'); await settled(page);
}
async function openWheels(s, name) {
  await s.page.click('button.nav-btn[data-page="wheels"]'); await s.page.waitForSelector('#wheelsRoot .wtab'); await settled(s.page);
  if (name && name !== 'overview') await tab(s.page, name);
}
const clearToast = page => page.evaluate(() => { const t = document.getElementById('toast'); t.classList.add('hidden'); t.classList.remove('success', 'err'); t.textContent = ''; });
// run `act`, then wait for the toast it raises; returns { text, kind }
async function toastAfter(page, act) {
  await clearToast(page); await act();
  await page.waitForFunction(() => { const t = document.getElementById('toast'); return t && !t.classList.contains('hidden') && t.textContent.trim().length > 0; }, null, { timeout: 8000 });
  return page.evaluate(() => { const t = document.getElementById('toast'); return { text: t.textContent.trim(), kind: t.classList.contains('err') ? 'err' : t.classList.contains('success') ? 'success' : '' }; });
}
const rows = (page, tag) => page.locator('[data-prizes="' + tag + '"] tbody tr');
const rowCount = (page, tag, n) => page.waitForFunction(([t, k]) => document.querySelectorAll('[data-prizes="' + t + '"] tbody tr').length === k, [tag, n]);
const chances = async (page, tag) => (await page.locator('[data-prizes="' + tag + '"] .wchance').allInnerTexts()).slice(0, -1);  // last row = "add"
const overflow = (page, width) => page.evaluate(w => document.documentElement.scrollWidth - w, width);
const textOf = (page, sel) => page.locator(sel).innerText();

describe('admin panel — wheels & contests (real browser)', { concurrency: false }, () => {
  before(async () => { if (!pw) return; try { browser = await pw.chromium.launch(); } catch (e) { why = 'chromium cannot start: ' + String(e.message).split('\n')[0]; } });
  after(async () => { if (browser) await browser.close(); });
  const run = (name, fn, opts) => it(name, async t => {
    if (!browser) return t.skip(why);
    const mock = createMock(opts && opts.mock); let s;
    try { s = await open(mock, opts && opts.open); await fn(s, mock, t); } finally { if (s) await s.ctx.close(); await mock.close(); }
  });

  run('overview: both wheels, their state and the real totals; every tab opens without an error', async (s, mock) => {
    const { page, errs } = s; await openWheels(s);
    assert.equal(await page.locator('.wtab').count(), 5);
    const cards = page.locator('#wBody > .wgrid > .wcard');
    const main = await cards.nth(0).innerText(), ref = await cards.nth(1).innerText();
    assert.match(main, /العجلة الرئيسية/); assert.match(main, /مفتوحة الآن/);
    assert.match(ref, /عجلة الإحالة/); assert.match(ref, /معطّلة/, 'the referral wheel stays off until the admin configures it');
    const sp = mock.state.mainSpins, pts = sp.reduce((a, r) => a + Number(r.points), 0);
    assert.deepEqual(await cards.nth(0).locator('.kpi-value').allInnerTexts(), [String(new Set(sp.map(r => r.userId)).size), String(sp.length), pts.toLocaleString('en-US')], 'participants / spins / points come from the API');
    assert.deepEqual(await cards.nth(1).locator('.kpi-value').allInnerTexts(), ['100', '0', '0', '0']);
    await shot(page, 'wheels-overview-desktop');
    for (const name of ['main', 'referral', 'board', 'invites', 'overview']) await tab(page, name);
    // the "إدارة" shortcut of a card opens its tab
    await cards.nth(1).locator('[data-go="referral"]').click(); await page.waitForSelector('.wtab.on[data-tab="referral"]'); await settled(page);
    assert.deepEqual(errs, [], 'no console / page errors');
    assert.ok(mock.calls().length > 10 && mock.calls().every(c => c.authed), 'every request carried the admin token');
  });

  run('main wheel settings: on/off, plays per period, limits, dates (local time -> ISO); server validation is shown', async (s, mock) => {
    const { page, errs } = s; await openWheels(s, 'main'); const f = '#mainCfg ';
    assert.equal(await page.isChecked(f + '[name=enabled]'), true); assert.equal(await page.inputValue(f + '[name=dailySpinsLimit]'), '1');
    await page.uncheck(f + '[name=enabled]'); await page.fill(f + '[name=dailySpinsLimit]', '3'); await page.fill(f + '[name=periodHours]', '12'); await page.fill(f + '[name=maxTotalSpinsPerUser]', '10');
    await page.fill(f + '[name=startsAt]', '2026-12-10T08:00'); await page.fill(f + '[name=endsAt]', '2026-12-20T20:00');
    let t = await toastAfter(page, () => page.click(f + '[data-act=save-config]')); assert.equal(t.kind, 'success', t.text);
    const put = mock.calls('PUT', /wheels\/main\/config/).pop().body;
    assert.deepEqual({ en: put.enabled, d: put.dailySpinsLimit, p: put.periodHours, m: put.maxTotalSpinsPerUser, x: put.maxExtraSpinsPerDay, c: put.confettiThreshold, s: put.startsAt, e: put.endsAt },
      { en: false, d: 3, p: 12, m: 10, x: 3, c: 250, s: iso('2026-12-10T08:00'), e: iso('2026-12-20T20:00') });
    assert.equal(mock.state.main.startsAt, '2026-12-10T07:00:00.000Z', '08:00 in Algiers is 07:00 UTC');
    assert.equal(await page.inputValue(f + '[name=startsAt]'), '2026-12-10T08:00', 'shown back in local time');
    await tab(page, 'overview');
    const main = await page.locator('#wBody > .wgrid > .wcard').nth(0).innerText();
    assert.match(main, /معطّلة/, 'the overview shows the new state'); assert.match(main, /10\/12\/2026, 08:00/); assert.match(main, /20\/12\/2026, 20:00/);
    // an end before the start: the SERVER message is displayed and nothing changes
    await tab(page, 'main'); assert.equal(await page.inputValue(f + '[name=dailySpinsLimit]'), '3', 'reloaded from the server');
    const before = JSON.stringify(mock.state.main);
    await page.fill(f + '[name=endsAt]', '2026-12-01T08:00');
    t = await toastAfter(page, () => page.click(f + '[data-act=save-config]')); assert.equal(t.kind, 'err'); assert.match(t.text, /نهاية الفعالية يجب أن تكون بعد بدايتها/); assert.equal(JSON.stringify(mock.state.main), before);
    // clearing the dates removes the limits; switching it back on
    await page.fill(f + '[name=startsAt]', ''); await page.fill(f + '[name=endsAt]', ''); await page.check(f + '[name=enabled]');
    t = await toastAfter(page, () => page.click(f + '[data-act=save-config]')); assert.equal(t.kind, 'success');
    assert.deepEqual([mock.state.main.startsAt, mock.state.main.endsAt, mock.state.main.enabled], [null, null, true]);
    assert.deepEqual(errs.filter(e => !/status of 400/.test(e)), []);
  });

  run('main wheel prizes: add, change the odds (the chance % comes from the server), delete / soft-delete, checks in the screen', async (s, mock) => {
    const { page, errs } = s; await openWheels(s, 'main'); const R = rows(page, 'main');
    assert.equal(await R.count(), 3, 'two prizes + the "add" row');
    assert.deepEqual(await chances(page, 'main'), ['75%', '25%']);
    // add
    const add = R.nth(2); await add.locator('[data-f=label]').fill('جائزة كبرى'); await add.locator('[data-f=points]').fill('1000'); await add.locator('[data-f=weight]').fill('100');
    let t = await toastAfter(page, () => add.locator('[data-act=add]').click()); assert.equal(t.kind, 'success', t.text);
    assert.deepEqual(mock.calls('POST', /wheel\/prizes/).pop().body, { label: 'جائزة كبرى', type: 'POINTS', points: '1000', giftText: '', weight: 100, color: '#7c4dff', isActive: true });
    await rowCount(page, 'main', 4);
    assert.deepEqual(await chances(page, 'main'), ['37.5%', '12.5%', '50%'], '75/200, 25/200, 100/200');
    // change a weight -> the shown chance is recomputed by the server
    await R.nth(0).locator('[data-f=weight]').fill('25'); t = await toastAfter(page, () => R.nth(0).locator('[data-act=save]').click()); assert.equal(t.kind, 'success');
    assert.equal(mock.state.mainPrizes[0].weight, 25);
    await page.waitForFunction(() => /16\.67%/.test(document.querySelector('[data-prizes="main"] .wchance').textContent));
    assert.deepEqual(await chances(page, 'main'), ['16.67%', '16.67%', '66.67%']);
    // checks done by the screen: nothing is sent
    const sent = mock.calls().length; const addRow = R.nth(3);
    t = await toastAfter(page, () => addRow.locator('[data-act=add]').click()); assert.equal(t.kind, 'err'); assert.match(t.text, /اسم الجائزة مطلوب/);
    await addRow.locator('[data-f=label]').fill('x'); await addRow.locator('[data-f=weight]').fill('100001');
    t = await toastAfter(page, () => addRow.locator('[data-act=add]').click()); assert.match(t.text, /الوزن يجب أن يكون بين 0 و100000/);
    await addRow.locator('[data-f=weight]').fill('5'); await addRow.locator('[data-f=type]').selectOption('GIFT'); assert.equal(await addRow.locator('[data-f=giftText]').isEnabled(), true);
    t = await toastAfter(page, () => addRow.locator('[data-act=add]').click()); assert.match(t.text, /اكتب نص الهدية/);
    await addRow.locator('[data-f=type]').selectOption('NOTHING');
    assert.equal(await addRow.locator('[data-f=points]').isDisabled(), true, 'a "better luck" slot has no points'); assert.equal(await addRow.locator('[data-f=giftText]').isDisabled(), true);
    assert.equal(mock.calls().length, sent, 'refused by the screen: no request was made');
    // delete asks first; a prize that already won is only deactivated (kept for the history)
    await R.nth(1).locator('[data-act=delete]').click(); await page.waitForSelector('.wmodal'); assert.match(await textOf(page, '.wmodal .wmsg'), /بطاقة هدية/);
    await page.click('.wmodal [data-v="false"]'); assert.equal(await page.locator('.wmodal').count(), 0); assert.equal(mock.state.mainPrizes.length, 3, 'cancel keeps the prize');
    await R.nth(1).locator('[data-act=delete]').click(); await page.waitForSelector('.wmodal');
    t = await toastAfter(page, () => page.click('.wmodal [data-v="true"]')); assert.equal(t.kind, 'success'); assert.match(t.text, /تم حذف الجائزة/); assert.equal(mock.state.mainPrizes.length, 2);
    await rowCount(page, 'main', 3);
    await R.nth(0).locator('[data-act=delete]').click(); await page.waitForSelector('.wmodal');
    t = await toastAfter(page, () => page.click('.wmodal [data-v="true"]')); assert.match(t.text, /عُطّلت الجائزة/);
    assert.equal(mock.state.mainPrizes.length, 2, 'kept for the history'); assert.equal(mock.state.mainPrizes[0].isActive, false);
    await page.waitForFunction(() => { const c = document.querySelector('[data-prizes="main"] tbody tr [name=isActive]'); return c && !c.checked; });
    // the last active prize switched off -> a visible warning
    await R.nth(1).locator('[name=isActive]').uncheck(); await toastAfter(page, () => R.nth(1).locator('[data-act=save]').click());
    await page.waitForSelector('[data-prizes="main"] .wwarn'); assert.match(await textOf(page, '[data-prizes="main"] .wwarn'), /لا توجد جائزة مفعّلة/);
    await shot(page, 'wheels-main-prizes');
    assert.deepEqual(errs, [], 'no unexpected errors');
  });

  run('referral wheel: cannot run without a prize; the schedule builder shows only the fields of the chosen type and saves what the server expects', async (s, mock) => {
    const { page } = s; await openWheels(s, 'referral'); const f = '#refCfg '; const save = () => page.click(f + '[data-act=save-config]');
    const label = () => textOf(page, '#refScheduleLabel');
    assert.equal(await page.inputValue(f + '[name=requiredInvites]'), '100'); assert.equal(await page.isChecked(f + '[name=enabled]'), false);
    const vis = async names => { for (const n of names) assert.equal(await page.locator(f + '[name="' + n + '"]').isVisible(), true, n + ' should be visible'); };
    const hid = async names => { for (const n of names) assert.equal(await page.locator(f + '[name="' + n + '"]').isVisible(), false, n + ' should be hidden'); };
    await hid(['timeOfDay', 'timezone', 'intervalDays', 'anchorAt', 'weekday', 'windowMinutes', 'customAdd']);
    // switching it on without a prize is refused by the server, and the message is shown
    await page.check(f + '[name=enabled]'); let t = await toastAfter(page, save); assert.equal(t.kind, 'err'); assert.match(t.text, /أضف جائزة مفعّلة/); assert.equal(mock.state.ref.enabled, false);
    // a prize of its own (independent of the main wheel)
    const add = rows(page, 'referral').last(); await add.locator('[data-f=label]').fill('ألف نقطة'); await add.locator('[data-f=points]').fill('1000'); await add.locator('[data-f=weight]').fill('10');
    await toastAfter(page, () => add.locator('[data-act=add]').click()); assert.equal(mock.state.refPrizes.length, 1); assert.equal(mock.state.mainPrizes.length, 2, 'the main wheel is untouched');
    assert.ok(mock.calls('POST', /wheels\/referral\/prizes/).length === 1 && mock.calls('POST', /admin\/wheel\/prizes/).length === 0, 'sent to the referral wheel only');
    await rowCount(page, 'referral', 2); assert.deepEqual(await chances(page, 'referral'), ['100%']);
    t = await toastAfter(page, save); assert.equal(t.kind, 'success', t.text); assert.equal(mock.state.ref.enabled, true);
    await page.waitForFunction(() => /متاحة دائماً/.test(document.getElementById('refScheduleLabel').textContent));
    // every N days
    await page.selectOption(f + '[name=schType]', 'EVERY_N_DAYS'); await vis(['intervalDays', 'timeOfDay', 'timezone', 'anchorAt', 'windowMinutes']); await hid(['weekday', 'customAdd']);
    await page.fill(f + '[name=intervalDays]', '3'); await page.fill(f + '[name=timeOfDay]', '21:30'); await page.fill(f + '[name=timezone]', 'Africa/Algiers'); await page.fill(f + '[name=windowMinutes]', '45');
    await page.fill(f + '[name=requiredInvites]', '250'); await page.fill(f + '[name=minCompletedTasks]', '2'); await page.check(f + '[name=blockSameIp]');
    t = await toastAfter(page, save); assert.equal(t.kind, 'success', t.text);
    const body = mock.calls('PUT', /referral\/config/).pop().body;
    assert.deepEqual({ ty: body.schedule.type, n: body.schedule.intervalDays, at: body.schedule.timeOfDay, tz: body.schedule.timezone, w: body.schedule.windowMinutes, r: body.requiredInvites, tasks: body.eligibility.minCompletedTasks, ip: body.eligibility.blockSameIp, dev: body.eligibility.blockSameDevice },
      { ty: 'EVERY_N_DAYS', n: 3, at: '21:30', tz: 'Africa/Algiers', w: 45, r: 250, tasks: 2, ip: true, dev: true });
    await page.waitForFunction(() => /كل 3 أيام 21:30/.test(document.getElementById('refScheduleLabel').textContent));
    // weekly
    await page.selectOption(f + '[name=schType]', 'WEEKLY'); await vis(['weekday', 'timeOfDay']); await hid(['intervalDays', 'anchorAt']); await page.selectOption(f + '[name=weekday]', '4');
    await toastAfter(page, save); assert.equal(mock.state.ref.schedule.weekday, 4); await page.waitForFunction(() => /كل الخميس 21:30/.test(document.getElementById('refScheduleLabel').textContent));
    // wrong values are refused by the server and explained
    const okState = JSON.stringify(mock.state.ref);
    await page.fill(f + '[name=timezone]', 'Mars/Phobos'); t = await toastAfter(page, save); assert.equal(t.kind, 'err'); assert.match(t.text, /المنطقة الزمنية غير صالحة/);
    await page.fill(f + '[name=timezone]', 'Africa/Algiers'); await page.fill(f + '[name=timeOfDay]', '9pm'); t = await toastAfter(page, save); assert.equal(t.kind, 'err'); assert.match(t.text, /HH:MM/);
    await page.fill(f + '[name=timeOfDay]', '21:30'); assert.equal(JSON.stringify(mock.state.ref), okState, 'nothing changed');
    // custom times: at least one is required; the list is editable
    await page.selectOption(f + '[name=schType]', 'CUSTOM'); await hid(['intervalDays', 'weekday', 'timeOfDay']); await vis(['customAdd', 'windowMinutes']);
    t = await toastAfter(page, save); assert.equal(t.kind, 'err'); assert.match(t.text, /موعداً مخصصاً واحداً/);
    t = await toastAfter(page, () => page.click(f + '[data-act=add-time]')); assert.match(t.text, /اختر تاريخًا ووقتًا/, 'an empty date is not added');
    for (const v of ['2026-12-31T22:00', '2026-12-24T20:00', '2026-12-24T20:00']) { await page.fill(f + '[name=customAdd]', v); await page.click(f + '[data-act=add-time]'); }
    assert.equal(await page.locator('.wtag').count(), 2, 'a duplicate is ignored');
    assert.deepEqual(await page.locator('.wtag').evaluateAll(n => n.map(x => x.dataset.iso)), [iso('2026-12-24T20:00'), iso('2026-12-31T22:00')], 'sorted');
    await page.locator('.wtag button').first().click(); assert.equal(await page.locator('.wtag').count(), 1);
    await page.fill(f + '[name=customAdd]', '2026-12-24T20:00'); await page.click(f + '[data-act=add-time]');
    await page.fill(f + '[name=schLabel]', 'كل جمعة مساءً');
    t = await toastAfter(page, save); assert.equal(t.kind, 'success', t.text);
    assert.deepEqual(mock.state.ref.schedule.customTimes, [iso('2026-12-24T20:00'), iso('2026-12-31T22:00')]);
    assert.match(await label(), /ما يراه المستخدم: كل جمعة مساءً/, 'the label typed by the admin is what users see');
    // everything persisted: reopen the tab (rebuilt from the server)
    await tab(page, 'overview'); assert.match(await page.locator('#wBody > .wgrid > .wcard').nth(1).innerText(), /كل جمعة مساءً/);
    await tab(page, 'referral');
    assert.equal(await page.inputValue(f + '[name=schType]'), 'CUSTOM'); assert.equal(await page.inputValue(f + '[name=requiredInvites]'), '250');
    assert.equal(await page.locator('.wtag').count(), 2); assert.equal(await page.isChecked(f + '[name=blockSameIp]'), true); assert.equal(await page.inputValue(f + '[name=windowMinutes]'), '45');
    await shot(page, 'wheels-referral-desktop');
  });

  run('leaderboard contest: size, winners, visibility, period and prizes per rank; duplicate ranks and a bad period are refused', async (s, mock) => {
    const { page } = s; await openWheels(s, 'board'); const f = '#boardCfg '; const save = () => page.click(f + '[data-act=save-config]');
    assert.equal(await page.inputValue(f + '[name=lbSize]'), '10'); assert.equal(await page.inputValue(f + '[name=lbWinners]'), '3'); assert.equal(await page.inputValue(f + '[name=lbVisibility]'), 'ALL');
    for (let i = 0; i < 3; i++) await page.click(f + '[data-act=add-rank]');
    const r = page.locator('.wranks tbody tr'); assert.equal(await r.count(), 3);
    const pts = ['5000', '3000', '1000'];
    for (let i = 0; i < 3; i++) { assert.equal(await r.nth(i).locator('[data-f=rank]').inputValue(), String(i + 1)); await r.nth(i).locator('[data-f=points]').fill(pts[i]); await r.nth(i).locator('[data-f=label]').fill('المركز ' + (i + 1)); }
    await r.nth(1).locator('[data-f=rank]').fill('1');
    let t = await toastAfter(page, save); assert.equal(t.kind, 'err'); assert.match(t.text, /المركز 1 مكرر/); assert.equal(mock.calls('PUT', /referral\/config/).length, 0, 'refused before sending');
    await r.nth(1).locator('[data-f=rank]').fill('2');
    await page.fill(f + '[name=lbSize]', '15'); await page.fill(f + '[name=lbWinners]', '3'); await page.selectOption(f + '[name=lbVisibility]', 'PARTICIPANTS'); await page.uncheck(f + '[name=lbEnabled]');
    await page.fill(f + '[name=lbStart]', '2026-12-01T00:00'); await page.fill(f + '[name=lbEnd]', '2026-11-01T00:00');
    t = await toastAfter(page, save); assert.equal(t.kind, 'err'); assert.match(t.text, /نهاية المسابقة يجب أن تكون بعد بدايتها/);
    await page.fill(f + '[name=lbEnd]', '2026-12-31T23:59');
    t = await toastAfter(page, save); assert.equal(t.kind, 'success', t.text);
    const lb = mock.state.ref.leaderboard;
    assert.deepEqual({ size: lb.size, w: lb.winnersCount, v: lb.visibility, e: lb.enabled, s: lb.periodStart, d: lb.periodEnd }, { size: 15, w: 3, v: 'PARTICIPANTS', e: false, s: iso('2026-12-01T00:00'), d: iso('2026-12-31T23:59') });
    assert.deepEqual(mock.state.ref.rankPrizes.map(x => [x.rank, x.points, x.label]), [[1, '5000', 'المركز 1'], [2, '3000', 'المركز 2'], [3, '1000', 'المركز 3']]);
    assert.deepEqual([mock.state.ref.requiredInvites, mock.state.ref.title, mock.state.ref.schedule.type], [100, 'عجلة الإحالة', 'ALWAYS'], 'the wheel settings sent along by this tab are unchanged');
    // the tab is rebuilt from the server: live ranking (qualified invites only) and the awards
    await settled(page);
    assert.equal(await r.count(), 3); assert.equal(await page.inputValue(f + '[name=lbSize]'), '15'); assert.equal(await page.isChecked(f + '[name=lbEnabled]'), false);
    const live = await page.locator('.wcard', { hasText: 'الترتيب الحالي' }).locator('tbody').innerText();
    const qualified = mock.state.invites.filter(i => i.status === 'QUALIFIED').length;
    assert.match(live, new RegExp('^1\\s+مستخدم 1\\s+user1@example\\.test\\s+' + qualified + '$'), live);
    assert.match(await page.locator('.wcard', { hasText: 'الجوائز الموزَّعة' }).innerText(), /لم تُوزَّع جوائز بعد/);
    await r.nth(2).locator('[data-act=remove-rank]').click(); assert.equal(await r.count(), 2, 'a rank prize can be removed');
  });

  run('invites: filter by status; a rejection needs a reason, is confirmed by the server and removes the button', async (s, mock) => {
    const { page } = s; await openWheels(s, 'invites'); const R = page.locator('#wBody tbody tr');
    assert.equal(await R.count(), 7); assert.match(await textOf(page, '#wBody'), /قديمة/, 'invites made before the update are marked');
    assert.equal(await page.locator('#wBody .badge', { hasText: 'البريد غير مؤكد' }).count(), mock.state.invites.filter(i => !i.referee.emailVerified).length);
    await page.selectOption('#wBody select[name=status]', 'PENDING'); await page.waitForFunction(() => document.querySelectorAll('#wBody tbody tr').length === 2);
    assert.deepEqual(mock.calls('GET', /referral\/invites/).pop().query, { page: '1', pageSize: '25', status: 'PENDING' });
    await page.selectOption('#wBody select[name=status]', ''); await page.waitForFunction(() => document.querySelectorAll('#wBody tbody tr').length === 7);
    const sent = mock.calls('POST').length;
    await page.locator('[data-act=reject]').first().click(); await page.waitForSelector('.wmodal');
    let t = await toastAfter(page, () => page.click('.wmodal [data-v="true"]')); assert.equal(t.kind, 'err'); assert.match(t.text, /سبب الرفض مطلوب/); assert.equal(mock.calls('POST').length, sent, 'no request without a reason');
    const id = await page.locator('[data-act=reject]').first().getAttribute('data-id');
    await page.locator('[data-act=reject]').first().click(); await page.waitForSelector('.wmodal'); await page.fill('.wmodal [name=reason]', 'حساب مشبوه');
    t = await toastAfter(page, () => page.click('.wmodal [data-v="true"]')); assert.equal(t.kind, 'success', t.text);
    assert.deepEqual(mock.calls('POST', /reject/).pop().body, { reason: 'حساب مشبوه' }); assert.equal(mock.state.invites.find(i => i.id === id).status, 'REJECTED');
    await page.waitForFunction(n => document.querySelectorAll('[data-act=reject]').length === n, 6);
    assert.match(await R.nth(0).innerText(), /مرفوضة[\s\S]*حساب مشبوه/, 'status and reason are shown');
    // Escape closes a dialog without doing anything
    await page.locator('[data-act=reject]').first().click(); await page.waitForSelector('.wmodal'); await page.keyboard.press('Escape');
    assert.equal(await page.locator('.wmodal').count(), 0); assert.equal(mock.calls('POST', /reject/).length, 1);
  });

  run('spins log: pages, search, date filter, and an authenticated CSV download with the same dates', async (s, mock) => {
    const { page } = s; await openWheels(s, 'main'); const card = page.locator('.wcard', { has: page.locator('[data-act=csv]') }).first(); const info = () => card.locator('.wpage-info').innerText();
    const all = mock.state.mainSpins.length; assert.equal(all, 60);
    assert.equal(await card.locator('tbody tr').count(), 25); assert.equal(await info(), 'صفحة 1 من 3 — 60 سجل');
    assert.equal(await card.locator('[data-act=prev]').isDisabled(), true);
    await card.locator('[data-act=next]').click(); await page.waitForFunction(() => /صفحة 2 من 3/.test(document.querySelector('.wpage-info').textContent)); assert.equal(await card.locator('tbody tr').count(), 25);
    await card.locator('[data-act=next]').click(); await page.waitForFunction(() => /صفحة 3 من 3/.test(document.querySelector('.wpage-info').textContent));
    assert.equal(await card.locator('tbody tr').count(), 10); assert.equal(await card.locator('[data-act=next]').isDisabled(), true);
    assert.deepEqual(mock.calls('GET', /main\/spins/).map(c => c.query.page), ['1', '2', '3']);
    await card.locator('input[name=q]').fill('مستخدم 12'); await card.locator('input[name=q]').press('Enter'); await page.waitForFunction(() => /صفحة 1 من 1 — 1 سجل/.test(document.querySelector('.wpage-info').textContent));
    assert.equal(await card.locator('tbody tr').count(), 1); assert.match(await card.locator('tbody tr').innerText(), /user12@example\.test/);
    const from = iso('2026-12-01T00:00'), to = iso('2026-12-01T23:59:59.999');
    const inDay = mock.state.mainSpins.filter(r => Date.parse(r.createdAt) >= Date.parse(from) && Date.parse(r.createdAt) <= Date.parse(to)).length;
    assert.ok(inDay > 0 && inDay < all, 'the fixture has spins inside and outside that day');
    await card.locator('input[name=q]').fill(''); await card.locator('input[name=from]').fill('2026-12-01'); await card.locator('input[name=to]').fill('2026-12-01'); await card.locator('[data-act=search]').click();
    await page.waitForFunction(n => document.querySelector('.wpage-info').textContent.endsWith('— ' + n + ' سجل'), inDay);
    const q = mock.calls('GET', /main\/spins/).pop().query; assert.deepEqual([q.from, q.to, q.q, q.page], [from, to, undefined, '1'], 'a whole local day, from the first page');
    const [dl] = await Promise.all([page.waitForEvent('download'), card.locator('[data-act=csv]').click()]);
    assert.equal(dl.suggestedFilename(), 'tikboz-lucky-wheel.csv'); const csv = fs.readFileSync(await dl.path(), 'utf8');
    assert.ok(csv.startsWith('﻿id,userId,name,email,prize,points'), 'CSV with a BOM so spreadsheets read Arabic');
    const exp = mock.calls('GET', /main\/export\.csv/).pop(); assert.equal(exp.authed, true, 'the export is requested with the admin token'); assert.deepEqual([exp.query.from, exp.query.to], [from, to]);
    assert.equal(csv.trim().split('\r\n').length - 1, inDay, 'only the filtered rows are exported');
  });

  run('names coming from the API are shown as text, never as HTML (stored XSS)', async (s, mock) => {
    const { page } = s; await openWheels(s, 'main');
    const r = await page.evaluate(() => ({ imgs: document.querySelectorAll('#wheelsRoot img, #wheelsRoot [onerror]').length, flag: window.__xss, text: document.getElementById('wheelsRoot').innerText }));
    assert.equal(r.imgs, 0); assert.equal(r.flag, undefined); assert.ok(r.text.includes(mock.state.xssName), 'shown literally');
    // and inside a dialog message (prize names are put in the confirmation text)
    const add = rows(page, 'main').last(); await add.locator('[data-f=label]').fill('<b id="inj">x</b>'); await add.locator('[data-f=weight]').fill('1');
    await toastAfter(page, () => add.locator('[data-act=add]').click()); await rowCount(page, 'main', 4);
    await rows(page, 'main').nth(2).locator('[data-act=delete]').click(); await page.waitForSelector('.wmodal');
    assert.equal(await page.locator('#inj').count(), 0); assert.match(await textOf(page, '.wmodal .wmsg'), /<b id="inj">x<\/b>/); await page.keyboard.press('Escape');
    await tab(page, 'board'); await tab(page, 'invites'); assert.equal(await page.evaluate(() => window.__xss), undefined);
  });

  run('phone 390px: no sideways scrolling in any tab; tabs and tables scroll inside their boxes; dialogs fit', async (s, mock) => {
    const { page, errs } = s;
    await page.tap('#toggleSidebar'); await page.waitForSelector('#sidebar.open'); await page.locator('button.nav-btn[data-page="wheels"]').tap(); await page.waitForSelector('#wheelsRoot .wtab'); await settled(page);
    await page.waitForFunction(() => !document.getElementById('sidebar').classList.contains('open'));
    for (const name of ['overview', 'main', 'referral', 'board', 'invites']) {
      await page.locator('.wtab[data-tab="' + name + '"]').scrollIntoViewIfNeeded(); await tab(page, name, 'tap');
      if (name === 'referral') for (const ty of ['EVERY_N_DAYS', 'WEEKLY', 'CUSTOM']) { await page.selectOption('#refCfg [name=schType]', ty); assert.ok(await overflow(page, PHONE.width) <= 0, 'referral/' + ty + ' scrolls sideways (' + await overflow(page, PHONE.width) + 'px)'); }
      if (name === 'board') await page.locator('#boardCfg [data-act=add-rank]').tap();
      assert.ok(await overflow(page, PHONE.width) <= 0, name + ' scrolls sideways on a phone (' + await overflow(page, PHONE.width) + 'px)'); await shot(page, 'wheels-phone-' + name);
    }
    assert.ok(await page.evaluate(() => { const b = document.querySelector('.wtabs'); return b.scrollWidth > b.clientWidth; }), 'the tab strip scrolls inside itself');
    await tab(page, 'main', 'tap');
    assert.ok(await page.evaluate(() => { const w = document.querySelector('[data-prizes="main"] .table-wrap'); return w.scrollWidth > w.clientWidth; }), 'the prize table scrolls inside its card instead of widening the page');
    const del = page.locator('[data-prizes="main"] [data-act=delete]').first(); await del.scrollIntoViewIfNeeded(); await del.tap(); await page.waitForSelector('.wmodal');
    const box = await page.locator('.wmodal .modal-card').boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= PHONE.width + 1, 'dialog inside the screen: ' + JSON.stringify(box)); assert.ok(await overflow(page, PHONE.width) <= 0);
    await page.locator('.wmodal [data-v="false"]').tap(); assert.equal(await page.locator('.wmodal').count(), 0);
    assert.deepEqual(errs, [], 'no errors on the phone');
  }, { open: { phone: true } });

  it('every page of the panel (not only this section) fits 320 / 360 / 390px phones and a 768px tablet', async t => {
    if (!browser) return t.skip(why);
    for (const width of [320, 360, 390, 768]) {
      const mock = createMock(); let s;
      try {
        s = await open(mock, { width });
        const pages = await s.page.$$eval('button.nav-btn', bs => bs.filter(b => !b.classList.contains('hidden')).map(b => b.dataset.page));
        assert.ok(pages.length >= 15 && pages.includes('wheels'), 'the owner sees every section: ' + pages.join(','));
        for (const p of pages) {
          await s.page.evaluate(n => document.querySelector('button.nav-btn[data-page="' + n + '"]').click(), p);
          if (p === 'wheels') await settled(s.page); else await s.page.waitForTimeout(300);
          const over = await overflow(s.page, width); assert.ok(over <= 0, '«' + p + '» is ' + over + 'px wider than a ' + width + 'px screen');
        }
      } finally { if (s) await s.ctx.close(); await mock.close(); }
    }
  });

  run('permissions: an admin without the `wheels` permission does not see the section, and nothing is requested', async (s, mock) => {
    const { page } = s;
    assert.equal(await page.locator('button.nav-btn[data-page="wheels"]').isHidden(), true);
    assert.equal(await page.locator('button.nav-btn[data-page="users"]').isVisible(), true, 'the permissions it has are still shown');
    assert.equal(mock.calls('GET', /wheel/).length, 0);
  }, { open: { me: { name: 'Mod', role: 'ADMIN', email: 'm@example.test', adminPermissions: ['users'] } } });

  run('the server decides: a 403 and an outage become readable messages with "retry"; one failing card does not break the tab', async (s, mock) => {
    const { page } = s; await openWheels(s);
    assert.match(await textOf(page, '#wBody .wwarn'), /لا تملك صلاحية العجلات والمسابقات/); assert.equal(await textOf(page, '#wBody button.primary'), 'إعادة المحاولة');
    mock.state.role = 'SUPER_ADMIN'; await page.click('#wBody button.primary'); await settled(page);
    assert.match(await textOf(page, '#wBody'), /العجلة الرئيسية/);
    mock.state.failNext = { prefix: '/admin/wheels/referral/stats', status: 500, message: 'خطأ داخلي مؤقت' }; await tab(page, 'referral');
    assert.match(await page.locator('.wcard', { hasText: 'إحصاءات عجلة الإحالة' }).innerText(), /خطأ داخلي مؤقت/);
    assert.equal(await page.locator('#refCfg').count(), 1, 'the settings form still works'); assert.equal(await rows(page, 'referral').count(), 1);
  }, { mock: { role: 'MODERATOR' }, open: { me: { name: 'A', role: 'ADMIN', email: 'a@example.test', adminPermissions: ['wheels'] } } });
});
