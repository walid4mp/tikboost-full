/* TIKBOZ Admin — «إدارة العجلات – Wheel Management» (v1.7)
   Two independent wheels — the lucky wheel and the referral wheel — each with its own prizes of every type (free points,
   bonus points, VIP days, VIP discount, VIP upgrade, custom gift, no win), VIP offers, the odds table (exactly 100 %),
   the referral participation levels and renewal rules, participants, winners (corrections are recorded, never edited),
   per-user control (participations / points / VIP / prize / offer, always with a reason), the inviters contest and invites.
   Everything is a thin client of /api/admin/wheels/*: the SERVER enforces authentication, the `wheels` permission
   (+ `points` / `vip` for those grants), validation, odds, stock and the audit log. Nothing here draws or decides a prize.
   Data coming from the API is only ever inserted as text (never as HTML). Loaded after admin.js (uses its api() / toast()). */
(function () {
  'use strict';
  if (typeof api !== 'function' || typeof toast !== 'function') return;

  const PAGE = 25;
  const STATE_L = { DISABLED: ['معطّلة', 'gray'], NOT_STARTED: ['لم تبدأ بعد', 'warn'], ENDED: ['انتهت', 'red'], OPEN: ['مفتوحة الآن', 'green'], CLOSED: ['مغلقة — بانتظار الموعد التالي', 'blue'] };
  const TYPES = ['POINTS', 'BONUS_POINTS', 'VIP_DAYS', 'VIP_DISCOUNT', 'VIP_UPGRADE', 'CUSTOM', 'NOTHING'];
  const TYPE_L = { POINTS: 'نقاط مجانية', BONUS_POINTS: 'نقاط إضافية', VIP_DAYS: 'اشتراك VIP', VIP_DISCOUNT: 'خصم على VIP', VIP_UPGRADE: 'ترقية VIP', CUSTOM: 'هدية مخصصة', GIFT: 'هدية مخصصة', NOTHING: 'لا يوجد فوز' };
  const TYPE_I = { POINTS: '🪙', BONUS_POINTS: '✨', VIP_DAYS: '👑', VIP_DISCOUNT: '🏷️', VIP_UPGRADE: '⏫', CUSTOM: '🎁', GIFT: '🎁', NOTHING: '🍀' };
  const POINT_T = ['POINTS', 'BONUS_POINTS'];
  const VIP_T = ['VIP_DAYS', 'VIP_UPGRADE'];
  const POLICY_L = { ADD_TO_END: 'تُضاف الأيام إلى نهاية اشتراكه الحالي', EXTEND_CURRENT: 'يُمدَّد اشتراكه الحالي نفسه', UPGRADE_PLAN: 'تُرقّى باقته (إن وُجدت أعلى) مع إضافة الأيام', CONVERT_TO_POINTS: 'تُستبدل الجائزة بنقاط' };
  const APPLIED_L = { NEW: 'اشتراك جديد', ADD_TO_END: 'أُضيفت الأيام', EXTEND_CURRENT: 'مُدِّد الاشتراك', UPGRADE_PLAN: 'رُقّيت الباقة', CONVERT_TO_POINTS: 'استُبدلت بنقاط' };
  const AUD_L = { ALL: 'الجميع', VIP: 'مشتركو VIP فقط', NON_VIP: 'غير المشتركين في VIP فقط', SELECTED: 'مستخدمون محددون' };
  const BLOCK_L = { INACTIVE: ['معطّلة', 'gray'], NO_CHANCE: ['احتمالها 0%', 'gray'], NOT_STARTED: ['لم تبدأ فترتها', 'warn'], ENDED: ['انتهت فترتها', 'red'], OUT_OF_STOCK: ['نفدت الكمية', 'red'], MAX_WINNERS: ['اكتمل عدد الفائزين', 'red'] };
  const RST_L = { DELIVERED: ['سُلِّمت', 'green'], ACTIVE: ['فعّالة', 'blue'], RESERVED: ['محجوزة لطلب VIP', 'warn'], USED: ['استُخدمت', 'gray'], EXPIRED: ['انتهت صلاحيتها', 'gray'], PENDING: ['بانتظار التسليم', 'warn'], CONVERTED: ['استُبدلت بنقاط', 'blue'], CANCELLED: ['أُلغيت', 'red'] };
  const WHEEL_L = { LUCKY: '🎡 عجلة الحظ', REFERRAL: '🤝 عجلة الإحالات', ADMIN: '🛠️ منح إداري' };
  const SRC_L = { SPIN: 'لفة', ADMIN_GRANT: 'منح إداري', CORRECTION: 'تصحيح' };
  const CSRC_L = { REFERRAL_LEVEL: 'مستوى إحالات', ADMIN_GRANT: 'منح إداري' };
  const ACT_L = { MARK_DELIVERED: 'تأكيد التسليم', CANCEL: 'إلغاء', REVOKE_POINTS: 'سحب النقاط', REPLACE: 'استبدال' };
  const SCH_L = { ALWAYS: 'متاحة دائماً خلال الفعالية', DAILY: 'يومياً', EVERY_N_DAYS: 'كل عدد من الأيام', WEEKLY: 'أسبوعياً', CUSTOM: 'مواعيد مخصصة' };
  const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const INV_L = { PENDING: ['معلّقة', 'warn'], QUALIFIED: ['مؤهلة', 'green'], REJECTED: ['مرفوضة', 'red'] };
  const ZONES = ['UTC', 'Africa/Algiers', 'Africa/Cairo', 'Africa/Casablanca', 'Africa/Tunis', 'Europe/Paris', 'Europe/London', 'Asia/Riyadh', 'Asia/Dubai', 'Asia/Baghdad', 'America/New_York'];
  // ready-made VIP offers: they only pre-fill the editor, the admin reviews and saves (nothing is created by a click)
  const OFFER_PRESETS = [
    ['VIP مجاني 3 أيام', { type: 'VIP_DAYS', vipDays: 3 }], ['VIP مجاني 7 أيام', { type: 'VIP_DAYS', vipDays: 7 }], ['VIP مجاني 30 يوماً', { type: 'VIP_DAYS', vipDays: 30 }],
    ['خصم 20% على VIP', { type: 'VIP_DISCOUNT', discountPct: 20, rewardValidDays: 30 }], ['خصم 50% على VIP', { type: 'VIP_DISCOUNT', discountPct: 50, rewardValidDays: 14 }],
    ['ترقية VIP مجانية', { type: 'VIP_UPGRADE', vipDays: 7 }],
  ];
  const TABS = [['overview', '📊 نظرة عامة'], ['main', '🎡 عجلة الحظ'], ['referral', '🤝 عجلة الإحالات'], ['offers', '💎 عروض VIP'], ['participants', '👥 المشاركون'],
    ['winners', '🏅 الفائزون'], ['control', '🎛️ تحكم فردي'], ['board', '🏆 المتصدرون'], ['invites', '📨 الدعوات']];
  const S = { tab: 'overview', token: 0, controlUser: '', winnersPreset: null, plans: null, plansAt: 0 };

  // ------------------------------------------------------------------ tiny DOM + format helpers (text only, never HTML)
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const k of Object.keys(attrs)) {
      const v = attrs[k]; if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'on') for (const ev of Object.keys(v)) el.addEventListener(ev, v[ev]);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat(Infinity)) { if (kid == null || kid === false) continue; el.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
    return el;
  }
  const fmt = n => { const x = Number(n); return Number.isFinite(x) ? x.toLocaleString('en-US') : '0'; };
  const fmtDT = iso => { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-GB', { hour12: false }); };
  const pct = n => (Math.round((Number(n) || 0) * 100) / 100).toFixed(2).replace(/\.?0+$/, '') + '%';
  const pad = n => String(n).padStart(2, '0');
  const toLocalInput = iso => { if (!iso) return ''; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const fromLocalInput = v => { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
  const dayStart = v => (v ? new Date(v + 'T00:00:00').toISOString() : '');
  const dayEnd = v => (v ? new Date(v + 'T23:59:59.999').toISOString() : '');
  const intStr = v => String(Math.max(0, Math.floor(Number(v) || 0)));
  const qs = o => { const p = new URLSearchParams(); for (const k of Object.keys(o)) if (o[k] !== '' && o[k] != null) p.set(k, o[k]); const s = p.toString(); return s ? '?' + s : ''; };
  // a fresh idempotency key per admin action (a retry after a network error re-uses it, so nothing is granted twice)
  const uid = () => { let s = ''; try { s = crypto.randomUUID(); } catch (e) { s = Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2); } return s.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40); };

  const kpi = (label, value, id) => h('div', { class: 'kpi' }, h('div', { class: 'kpi-label', text: label }), h('div', { class: 'kpi-value', text: value, id }));
  const badge = (text, kind) => h('span', { class: 'badge ' + (kind || 'gray'), text });
  const stateBadge = s => { const x = STATE_L[s] || [s || '—', 'gray']; return badge(x[0], x[1]); };
  const rBadge = s => { const x = RST_L[s] || [s || '—', 'gray']; return badge(x[0], x[1]); };
  const card = (title, ...kids) => h('div', { class: 'card wcard' }, title ? h('h3', { text: title }) : null, ...kids);
  const hint = text => h('p', { class: 'whint', text });
  const table = (heads, rows, empty, cls) => h('div', { class: 'table-wrap' }, h('table', { class: cls || null }, h('thead', null, h('tr', null, heads.map(x => h('th', { text: x })))),
    h('tbody', null, rows.length ? rows.map(r => (r && r.nodeType ? r : h('tr', null, r.map(c => h('td', null, c))))) : h('tr', null, h('td', { colspan: heads.length, class: 'muted', text: empty || 'لا توجد بيانات بعد' })))));
  const fld = (label, control, note, extra) => h('label', Object.assign({ class: 'wfld' }, extra || {}), h('span', { text: label }), control, note ? h('small', { text: note }) : null);
  const inp = (name, type, value, attrs) => h('input', Object.assign({ name, type, value: value == null ? '' : value }, attrs || {}));
  const chk = (name, checked, label) => h('label', { class: 'wchk' }, h('input', { type: 'checkbox', name, checked: !!checked }), h('span', { text: label }));
  const sel = (name, options, value, attrs) => { const el = h('select', Object.assign({ name }, attrs || {}), options.map(o => h('option', { value: o[0], text: o[1] }))); el.value = value; return el; };
  const q = (root, name) => root.querySelector('[name="' + name + '"]');
  const numOf = (root, name) => { const v = q(root, name).value; return v === '' ? undefined : Number(v); };
  const loading = () => h('p', { class: 'muted', text: 'جاري التحميل…' });
  const warnBox = e => h('p', { class: 'wwarn', text: (e && e.message) || String(e || 'حدث خطأ') });
  const userCell = r => h('div', { class: 'wuser' }, h('b', { text: r.name || r.userName || '—' }), h('small', { dir: 'ltr', text: r.email || r.userEmail || r.userId || '' }));

  function modal(title, body, buttons) {
    return new Promise(resolve => {
      const done = v => { back.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
      const onKey = e => { if (e.key === 'Escape') done(null); };
      const back = h('div', { class: 'modal wmodal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, on: { mousedown: e => { if (e.target === back) done(null); } } },
        h('div', { class: 'modal-card' }, h('button', { class: 'modal-close', type: 'button', 'aria-label': 'إغلاق', on: { click: () => done(null) } }, '✕'), h('h3', { text: title }), body,
          h('div', { class: 'wmodal-act' }, buttons.map(b => h('button', { type: 'button', class: b.cls || '', 'data-v': String(b.value), on: { click: () => done(b.value) } }, b.label)))));
      document.body.appendChild(back); document.addEventListener('keydown', onKey);
      const first = back.querySelector('input,textarea,select'); (first || back.querySelector('.primary,.act') || back).focus();
    });
  }
  const confirmBox = (title, msg, ok, danger) => modal(title, h('p', { class: 'wmsg', text: msg }), [{ label: 'إلغاء', value: false, cls: 'act' }, { label: ok || 'تأكيد', value: true, cls: danger ? 'act danger' : 'primary' }]).then(v => v === true);
  async function askReason(title, label) {
    const input = h('input', { type: 'text', name: 'reason', maxlength: '120', 'aria-label': label, placeholder: label });
    const v = await modal(title, h('div', { class: 'wmsg' }, h('label', { class: 'wfld' }, h('span', { text: label }), input)), [{ label: 'إلغاء', value: null, cls: 'act' }, { label: 'تنفيذ', value: true, cls: 'primary' }]);
    return v === true ? input.value.trim() : null;
  }
  /* A dialog with a form that stays open until the server accepted it: a refusal is shown inside the dialog
     (role=alert) and nothing typed is lost. Resolves with what onSubmit returned, or null when cancelled. */
  function formModal(title, body, { submit = 'حفظ', onSubmit, wide = false, danger = false }) {
    return new Promise(resolve => {
      let busy = false;
      const err = h('p', { class: 'wwarn werr hidden', role: 'alert' });
      const ok = h('button', { type: 'submit', class: danger ? 'act danger' : 'primary', 'data-act': 'submit' }, submit);
      const done = v => { back.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
      const cancel = () => { if (!busy) done(null); };
      const onKey = e => { if (e.key === 'Escape') cancel(); };
      const form = h('form', { class: 'wform', novalidate: true, on: { submit: async e => {
        e.preventDefault(); if (busy) return; busy = true; ok.disabled = true; err.classList.add('hidden');
        try { const v = await onSubmit(); done(v == null ? true : v); } catch (x) { err.textContent = (x && x.message) || 'حدث خطأ'; err.classList.remove('hidden'); if (err.scrollIntoView) err.scrollIntoView({ block: 'nearest' }); } finally { busy = false; ok.disabled = false; }
      } } }, body, err, h('div', { class: 'wmodal-act' }, h('button', { type: 'button', class: 'act', 'data-act': 'cancel', on: { click: cancel } }, 'إلغاء'), ok));
      const back = h('div', { class: 'modal wmodal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title, on: { mousedown: e => { if (e.target === back) cancel(); } } },
        h('div', { class: 'modal-card' }, h('button', { class: 'modal-close', type: 'button', 'aria-label': 'إغلاق', on: { click: cancel } }, '✕'), h('h3', { text: title }), form));
      document.body.appendChild(back); document.addEventListener('keydown', onKey);
      const first = back.querySelector('input:not([type=hidden]):not([type=checkbox]),textarea,select'); (first || ok).focus();
    });
  }
  const fail = e => toast((e && e.message) || 'حدث خطأ', 'err');

  async function downloadCsv(path, name) {
    const res = await fetch(API.base + path, { headers: { Authorization: 'Bearer ' + store.access }, credentials: 'include' });
    if (!res.ok) { let m = 'تعذّر التصدير'; try { m = (await res.json()).message || m; } catch (_) { /* not json */ } throw new Error(m); }
    const url = URL.createObjectURL(await res.blob());
    const a = h('a', { href: url, download: name }); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function pager(total, page, onPage) {
    const pages = Math.max(1, Math.ceil(total / PAGE));
    return h('div', { class: 'table-foot wpager' },
      h('button', { type: 'button', class: 'act', disabled: page <= 1, 'data-act': 'prev', on: { click: () => onPage(page - 1) } }, 'السابق'),
      h('span', { class: 'wpage-info', text: 'صفحة ' + page + ' من ' + pages + ' — ' + fmt(total) + ' سجل' }),
      h('button', { type: 'button', class: 'act', disabled: page >= pages, 'data-act': 'next', on: { click: () => onPage(page + 1) } }, 'التالي'));
  }

  // VIP plans (names for the tables, choices for the editor) — read from the server, never hard-coded here
  async function getPlans(force) {
    if (!force && S.plans && Date.now() - S.plansAt < 60000) return S.plans;
    const r = await api('/admin/wheels/plans'); S.plans = r.plans || []; S.plansAt = Date.now(); return S.plans;
  }
  const planName = key => { const p = (S.plans || []).find(x => x.key === key); return p ? p.name : key; };

  // ------------------------------------------------------------------ what a prize gives, in words
  function prizeValue(p) {
    const t = p.type === 'GIFT' ? 'CUSTOM' : p.type;
    if (POINT_T.includes(t)) return fmt(p.points) + ' نقطة';
    if (t === 'VIP_DAYS') return 'VIP ' + fmt(p.vipDays) + ' يوم' + (p.vipPlanKey ? ' · ' + planName(p.vipPlanKey) : '');
    if (t === 'VIP_UPGRADE') return 'ترقية ' + (p.vipPlanKey ? 'إلى ' + planName(p.vipPlanKey) : 'إلى الباقة الأعلى التالية') + ' · ' + fmt(p.vipDays) + ' يوم';
    if (t === 'VIP_DISCOUNT') return 'خصم ' + fmt(p.discountPct) + '%' + (p.vipPlanKey ? ' على ' + planName(p.vipPlanKey) : ' على أي باقة') + ' · صالح ' + fmt(p.rewardValidDays || 30) + ' يوماً';
    if (t === 'CUSTOM') return p.giftText || p.description || 'هدية';
    return '—';
  }
  function rewardValue(r) {
    if (POINT_T.includes(r.type)) return fmt(r.points) + ' نقطة';
    if (VIP_T.includes(r.type)) return 'VIP ' + fmt(r.vipDays) + ' يوم' + (r.vipPlanKey ? ' · ' + planName(r.vipPlanKey) : '') + (r.status === 'CONVERTED' ? ' ← ' + fmt(r.points) + ' نقطة' : '');
    if (r.type === 'VIP_DISCOUNT') return 'خصم ' + fmt(r.discountPct) + '%' + (r.vipPlanKey ? ' · ' + planName(r.vipPlanKey) : '');
    if (r.type === 'CUSTOM') return r.giftText || r.label || 'هدية';
    return '—';
  }
  // the corrections the server accepts for a reward in its current state (the server re-checks every one)
  function rewardActions(r) {
    const out = [];
    if (r.type === 'CUSTOM' && r.status === 'PENDING') out.push('MARK_DELIVERED');
    if ((r.type === 'VIP_DISCOUNT' && r.status === 'ACTIVE') || (r.type === 'CUSTOM' && r.status === 'PENDING')) out.push('CANCEL');
    if (POINT_T.includes(r.type) && r.status === 'DELIVERED') out.push('REVOKE_POINTS');
    if ((POINT_T.includes(r.type) && r.status === 'DELIVERED') || ['ACTIVE', 'PENDING'].includes(r.status)) out.push('REPLACE');
    return out;
  }

  // ------------------------------------------------------------------ prize editor (both wheels, every prize type)
  async function prizeEditor(wheel, p, preset) {
    let plans = [];
    try { plans = await getPlans(); } catch (e) { toast('تعذّر تحميل باقات VIP: ' + ((e && e.message) || ''), 'err'); }
    const d = Object.assign({ type: 'POINTS', color: '#7C3AED', isActive: true, chancePct: 0, audience: 'ALL', existingVipPolicy: 'ADD_TO_END' }, preset || {}, p || {});
    const t0 = d.type === 'GIFT' ? 'CUSTOM' : d.type;
    const type = sel('type', TYPES.map(t => [t, TYPE_I[t] + ' ' + TYPE_L[t]]), t0, { 'aria-label': 'نوع الجائزة' });
    const only = (types, ...kids) => h('div', { class: 'wonly', 'data-types': types }, ...kids);
    const chips = (input, values, unit) => h('div', { class: 'wchips' }, values.map(v => h('button', { type: 'button', class: 'wchip', 'data-chip': input.name + '-' + v, on: { click: () => { input.value = String(v); } } }, fmt(v) + unit)));
    const vipDays = inp('vipDays', 'number', d.vipDays, { min: '1', max: '3650', step: '1' });
    const discount = inp('discountPct', 'number', d.discountPct, { min: '1', max: '90', step: '1' });
    const planSel = sel('vipPlanKey', [['', '— تلقائي —']].concat(plans.map(x => [x.key, x.name + ' (' + fmt(x.durationDays) + ' يوم)'])), d.vipPlanKey && plans.some(x => x.key === d.vipPlanKey) ? d.vipPlanKey : '');
    const planLabel = h('span'), planNote = h('small');
    const policy = sel('existingVipPolicy', Object.keys(POLICY_L).map(k => [k, POLICY_L[k]]), d.existingVipPolicy || 'ADD_TO_END');
    const fallback = fld('نقاط الاستبدال', inp('fallbackPoints', 'number', d.fallbackPoints, { min: '1', step: '1' }), 'تُمنح بدل الجائزة لمشترك VIP حالي');
    const audience = sel('audience', Object.keys(AUD_L).map(k => [k, AUD_L[k]]), d.audience || 'ALL');
    const targets = fld('المستخدمون المستهدفون', h('textarea', { name: 'targetUsers', rows: '3', dir: 'ltr', placeholder: 'معرّف أو بريد في كل سطر', value: (d.targetUserIds || []).join('\n') }), 'العرض لا يظهر ولا يُربح إلا لهؤلاء', { class: 'wfld wide' });
    const usage = p && p.id ? hint('وُزّعت ' + fmt(p.stockUsed) + (p.stockTotal == null ? '' : ' من ' + fmt(p.stockTotal)) + ' · عدد الفائزين ' + fmt(p.winnersCount) + ' · مرات الظهور في اللفات ' + fmt(p.timesDrawn || 0)) : null;
    const body = h('div', { class: 'weditor' },
      usage,
      h('div', { class: 'grid-3 wgr' },
        fld('اسم الجائزة', inp('label', 'text', d.label, { maxlength: '80' })),
        fld('النوع', type),
        fld('احتمال الفوز %', inp('chancePct', 'number', d.chancePct, { min: '0', max: '100', step: '0.01' }), 'مجموع الجوائز المفعّلة يجب أن يساوي 100% (راجع «جدول الاحتمالات»)')),
      only('POINTS BONUS_POINTS', h('div', { class: 'grid-3 wgr' }, fld('عدد النقاط', inp('points', 'number', d.points && String(d.points) !== '0' ? d.points : '', { min: '1', step: '1' }), 'تُضاف إلى رصيد الفائز فوراً وتُسجَّل في سجل النقاط'))),
      only('VIP_DAYS VIP_UPGRADE', h('div', { class: 'grid-3 wgr' },
        h('label', { class: 'wfld' }, h('span', { text: 'مدة VIP (أيام)' }), vipDays, chips(vipDays, [1, 3, 7, 15, 30], ' يوم')),
        h('label', { class: 'wfld' }, h('span', { text: 'إذا كان الفائز مشتركاً في VIP حالياً' }), policy, h('small', { text: 'اشتراك حقيقي بتاريخ بداية ونهاية، بلا تكرار' })),
        fallback)),
      only('VIP_DAYS VIP_UPGRADE VIP_DISCOUNT', h('div', { class: 'grid-3 wgr' }, h('label', { class: 'wfld' }, planLabel, planSel, planNote))),
      only('VIP_DISCOUNT', h('div', { class: 'grid-3 wgr' }, h('label', { class: 'wfld' }, h('span', { text: 'نسبة الخصم %' }), discount, chips(discount, [10, 20, 30, 50], '%')))),
      only('VIP_DISCOUNT CUSTOM', h('div', { class: 'grid-3 wgr' }, fld('صلاحية الجائزة بعد الفوز (أيام)', inp('rewardValidDays', 'number', d.rewardValidDays, { min: '1', max: '365', step: '1' }), 'فارغ = 30 يوماً للخصم، وبلا انتهاء للهدية'))),
      only('VIP_DISCOUNT', hint('في نسخة Google Play يُستخدم الخصم عبر منتج Play مخفّض تربطه بالباقة من «إدارة VIP» (منتجات Play المخفّضة)؛ وفي الويب يُطبَّق على طلب الاشتراك ويُستهلك مرة واحدة عند اعتماده.')),
      only('CUSTOM', h('div', { class: 'grid-3 wgr' }, fld('وصف الهدية (يراه الفائز)', inp('giftText', 'text', d.giftText, { maxlength: '200' }), 'ميزة داخل التطبيق فقط (لا نقود، لا بطاقات هدايا، لا عملات — سياسة Google Play). تظهر في «الفائزون» بحالة «بانتظار التسليم» حتى تؤكد تفعيلها'))),
      only('NOTHING', hint('خانة «حظ أوفر»: تظهر على العجلة ولا تمنح شيئاً.')),
      h('h4', { text: 'المظهر' }),
      h('div', { class: 'grid-3 wgr' },
        fld('وصف قصير (اختياري)', inp('description', 'text', d.description, { maxlength: '300' })),
        fld('أيقونة (رمز تعبيري)', inp('icon', 'text', d.icon || TYPE_I[t0], { maxlength: '8' })),
        fld('رابط صورة (https، اختياري)', inp('imageUrl', 'url', d.imageUrl, { maxlength: '500', dir: 'ltr', placeholder: 'https://' })),
        fld('لون الخانة', inp('color', 'color', d.color || '#7C3AED')),
        fld('الترتيب على العجلة', inp('sortOrder', 'number', d.sortOrder || 0, { step: '1' }))),
      h('h4', { text: 'الكمية والفترة والفئة' }),
      h('div', { class: 'grid-3 wgr' },
        fld('الكمية المتاحة', inp('stockTotal', 'number', d.stockTotal, { min: '0', step: '1' }), 'فارغ = غير محدودة'),
        fld('أقصى عدد للفائزين', inp('maxWinners', 'number', d.maxWinners, { min: '0', step: '1' }), 'فارغ = بلا حد'),
        fld('أقصى مرات فوز للمستخدم الواحد', inp('maxWinsPerUser', 'number', d.maxWinsPerUser, { min: '1', step: '1' }), 'فارغ = بلا حد'),
        fld('متاحة من (اختياري)', inp('startsAt', 'datetime-local', toLocalInput(d.startsAt)), 'بتوقيت جهازك'),
        fld('متاحة حتى (اختياري)', inp('endsAt', 'datetime-local', toLocalInput(d.endsAt)), 'بتوقيت جهازك'),
        fld('الفئة المؤهلة', audience)),
      hint('الكمية وعدد الفائزين يُعدّان من لحظة تحديد الحد؛ الجائزة التي تبلغ حدّها تخرج من العجلة تلقائياً.'),
      targets,
      h('div', { class: 'wchecks' }, chk('isOffer', d.isOffer, 'عرض VIP (يظهر في قسم «عروض VIP»)'), chk('isActive', d.isActive !== false, 'مفعّلة')),
      hint('الجائزة غير المتاحة (نفدت، انتهت فترتها، ليست لفئته) تخرج من السحب ويُعاد توزيع الاحتمال على البقية؛ لا تظهر نتيجة لا يمكن تسليمها.'));
    const sync = () => {
      const t = type.value;
      const ic = q(body, 'icon'); if (ic && (!ic.value || Object.values(TYPE_I).includes(ic.value))) ic.value = TYPE_I[t];
      body.querySelectorAll('.wonly[data-types]').forEach(n => n.classList.toggle('hidden', !n.dataset.types.split(' ').includes(t)));
      planLabel.textContent = t === 'VIP_UPGRADE' ? 'الباقة المستهدفة' : t === 'VIP_DISCOUNT' ? 'الخصم على باقة' : 'الباقة';
      planNote.textContent = t === 'VIP_UPGRADE' ? 'تلقائي = الباقة الأعلى التالية لباقة الفائز' : t === 'VIP_DISCOUNT' ? 'تلقائي = يصلح لأي باقة' : 'تلقائي = باقة الفائز الحالية أو الأدنى';
      fallback.classList.toggle('hidden', policy.value !== 'CONVERT_TO_POINTS');
      targets.classList.toggle('hidden', audience.value !== 'SELECTED');
    };
    type.addEventListener('change', sync); policy.addEventListener('change', sync); audience.addEventListener('change', sync); sync();
    const val = n => { const el = q(body, n); return el ? String(el.value).trim() : ''; };
    const nul = n => { const v = val(n); return v === '' ? null : Number(v); };
    const read = () => {
      const t = type.value;
      const o = {
        label: val('label'), type: t, description: val('description') || null, icon: val('icon') || null, imageUrl: val('imageUrl') || null, color: val('color'),
        chancePct: val('chancePct') === '' ? 0 : Number(val('chancePct')), stockTotal: nul('stockTotal'), maxWinners: nul('maxWinners'), maxWinsPerUser: nul('maxWinsPerUser'),
        startsAt: fromLocalInput(val('startsAt')), endsAt: fromLocalInput(val('endsAt')), audience: audience.value, isOffer: q(body, 'isOffer').checked, isActive: q(body, 'isActive').checked,
        sortOrder: nul('sortOrder') || 0,
        points: POINT_T.includes(t) ? val('points') : null,
        vipDays: VIP_T.includes(t) ? nul('vipDays') : null,
        vipPlanKey: VIP_T.includes(t) || t === 'VIP_DISCOUNT' ? (planSel.value || null) : null,
        existingVipPolicy: VIP_T.includes(t) ? policy.value : null,
        fallbackPoints: VIP_T.includes(t) && policy.value === 'CONVERT_TO_POINTS' ? val('fallbackPoints') : null,
        discountPct: t === 'VIP_DISCOUNT' ? nul('discountPct') : null,
        rewardValidDays: t === 'VIP_DISCOUNT' || t === 'CUSTOM' ? nul('rewardValidDays') : null,
        giftText: t === 'CUSTOM' ? (val('giftText') || null) : null,
      };
      if (o.audience === 'SELECTED') o.targetUsers = q(body, 'targetUsers').value.split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
      return o;
    };
    // the same checks as the server (which stays the authority), so a typo is explained before anything is sent
    const check = o => {
      const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
      if (!o.label) throw new Error('اسم الجائزة مطلوب.');
      if (!(o.chancePct >= 0 && o.chancePct <= 100) || Math.abs(Math.round(o.chancePct * 100) - o.chancePct * 100) > 1e-6) throw new Error('احتمالية الفوز بين 0 و100% وبرقمين عشريين كحد أقصى.');
      if (POINT_T.includes(o.type) && !(/^\d+$/.test(o.points || '') && Number(o.points) > 0)) throw new Error('حدّد عدد النقاط (أكبر من صفر).');
      if (VIP_T.includes(o.type) && !intIn(o.vipDays, 1, 3650)) throw new Error('حدّد مدة VIP بالأيام (1 – 3650).');
      if (o.existingVipPolicy === 'CONVERT_TO_POINTS' && !(/^\d+$/.test(o.fallbackPoints || '') && Number(o.fallbackPoints) > 0)) throw new Error('حدّد نقاط الاستبدال عند اختيار «تُستبدل الجائزة بنقاط».');
      if (o.type === 'VIP_DISCOUNT' && !intIn(o.discountPct, 1, 90)) throw new Error('حدّد نسبة الخصم (1 – 90%).');
      if (o.type === 'CUSTOM' && !o.giftText && !o.description) throw new Error('اكتب وصف الهدية المخصصة.');
      if (o.imageUrl && !/^https:\/\/\S+$/i.test(o.imageUrl)) throw new Error('رابط الصورة يجب أن يبدأ بـ https://');
      if (o.startsAt && o.endsAt && Date.parse(o.endsAt) <= Date.parse(o.startsAt)) throw new Error('تاريخ النهاية يجب أن يكون بعد البداية.');
      if (o.audience === 'SELECTED' && !(o.targetUsers || []).length) throw new Error('حدّد مستخدماً واحداً على الأقل (معرّف أو بريد).');
    };
    const path = '/admin/wheels/' + wheel + '/prizes';
    return formModal(p && p.id ? 'تعديل جائزة — ' + (p.label || '') : (d.isOffer ? 'عرض VIP جديد' : 'جائزة جديدة') + ' — ' + (wheel === 'referral' ? 'عجلة الإحالات' : 'عجلة الحظ'), body, {
      wide: true, submit: p && p.id ? 'حفظ التعديلات' : 'إضافة',
      onSubmit: async () => {
        const o = read(); check(o);
        const r = p && p.id ? await api(path + '/' + encodeURIComponent(p.id), { method: 'PUT', body: o }) : await api(path, { method: 'POST', body: o });
        return r.item || true;
      },
    });
  }

  // ------------------------------------------------------------------ prizes table + odds (shared by both wheels and the offers tab)
  function prizeRows(items, reload, showWheel) {
    return items.map(p => {
      const w = p.wheelKey;
      const status = p.deletedAt ? badge('مؤرشفة', 'gray') : !p.isActive ? badge('معطّلة', 'gray') : p.blockedReason ? badge((BLOCK_L[p.blockedReason] || [p.blockedReason])[0], (BLOCK_L[p.blockedReason] || [0, 'warn'])[1]) : badge('متاحة', 'green');
      const thumb = p.imageUrl && /^https:\/\//i.test(p.imageUrl) ? h('img', { class: 'wthumb', src: p.imageUrl, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : h('span', { class: 'wicon', text: p.icon || TYPE_I[p.type] || '🎁' });
      const actions = p.deletedAt ? '' : h('div', { class: 'wact' },
        h('button', { type: 'button', class: 'act', 'data-act': 'edit', on: { click: async () => { if (await prizeEditor(w, p)) { toast('تم حفظ الجائزة', 'success'); reload(); } } } }, 'تعديل'),
        h('button', { type: 'button', class: 'act ' + (p.isActive ? 'warn' : 'success'), 'data-act': 'toggle', on: { click: async () => {
          try { await api('/admin/wheels/' + w + '/prizes/' + encodeURIComponent(p.id) + '/toggle', { method: 'POST', body: { isActive: !p.isActive } }); toast(p.isActive ? 'عُطّلت الجائزة' : 'فُعّلت الجائزة', 'success'); reload(); } catch (e) { fail(e); }
        } } }, p.isActive ? 'تعطيل' : 'تفعيل'),
        h('button', { type: 'button', class: 'act danger', 'data-act': 'delete', on: { click: async () => {
          if (!(await confirmBox('حذف جائزة', 'سيتم حذف «' + p.label + '». إن كانت قد ظهرت في نتائج سابقة فستُؤرشف فقط: تختفي من العجلة ويبقى سجلها وفائزوها كما هم.', 'حذف', true))) return;
          try { const r = await api('/admin/wheels/' + w + '/prizes/' + encodeURIComponent(p.id), { method: 'DELETE' }); toast(r && r.archived ? (r.message || 'أُرشفت الجائزة') : 'تم حذف الجائزة', 'success'); reload(); } catch (e) { fail(e); }
        } } }, 'حذف'));
      const cells = [
        h('div', { class: 'wprize-cell' }, h('span', { class: 'wswatch', style: 'background:' + (/^#[0-9a-f]{6}$/i.test(p.color || '') ? p.color : '#777') }), thumb,
          h('div', { class: 'wuser' }, h('b', { text: p.label }), p.description ? h('small', { text: p.description }) : null, p.isOffer ? badge('💎 عرض VIP', 'warn') : null)),
        h('div', { class: 'wuser' }, h('span', { text: (TYPE_I[p.type] || '') + ' ' + (TYPE_L[p.type] || p.type) }), h('small', { text: prizeValue(p) }),
          VIP_T.includes(p.type) ? h('small', { text: 'للمشترك الحالي: ' + (POLICY_L[p.existingVipPolicy] || POLICY_L.ADD_TO_END) + (p.existingVipPolicy === 'CONVERT_TO_POINTS' ? ' (' + fmt(p.fallbackPoints) + ' نقطة)' : '') }) : null),
        h('div', { class: 'wuser' }, h('b', { class: 'wchance', text: pct(p.chancePct) }), p.isActive && !p.deletedAt && Math.abs((p.effectivePct || 0) - (p.chancePct || 0)) >= 0.01 ? h('small', { text: 'فعلياً الآن ' + pct(p.effectivePct) }) : null),
        h('div', { class: 'wuser' }, h('span', { text: p.stockTotal == null ? 'كمية غير محدودة' : 'متبقٍ ' + fmt(p.stockLeft) + ' من ' + fmt(p.stockTotal) }),
          h('small', { text: (p.maxWinners == null ? 'عدد الفائزين بلا حد' : fmt(p.winnersCount) + ' من ' + fmt(p.maxWinners) + ' فائز') + (p.maxWinsPerUser ? ' · ' + fmt(p.maxWinsPerUser) + ' لكل مستخدم' : '') })),
        h('div', { class: 'wuser' }, h('span', { text: p.startsAt || p.endsAt ? (p.startsAt ? 'من ' + fmtDT(p.startsAt) : '') + (p.endsAt ? ' حتى ' + fmtDT(p.endsAt) : '') : 'دائماً' }),
          h('small', { text: AUD_L[p.audience] || p.audience }), p.audience === 'SELECTED' ? h('small', { text: fmt((p.targetUserIds || []).length) + ' مستخدم' }) : null),
        h('div', { class: 'wuser' }, status, h('small', { text: 'فاز بها ' + fmt(p.wins || 0) })),
        actions,
      ];
      if (showWheel) cells.splice(1, 0, w === 'referral' ? 'عجلة الإحالات' : 'عجلة الحظ');
      return h('tr', { 'data-id': p.id }, cells.map(c => h('td', null, c)));
    });
  }
  const PRIZE_HEADS = ['الجائزة', 'النوع والقيمة', 'الاحتمال', 'الكمية / الفائزون', 'الفترة والفئة', 'الحالة', ''];

  function oddsEditor(wheel, items, reload) {
    const act = items.filter(p => p.isActive && !p.deletedAt);
    if (!act.length) return h('div', { class: 'wodds' }, h('h4', { text: 'جدول الاحتمالات' }), hint('لا توجد جوائز مفعّلة بعد.'));
    const ins = act.map(p => h('input', { type: 'number', min: '0', max: '100', step: '0.01', value: (Math.round((Number(p.chancePct) || 0) * 100) / 100).toString(), 'data-id': p.id, 'aria-label': 'احتمال ' + p.label }));
    const total = h('b', { class: 'wtotal', 'data-total': '' }); const msg = h('small', { class: 'wodds-msg' });
    const save = h('button', { type: 'button', class: 'primary', 'data-act': 'save-odds' }, 'حفظ الاحتمالات');
    const bp = v => { const n = Number(v); if (v === '' || !Number.isFinite(n) || n < 0 || n > 100) return null; const b = Math.round(n * 100); return Math.abs(b - n * 100) > 1e-6 ? null : b; };
    const recalc = () => {
      let t = 0; let bad = false;
      ins.forEach(i => { const b = bp(i.value); i.classList.toggle('bad', b == null); if (b == null) bad = true; else t += b; });
      const ok = !bad && t === 10000 && ins.some(i => bp(i.value) > 0);
      total.textContent = (t / 100).toFixed(2) + '%'; total.className = 'wtotal ' + (ok ? 'ok' : 'bad'); save.disabled = !ok;
      msg.textContent = bad ? 'كل نسبة بين 0 و100 وبرقمين عشريين كحد أقصى.' : ok ? 'المجموع 100% — جاهز للحفظ.' : 'المجموع يجب أن يساوي 100% تماماً (الفرق ' + ((10000 - t) / 100).toFixed(2) + '%).';
    };
    ins.forEach(i => i.addEventListener('input', recalc));
    const equal = h('button', { type: 'button', class: 'act', 'data-act': 'equal-odds', on: { click: () => { const n = ins.length; const base = Math.floor(10000 / n); let rem = 10000 - base * n; ins.forEach(i => { const v = base + (rem > 0 ? 1 : 0); if (rem > 0) rem -= 1; i.value = (v / 100).toString(); }); recalc(); } } }, 'توزيع متساوٍ');
    save.addEventListener('click', async () => {
      try {
        await api('/admin/wheels/' + wheel + '/odds', { method: 'PUT', body: { items: act.map((p, k) => ({ id: p.id, chancePct: Number(ins[k].value) })) } });
        toast('تم حفظ الاحتمالات (المجموع 100%)', 'success'); reload();
      } catch (e) { fail(e); }
    });
    recalc();
    return h('div', { class: 'wodds', 'data-odds': wheel }, h('h4', { text: 'جدول الاحتمالات (الجوائز المفعّلة)' }),
      hint('الخادم وحده يسحب النتيجة بمولّد عشوائي آمن وبهذه النسب. لا يُحفظ الجدول إلا إذا كان المجموع 100% تماماً.'),
      table(['الجائزة', 'النوع', 'الاحتمال %'], act.map((p, k) => [p.label, TYPE_L[p.type] || p.type, ins[k]]), null, 'wodds-table'),
      h('div', { class: 'wline' }, h('span', { text: 'المجموع:' }), total, msg), h('div', { class: 'wline' }, equal, save));
  }

  function prizesManager(wheel, title, note) {
    const body = h('div', { class: 'wprizes', 'data-prizes': wheel });
    const archived = h('input', { type: 'checkbox', name: 'showArchived', on: { change: () => load() } });
    const add = h('button', { type: 'button', class: 'primary', 'data-act': 'add-prize', on: { click: async () => { if (await prizeEditor(wheel, null)) { toast('تمت إضافة الجائزة', 'success'); load(); } } } }, '＋ جائزة جديدة');
    async function load() {
      try {
        const [r] = await Promise.all([api('/admin/wheels/' + wheel + '/prizes' + (archived.checked ? '?deleted=1' : '')), getPlans()]);
        const items = (r.items || []).map(p => Object.assign({ wheelKey: wheel }, p));
        const active = items.filter(p => p.isActive && !p.deletedAt);
        const warn = !active.length ? h('p', { class: 'wwarn', text: '⚠️ لا توجد جائزة مفعّلة: لن تعمل العجلة حتى تضيف جائزة واحدة على الأقل.' })
          : !r.odds.valid ? h('p', { class: 'wwarn', text: '⚠️ مجموع احتمالات الجوائز المفعّلة ' + pct(r.odds.totalPct) + ' وليس 100%. الخادم يوزّع النسب الفعلية بالتناسب (العمود «فعلياً الآن»)؛ صحّحها من «جدول الاحتمالات».' }) : null;
        body.replaceChildren(...[warn, table(PRIZE_HEADS, prizeRows(items, load, false), 'لا توجد جوائز بعد', 'wprize-table'), oddsEditor(wheel, items, load)].filter(Boolean));
      } catch (e) { body.replaceChildren(warnBox(e)); }
    }
    load();
    return card(title, hint(note), h('div', { class: 'wline' }, add, h('label', { class: 'wchk' }, archived, h('span', { text: 'إظهار الجوائز المؤرشفة' }))), body);
  }

  // ------------------------------------------------------------------ spins log + stats (shared shape)
  function spinsCard({ title, path, csv, csvName, cols, row }) {
    const st = { page: 1, q: '', from: '', to: '' };
    const body = h('div');
    const qIn = inp('q', 'search', '', { placeholder: 'بحث بالاسم أو البريد أو المعرّف', 'aria-label': 'بحث' });
    const fromIn = inp('from', 'date', '', { 'aria-label': 'من تاريخ' }), toIn = inp('to', 'date', '', { 'aria-label': 'إلى تاريخ' });
    const go = () => { st.q = qIn.value.trim(); st.from = dayStart(fromIn.value); st.to = dayEnd(toIn.value); st.page = 1; load(); };
    async function load() {
      try {
        const r = await api(path + qs({ page: st.page, pageSize: PAGE, q: st.q, from: st.from, to: st.to }));
        body.replaceChildren(table(cols, (r.items || []).map(row)), pager(r.total || 0, st.page, p => { st.page = p; load(); }));
      } catch (e) { body.replaceChildren(warnBox(e)); }
    }
    const bar = h('div', { class: 'toolbar wtool' }, qIn, h('label', { class: 'wdate' }, h('span', { text: 'من' }), fromIn), h('label', { class: 'wdate' }, h('span', { text: 'إلى' }), toIn),
      h('button', { type: 'button', class: 'primary', 'data-act': 'search', on: { click: go } }, 'بحث'),
      h('button', { type: 'button', class: 'act', 'data-act': 'csv', on: { click: async () => { try { await downloadCsv(csv + qs({ from: dayStart(fromIn.value), to: dayEnd(toIn.value) }), csvName); } catch (e) { fail(e); } } } }, '⬇️ تصدير CSV'));
    qIn.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    load();
    return card(title, bar, body);
  }

  function statsCard(title, path, extraKpis) {
    const body = h('div', null, loading());
    (async () => {
      try {
        const s = await api(path);
        body.replaceChildren(
          h('div', { class: 'wcards' }, kpi('المشاركون', fmt(s.participants)), kpi('عدد اللفات', fmt(s.totalSpins)), kpi('النقاط الموزّعة', fmt(s.totalPointsDistributed)), ...(extraKpis ? extraKpis(s) : [])),
          h('div', { class: 'grid-2 wstats' },
            h('div', null, h('h4', { text: 'الأكثر لفًّا' }), table(['المستخدم', 'اللفات', 'النقاط'], (s.perUser || []).slice(0, 10).map(r => [userCell(r), fmt(r.spins), fmt(r.points)]))),
            h('div', null, h('h4', { text: 'الجوائز الأكثر فوزًا' }), table(['الجائزة', 'مرات الفوز', 'النقاط'], (s.topPrizes || []).slice(0, 10).map(r => [r.label || '—', fmt(r.wins), fmt(r.points)])))));
      } catch (e) { body.replaceChildren(warnBox(e)); }
    })();
    return card(title, body);
  }

  function levelsText(part) {
    const L = (part && part.levels) || [];
    if (!L.length) return '—';
    return L.map(l => fmt(l.referrals) + ' إحالة = ' + fmt(l.spins) + ' مشاركة').join(' · ') + (part.repeat ? ' (تتكرر)' : ' (مرة واحدة)');
  }

  // ------------------------------------------------------------------ tabs
  async function tabOverview() {
    const soft = p => p.catch(() => null);
    const [o, pm, pr, pend, rc] = await Promise.all([api('/admin/wheels/overview'), soft(api('/admin/wheels/main/prizes')), soft(api('/admin/wheels/referral/prizes')),
      soft(api('/admin/wheels/winners?status=PENDING&limit=1')), soft(api('/admin/wheels/referral/config'))]);
    const m = o.main || {}, r = o.referral || {};
    const go = tab => () => { S.tab = tab; render(); };
    const when = r.state === 'OPEN' ? (r.closesAt ? 'تُغلق: ' + fmtDT(r.closesAt) : '') : (r.nextOpenAt ? 'الفتح القادم: ' + fmtDT(r.nextOpenAt) : '');
    const checks = [];
    const oddsLine = (name, res, tab) => {
      if (!res) return h('li', { class: 'bad', text: '⚠️ ' + name + ': تعذّر تحميل الجوائز' });
      const act = (res.items || []).filter(p => p.isActive && !p.deletedAt).length;
      if (!act) return h('li', { class: 'bad' }, '⚠️ ' + name + ': لا توجد جائزة مفعّلة ', h('button', { type: 'button', class: 'act', 'data-go': tab, on: { click: go(tab) } }, 'إضافة جوائز'));
      if (!res.odds.valid) return h('li', { class: 'bad' }, '⚠️ ' + name + ': مجموع الاحتمالات ' + pct(res.odds.totalPct) + ' (يجب 100%) ', h('button', { type: 'button', class: 'act', 'data-go': tab, on: { click: go(tab) } }, 'تصحيح'));
      return h('li', { class: 'ok', text: '✅ ' + name + ': ' + fmt(act) + ' جائزة مفعّلة، مجموع الاحتمالات 100%' });
    };
    checks.push(oddsLine('عجلة الحظ', pm, 'main'), oddsLine('عجلة الإحالات', pr, 'referral'));
    if (pend && pend.total > 0) checks.push(h('li', { class: 'bad' }, '🎁 ' + fmt(pend.total) + ' هدية مخصصة بانتظار التسليم ', h('button', { type: 'button', class: 'act', 'data-go': 'winners', on: { click: () => { S.winnersPreset = { status: 'PENDING' }; S.tab = 'winners'; render(); } } }, 'عرضها')));
    else if (pend) checks.push(h('li', { class: 'ok', text: '✅ لا توجد هدايا بانتظار التسليم' }));
    const rules = rc && rc.config ? levelsText(rc.config.participation) : '—';
    return h('div', { class: 'wgrid' },
      card('🎡 عجلة الحظ', h('div', { class: 'wline' }, stateBadge(m.state), m.startsAt ? h('span', { class: 'muted', text: 'من ' + fmtDT(m.startsAt) }) : null, m.endsAt ? h('span', { class: 'muted', text: 'حتى ' + fmtDT(m.endsAt) }) : null, h('button', { type: 'button', class: 'act', 'data-go': 'main', on: { click: go('main') } }, 'إدارة')),
        h('div', { class: 'wcards' }, kpi('المشاركون', fmt(m.participants)), kpi('عدد اللفات', fmt(m.totalSpins)), kpi('النقاط الموزّعة', fmt(m.totalPointsDistributed)))),
      card('🤝 عجلة الإحالات', h('div', { class: 'wline' }, stateBadge(r.state), r.label ? h('span', { class: 'muted', text: r.label }) : null, when ? h('span', { class: 'muted', text: when }) : null, h('button', { type: 'button', class: 'act', 'data-go': 'referral', on: { click: go('referral') } }, 'إدارة')),
        h('p', { class: 'wrules', text: 'قواعد المشاركة: ' + rules }),
        h('div', { class: 'wcards' }, kpi('المشاركون', fmt(r.participants)), kpi('عدد اللفات', fmt(r.totalSpins)), kpi('النقاط الموزّعة', fmt(r.totalPointsDistributed)))),
      card('🩺 حالة الإعداد', h('ul', { class: 'wchecklist' }, checks)),
      hint('العجلتان مستقلتان: لكل واحدة جوائزها وإعداداتها وسجلها. الخادم وحده يختار الجائزة ويسلّمها داخل معاملة واحدة، وكل تعديل إداري يُسجَّل في «سجل التدقيق».'));
  }

  async function tabMain() {
    const c = (await api('/admin/wheels/main/config')).config;
    const form = h('form', { class: 'wform', id: 'mainCfg', novalidate: true },
      h('div', { class: 'wchecks' }, chk('enabled', c.enabled, 'العجلة مفعّلة')),
      h('div', { class: 'grid-3 wgr' },
        fld('تبدأ في (اختياري)', inp('startsAt', 'datetime-local', toLocalInput(c.startsAt)), 'بتوقيت جهازك'),
        fld('تنتهي في (اختياري)', inp('endsAt', 'datetime-local', toLocalInput(c.endsAt)), 'بتوقيت جهازك'),
        fld('عدد اللفات في كل فترة', inp('dailySpinsLimit', 'number', c.dailySpinsLimit, { min: '1', max: '100', step: '1' })),
        fld('مدة الفترة بالساعات', inp('periodHours', 'number', c.periodHours, { min: '1', max: '2160', step: '1' }), '24 = يومياً · 168 = أسبوعياً'),
        fld('أقصى لفات لكل مستخدم (0 = بلا حد)', inp('maxTotalSpinsPerUser', 'number', c.maxTotalSpinsPerUser, { min: '0', step: '1' })),
        fld('لفات إضافية يوميًا (بالإعلانات)', inp('maxExtraSpinsPerDay', 'number', c.maxExtraSpinsPerDay, { min: '0', max: '100', step: '1' })),
        fld('حدّ الاحتفال (نقاط)', inp('confettiThreshold', 'number', c.confettiThreshold, { min: '0', step: '1' }), 'تظهر القصاصات الملوّنة عند الفوز بهذا المقدار أو أكثر (وعند كل فوز VIP)')),
      h('div', { class: 'wsave' }, h('button', { type: 'submit', class: 'primary', 'data-act': 'save-config' }, 'حفظ إعدادات العجلة')));
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      try {
        const r = await api('/admin/wheels/main/config', { method: 'PUT', body: { enabled: q(form, 'enabled').checked, startsAt: fromLocalInput(q(form, 'startsAt').value), endsAt: fromLocalInput(q(form, 'endsAt').value),
          dailySpinsLimit: numOf(form, 'dailySpinsLimit'), periodHours: numOf(form, 'periodHours'), maxTotalSpinsPerUser: numOf(form, 'maxTotalSpinsPerUser'), maxExtraSpinsPerDay: numOf(form, 'maxExtraSpinsPerDay'), confettiThreshold: numOf(form, 'confettiThreshold') } });
        toast('تم حفظ إعدادات عجلة الحظ', 'success');
        const n = r.config || {}; q(form, 'enabled').checked = !!n.enabled; q(form, 'startsAt').value = toLocalInput(n.startsAt); q(form, 'endsAt').value = toLocalInput(n.endsAt);
      } catch (e) { fail(e); }
    });
    return h('div', { class: 'wgrid' },
      card('إعدادات عجلة الحظ', hint('المنطق كله في الخادم: التفعيل، التواريخ، عدد اللفات لكل فترة، وحدّ اللفات الإجمالي. المشاركات التي تمنحها من «تحكم فردي» تُستخدم بعد نفاد لفات الفترة. الطلب المكرَّر (نفس requestId) يُرجع النتيجة نفسها دون تسليم مرتين.'), form),
      prizesManager('main', 'جوائز عجلة الحظ', 'كل الأنواع: نقاط مجانية، نقاط إضافية، VIP لعدد من الأيام، خصم على VIP، ترقية VIP، هدية مخصصة، أو «لا يوجد فوز». جوائز VIP تفعّل اشتراكاً حقيقياً بمزاياه. تغيير الاحتمال يسري على اللفة التالية.'),
      statsCard('إحصاءات عجلة الحظ', '/admin/wheels/main/stats'),
      spinsCard({ title: 'سجل لفات عجلة الحظ', path: '/admin/wheels/main/spins', csv: '/admin/wheels/main/export.csv', csvName: 'tikboz-lucky-wheel.csv',
        cols: ['التاريخ', 'المستخدم', 'الجائزة', 'النوع', 'النقاط', 'لفة إضافية'],
        row: r => [fmtDT(r.createdAt), userCell(r), r.prize || '—', TYPE_L[r.prizeType] || r.prizeType, fmt(r.points), r.isExtraSpin ? 'نعم' : 'لا'] }));
  }

  // The referral config is edited from two tabs; each one sends the COMPLETE object (nested parts are replaced by the server).
  async function saveRef(cfg) { return api('/admin/wheels/referral/config', { method: 'PUT', body: cfg }); }

  async function tabReferral() {
    const res = await api('/admin/wheels/referral/config'); const c = res.config, sc = c.schedule || {}, el = c.eligibility || {};
    const part = c.participation || { levels: [{ referrals: c.requiredInvites || 3, spins: 1 }], repeat: true, keepUnusedSpins: true, unusedSpinsValidDays: 7 };
    let custom = (sc.customTimes || []).slice();
    let levels = (part.levels || []).map(l => ({ referrals: String(l.referrals), spins: String(l.spins) }));
    const customBox = h('div', { class: 'wcustom' });
    const drawCustom = () => customBox.replaceChildren(...custom.map((iso, i) => h('span', { class: 'wtag', 'data-iso': iso }, fmtDT(iso), h('button', { type: 'button', 'aria-label': 'حذف الموعد', on: { click: () => { custom.splice(i, 1); drawCustom(); } } }, '×'))));
    const labelOut = h('p', { class: 'whint', id: 'refScheduleLabel', text: res.scheduleLabel ? 'ما يراه المستخدم: ' + res.scheduleLabel : '' });
    const type = sel('schType', Object.keys(SCH_L).map(k => [k, SCH_L[k]]), sc.type || 'ALWAYS');
    const addAt = inp('customAdd', 'datetime-local', '', { 'aria-label': 'موعد جديد' });
    const only = (types, ...kids) => h('div', { class: 'wonly', 'data-for': types }, ...kids);
    const lvBox = h('div', { class: 'wlevels' });
    const prevIn = inp('previewRefs', 'number', '10', { min: '0', step: '1', 'aria-label': 'عدد إحالات للمعاينة' });
    const prevOut = h('p', { class: 'whint', id: 'levelsPreview' });
    const drawLevels = () => {
      lvBox.replaceChildren(table(['المستوى', 'عند بلوغ (إحالة مؤهلة، تراكمي)', 'يحصل على (مشاركة)', ''], levels.map((l, i) => [
        String(i + 1),
        h('input', { type: 'number', min: '1', step: '1', value: l.referrals, 'data-f': 'referrals', 'aria-label': 'عدد الإحالات للمستوى ' + (i + 1), on: { input: e => { l.referrals = e.target.value; preview(); } } }),
        h('input', { type: 'number', min: '1', step: '1', value: l.spins, 'data-f': 'spins', 'aria-label': 'عدد المشاركات للمستوى ' + (i + 1), on: { input: e => { l.spins = e.target.value; preview(); } } }),
        levels.length > 1 ? h('button', { type: 'button', class: 'act danger', 'data-act': 'remove-level', on: { click: () => { levels.splice(i, 1); drawLevels(); } } }, 'حذف') : '']), 'أضف مستوى واحداً على الأقل', 'wlevels-table'));
      preview();
    };
    const form = h('form', { class: 'wform', id: 'refCfg', novalidate: true },
      h('div', { class: 'wchecks' }, chk('enabled', c.enabled, 'عجلة الإحالات مفعّلة')),
      hint('🔒 نسب الفوز سرّية: تُستخدم داخل الخادم فقط ولا تظهر للمستخدمين أبداً. المستخدم يرى الجوائز وشروط السحب العادلة دون أي نسب.'),
      h('div', { class: 'grid-3 wgr' },
        fld('العنوان', inp('title', 'text', c.title, { maxlength: '80' })),
        fld('أقصى لفات لكل مستخدم في الجولة (0 = بلا حد)', inp('maxSpinsPerUserPerRound', 'number', c.maxSpinsPerUserPerRound, { min: '0', step: '1' }), 'للجولات المجدولة فقط (يومية، أسبوعية…)'),
        fld('تبدأ في (اختياري)', inp('startsAt', 'datetime-local', toLocalInput(c.startsAt)), 'بتوقيت جهازك'),
        fld('تنتهي في (اختياري)', inp('endsAt', 'datetime-local', toLocalInput(c.endsAt)), 'بتوقيت جهازك')),
      fld('وصف يظهر للمستخدم', h('textarea', { name: 'description', rows: '2', maxlength: '400', value: c.description || '' }), null, { class: 'wfld wide' }),
      h('h4', { text: 'قواعد المشاركة: الإحالات المؤهلة ← مشاركات في العجلة' }),
      hint('المستويات تراكمية داخل الدورة. مثال: 3 = 1، 5 = 1، 10 = 3، 20 = 5 يعني: عند 3 إحالات مشاركة، وعند 5 مشاركة أخرى، وعند 10 ثلاث، وعند 20 خمس (المجموع 10 مشاركات لكل 20 إحالة).'),
      lvBox,
      h('div', { class: 'wline' }, h('button', { type: 'button', class: 'act', 'data-act': 'add-level', on: { click: () => { const last = levels.reduce((mx, l) => Math.max(mx, Number(l.referrals) || 0), 0); levels.push({ referrals: String(last + (last ? 5 : 3)), spins: '1' }); drawLevels(); } } }, '＋ إضافة مستوى'),
        h('label', { class: 'wdate' }, h('span', { text: 'معاينة لعدد إحالات:' }), prevIn)),
      prevOut,
      h('div', { class: 'wchecks' }, chk('repeat', part.repeat !== false, 'بعد آخر مستوى تبدأ دورة جديدة بالمستويات نفسها'),
        chk('keepUnusedSpins', part.keepUnusedSpins !== false, 'المشاركات غير المستخدمة تبقى صالحة')),
      h('div', { class: 'grid-3 wgr' },
        h('div', { class: 'wfld' }, chk('newOnly', !!part.countFrom, 'إعادة العدّ: احتساب الإحالات الجديدة فقط ابتداءً من'), inp('countFrom', 'datetime-local', toLocalInput(part.countFrom), { 'aria-label': 'تاريخ بداية احتساب الإحالات' }), h('small', { text: 'الإحالات السابقة تبقى في السجل ولا تُحذف' })),
        fld('صلاحية المشاركة غير المستخدمة (أيام)', inp('unusedSpinsValidDays', 'number', part.unusedSpinsValidDays || 7, { min: '1', max: '365', step: '1' }), 'عند إلغاء الخيار أعلاه: تنتهي بعد هذه المدة أو بنهاية الجولة المجدولة')),
      hint('لا يُحذف سجل الإحالات ولا المشاركات أبداً. عند تغيير القواعد تبدأ قواعد جديدة: الإحالات التي تحوّلت إلى مشاركات تبقى محسوبة ولا تُستعمل مرتين، والمتبقي يُحتسب بالقواعد الجديدة. تُحتسب الإحالات المؤهلة الحقيقية فقط.'),
      h('h4', { text: 'شروط احتساب الدعوة (إضافة إلى: المدعو سجّل وأكّد بريده، وليست مكررة ولا ذاتية)' }),
      h('div', { class: 'grid-3 wgr' },
        fld('أقل عدد مهام ينجزها المدعو', inp('minCompletedTasks', 'number', el.minCompletedTasks, { min: '0', step: '1' })),
        fld('أقل عمر للحساب (ساعات)', inp('minAccountAgeHours', 'number', el.minAccountAgeHours, { min: '0', step: '1' }))),
      h('div', { class: 'wchecks' }, chk('blockSameDevice', el.blockSameDevice, 'منع نفس الجهاز'), chk('blockSameIp', el.blockSameIp, 'منع نفس عنوان IP')),
      h('h4', { text: 'جدولة العجلة (من الخادم — تعمل ولو لم يفتح أحد التطبيق)' }),
      h('div', { class: 'grid-3 wgr' },
        fld('نوع الجدولة', type),
        only('DAILY EVERY_N_DAYS WEEKLY', fld('الوقت (HH:MM)', inp('timeOfDay', 'text', sc.timeOfDay || '20:00', { placeholder: '20:00', maxlength: '5', dir: 'ltr' }))),
        only('DAILY EVERY_N_DAYS WEEKLY', fld('المنطقة الزمنية', inp('timezone', 'text', sc.timezone || 'UTC', { list: 'wZones', dir: 'ltr' }), 'مثال: Africa/Algiers')),
        only('EVERY_N_DAYS', fld('كل كم يومًا', inp('intervalDays', 'number', sc.intervalDays || 3, { min: '1', max: '365', step: '1' }))),
        only('EVERY_N_DAYS', fld('يبدأ العدّ من (اختياري)', inp('anchorAt', 'datetime-local', toLocalInput(sc.anchorAt)), 'بتوقيت جهازك')),
        only('WEEKLY', fld('اليوم', sel('weekday', DAYS.map((d, i) => [String(i), d]), String(sc.weekday == null ? 4 : sc.weekday)))),
        only('DAILY EVERY_N_DAYS WEEKLY CUSTOM', fld('مدة بقاء العجلة مفتوحة (دقائق)', inp('windowMinutes', 'number', sc.windowMinutes || 60, { min: '1', step: '1' }))),
        fld('نص مخصص للمستخدم (اختياري)', inp('schLabel', 'text', sc.label || '', { maxlength: '80' }))),
      only('CUSTOM', h('div', { class: 'wfld wide' }, h('span', { text: 'المواعيد (كل موعد يفتح العجلة لمدة النافذة أعلاه)' }), h('div', { class: 'wline' }, addAt, h('button', { type: 'button', class: 'act', 'data-act': 'add-time', on: { click: () => { const iso = fromLocalInput(addAt.value); if (!iso) return toast('اختر تاريخًا ووقتًا', 'err'); if (!custom.includes(iso)) custom.push(iso); custom.sort(); addAt.value = ''; drawCustom(); } } }, '＋ إضافة موعد')), customBox)),
      h('datalist', { id: 'wZones' }, ZONES.map(z => h('option', { value: z }))), labelOut,
      h('div', { class: 'wsave' }, h('button', { type: 'submit', class: 'primary', 'data-act': 'save-config' }, 'حفظ إعدادات عجلة الإحالات')));
    // a preview of the levels, computed exactly like the server (levels are cumulative inside a cycle)
    function preview() {
      const L = levels.map(l => ({ referrals: Math.floor(Number(l.referrals)), spins: Math.floor(Number(l.spins)) }));
      if (!L.length || L.some(l => !(l.referrals >= 1) || !(l.spins >= 1))) { prevOut.textContent = 'أكمل المستويات (كل قيمة 1 أو أكثر).'; return; }
      L.sort((a, b) => a.referrals - b.referrals);
      if (L.some((l, i) => i && l.referrals === L[i - 1].referrals)) { prevOut.textContent = 'مستويان بنفس عدد الإحالات.'; return; }
      const rep = q(form, 'repeat').checked; const n0 = Math.max(0, Math.floor(Number(prevIn.value) || 0));
      const inc = j => L[j].referrals - (j ? L[j - 1].referrals : 0);
      let n = n0, spins = 0, lvl = 0, cyc = 0, guard = 0;
      while ((rep || cyc < 1) && n >= inc(lvl) && guard < 100000) { n -= inc(lvl); spins += L[lvl].spins; lvl += 1; if (lvl >= L.length) { lvl = 0; cyc += 1; } guard += 1; }
      prevOut.textContent = 'معاينة: من لديه ' + fmt(n0) + ' إحالة مؤهلة يحصل على ' + fmt(spins) + ' مشاركة' + (!rep && cyc >= 1 ? '، واكتملت المستويات.' : '، ويحتاج ' + fmt(inc(lvl) - n) + ' إحالة أخرى ليحصل على ' + fmt(L[lvl].spins) + ' مشاركة إضافية.');
    }
    prevIn.addEventListener('input', preview); q(form, 'repeat').addEventListener('change', preview);
    const syncUnused = () => { q(form, 'unusedSpinsValidDays').disabled = q(form, 'keepUnusedSpins').checked; q(form, 'countFrom').disabled = !q(form, 'newOnly').checked; };
    q(form, 'keepUnusedSpins').addEventListener('change', syncUnused); q(form, 'newOnly').addEventListener('change', syncUnused);
    const vis = () => form.querySelectorAll('.wonly').forEach(n => n.classList.toggle('hidden', !n.dataset.for.split(' ').includes(type.value)));
    type.addEventListener('change', vis); vis(); drawCustom(); drawLevels(); syncUnused();
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      try {
        const L = levels.map(l => ({ referrals: Number(l.referrals), spins: Number(l.spins) }));
        if (!L.length) throw new Error('أضف مستوى واحداً على الأقل.');
        if (L.some(l => !Number.isInteger(l.referrals) || l.referrals < 1 || !Number.isInteger(l.spins) || l.spins < 1)) throw new Error('عدد الإحالات والمشاركات في كل مستوى يجب أن يكون عدداً صحيحاً 1 أو أكثر.');
        const newOnly = q(form, 'newOnly').checked; const countFrom = newOnly ? fromLocalInput(q(form, 'countFrom').value) : null;
        if (newOnly && !countFrom) throw new Error('اختر تاريخ بداية احتساب الإحالات الجديدة.');
        const participation = { levels: L, repeat: q(form, 'repeat').checked, countFrom, keepUnusedSpins: q(form, 'keepUnusedSpins').checked, unusedSpinsValidDays: numOf(form, 'unusedSpinsValidDays') || 7 };
        const sorted = a => JSON.stringify(a.slice().sort((x, y) => x.referrals - y.referrals));
        const changed = sorted(L) !== sorted(part.levels || []) || participation.repeat !== (part.repeat !== false) || (countFrom || null) !== (part.countFrom || null);
        if (changed && !(await confirmBox('تغيير قواعد المشاركة', 'ستبدأ قواعد مشاركة جديدة من الآن. ما تحوّل سابقاً من الإحالات إلى مشاركات يبقى محسوباً ولا يتكرر، والمشاركات الحالية لا تُحذف، والإحالات المتبقية تُحتسب بالقواعد الجديدة. متابعة؟', 'حفظ القواعد'))) return;
        const next = Object.assign({}, c, {
          enabled: q(form, 'enabled').checked, showOdds: false, title: q(form, 'title').value.trim(), description: q(form, 'description').value.trim(), maxSpinsPerUserPerRound: numOf(form, 'maxSpinsPerUserPerRound'),
          startsAt: fromLocalInput(q(form, 'startsAt').value), endsAt: fromLocalInput(q(form, 'endsAt').value), participation,
          eligibility: { minCompletedTasks: numOf(form, 'minCompletedTasks'), minAccountAgeHours: numOf(form, 'minAccountAgeHours'), blockSameIp: q(form, 'blockSameIp').checked, blockSameDevice: q(form, 'blockSameDevice').checked },
          schedule: { type: type.value, intervalDays: numOf(form, 'intervalDays'), weekday: numOf(form, 'weekday'), timeOfDay: q(form, 'timeOfDay').value.trim() || '20:00', timezone: q(form, 'timezone').value.trim() || 'UTC', windowMinutes: numOf(form, 'windowMinutes'), anchorAt: fromLocalInput(q(form, 'anchorAt').value), customTimes: custom.slice(), label: q(form, 'schLabel').value.trim() },
        });
        const r = await saveRef(next);
        toast('تم حفظ إعدادات عجلة الإحالات', 'success');
        labelOut.textContent = r.scheduleLabel ? 'ما يراه المستخدم: ' + r.scheduleLabel : '';
        Object.assign(c, r.config || {}); Object.assign(part, (r.config && r.config.participation) || {});
      } catch (e) { fail(e); }
    });
    return h('div', { class: 'wgrid' },
      card('إعدادات عجلة الإحالات', hint('عجلة مستقلة عن عجلة الحظ بجوائزها وسجلها. يحصل المستخدم على مشاركات كلما بلغ مستوى من الإحالات المؤهلة الحقيقية، وكل لفة تستهلك مشاركة واحدة. يبقى إجمالي الإحالات التاريخي محفوظاً.'), form),
      prizesManager('referral', 'جوائز عجلة الإحالات', 'جوائز مستقلة تماماً عن عجلة الحظ: نقاط (5، 10، 50، 100…)، VIP لعدد من الأيام، خصم أو ترقية VIP، أو هدية مخصصة. لا يمكن تشغيل العجلة قبل إضافة جائزة مفعّلة واحدة على الأقل.'),
      statsCard('إحصاءات عجلة الإحالات', '/admin/wheels/referral/stats', s => [kpi('دعوات مستهلكة', fmt(s.totalInvitesConsumed)), kpi('دعوات مؤهلة', fmt(s.invites && s.invites.QUALIFIED)), kpi('دعوات معلّقة', fmt(s.invites && s.invites.PENDING)), kpi('دعوات مرفوضة', fmt(s.invites && s.invites.REJECTED))]),
      spinsCard({ title: 'سجل لفات عجلة الإحالات', path: '/admin/wheels/referral/spins', csv: '/admin/wheels/referral/export.csv', csvName: 'tikboz-referral-wheel.csv',
        cols: ['التاريخ', 'المستخدم', 'الجائزة', 'النقاط', 'دعوات مستهلكة', 'الجولة'],
        row: r => [fmtDT(r.createdAt), userCell(r), r.prize || '—', fmt(r.points), fmt(r.invitesConsumed), r.roundKey && r.roundKey !== 'always' ? fmtDT(r.roundKey) : '—'] }));
  }

  async function tabOffers() {
    const [a, b] = await Promise.all([api('/admin/wheels/main/prizes'), api('/admin/wheels/referral/prizes'), getPlans()]);
    const all = (a.items || []).map(p => Object.assign({ wheelKey: 'main' }, p)).concat((b.items || []).map(p => Object.assign({ wheelKey: 'referral' }, p)));
    const offers = all.filter(p => p.isOffer);
    const vipPrizes = all.filter(p => !p.isOffer && (VIP_T.includes(p.type) || p.type === 'VIP_DISCOUNT'));
    const where = sel('offerWheel', [['main', '🎡 في عجلة الحظ'], ['referral', '🤝 في عجلة الإحالات']], 'main', { 'aria-label': 'العجلة' });
    const presets = OFFER_PRESETS.map(([label, preset]) => h('button', { type: 'button', class: 'act wpreset', 'data-preset': preset.type + '-' + (preset.vipDays || preset.discountPct || 0), on: { click: async () => {
      const filled = Object.assign({ label, isOffer: true, color: '#F5B300', icon: TYPE_I[preset.type], existingVipPolicy: 'ADD_TO_END', chancePct: 0 }, preset);
      if (await prizeEditor(where.value, null, filled)) { toast('تمت إضافة العرض — اضبط احتماله من «جدول الاحتمالات»', 'success'); render(); }
    } } }, label));
    const custom = h('button', { type: 'button', class: 'primary', 'data-act': 'new-offer', on: { click: async () => { if (await prizeEditor(where.value, null, { isOffer: true, type: 'VIP_DAYS', color: '#F5B300', icon: '👑' })) { toast('تمت إضافة العرض', 'success'); render(); } } } }, '＋ عرض مخصص');
    const heads = ['العرض', 'العجلة', 'النوع والقيمة', 'الاحتمال', 'الكمية / الفائزون', 'الفترة والفئة', 'الحالة', ''];
    return h('div', { class: 'wgrid' },
      card('💎 إنشاء عرض VIP', hint('العروض جوائز على العجلة تمنح اشتراك VIP حقيقياً، أو خصماً على باقة، أو ترقية مجانية. حدّد لكل عرض: الاسم والوصف والصورة، النوع والقيمة، الباقة، تاريخ البداية والنهاية، الكمية، الحد الأقصى للفائزين، الاحتمال، والفئة المؤهلة (الجميع، VIP، غير VIP، أو مستخدمون محددون). القوالب تملأ النموذج فقط؛ لا يُنشأ شيء قبل الحفظ.'),
        h('div', { class: 'wline' }, where), h('div', { class: 'wpresets' }, presets, custom)),
      card('العروض الحالية', table(heads, prizeRows(offers, () => render(), true), 'لا توجد عروض VIP بعد', 'wprize-table')),
      card('جوائز VIP الأخرى على العجلتين', table(heads, prizeRows(vipPrizes, () => render(), true), 'لا توجد', 'wprize-table')),
      hint('لمنح عرض لمستخدم بعينه مباشرة (دون لفة) استخدم «تحكم فردي» ← «منح جائزة أو عرض»؛ يُسجَّل السبب والمسؤول.'));
  }

  async function tabParticipants() {
    const st = { wheel: 'REFERRAL', q: '', filter: '', sort: 'lastSpinAt', page: 1 };
    const body = h('div', { class: 'wlist' }, loading());
    const wheelSel = sel('pWheel', [['REFERRAL', '🤝 عجلة الإحالات'], ['LUCKY', '🎡 عجلة الحظ']], st.wheel, { 'aria-label': 'العجلة' });
    const qIn = inp('q', 'search', '', { placeholder: 'بحث بالاسم أو البريد أو المعرّف', 'aria-label': 'بحث' });
    const filterSel = sel('filter', [['', 'كل المشاركين'], ['winners', 'من فازوا بجوائز'], ['vip', 'من فازوا بـ VIP'], ['never', 'لم يلفّوا بعد']], '', { 'aria-label': 'تصفية' });
    const sortSel = sel('sort', [['lastSpinAt', 'الأحدث لفًّا'], ['spins', 'الأكثر لفًّا'], ['referrals', 'الأكثر إحالات'], ['points', 'الأكثر نقاطاً'], ['participations', 'الأكثر مشاركات']], 'lastSpinAt', { 'aria-label': 'الترتيب' });
    async function load() {
      try {
        const r = await api('/admin/wheels/participants' + qs({ wheel: st.wheel, q: st.q, filter: st.filter, sort: st.sort, page: st.page, limit: PAGE }));
        body.replaceChildren(table(['المستخدم', 'إحالات مؤهلة', 'المشاركات', 'اللفات', 'آخر لفة', 'الجوائز', 'النقاط المكسوبة', 'جوائز VIP', ''],
          (r.items || []).map(x => [h('div', null, userCell(x), x.vip ? badge('👑 VIP', 'warn') : null, x.deleted ? badge('محذوف', 'red') : null), fmt(x.referrals),
            h('div', { class: 'wuser' }, h('span', { text: 'متاحة ' + fmt(x.participationsAvailable) }), h('small', { text: 'ممنوحة ' + fmt(x.participations) + ' · مستخدمة ' + fmt(x.participationsUsed) })), fmt(x.spins), fmtDT(x.lastSpinAt), fmt(x.prizes), fmt(x.points), fmt(x.vipPrizes),
            h('button', { type: 'button', class: 'act', 'data-act': 'control', 'data-id': x.userId, on: { click: () => { S.controlUser = x.userId; S.tab = 'control'; render(); } } }, 'تحكم')]),
          'لا يوجد مشاركون مطابقون'), pager(r.total || 0, st.page, p => { st.page = p; load(); }));
      } catch (e) { body.replaceChildren(warnBox(e)); }
    }
    const go = () => { st.wheel = wheelSel.value; st.q = qIn.value.trim(); st.filter = filterSel.value; st.sort = sortSel.value; st.page = 1; load(); };
    [wheelSel, filterSel, sortSel].forEach(x => x.addEventListener('change', go));
    qIn.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    load();
    return card('👥 المشاركون', hint('كل من لفّ أو حصل على مشاركة أو لديه إحالات مؤهلة. الإحالات = المؤهلة الحقيقية فقط. «تحكم» يفتح صفحة المستخدم لمنحه مشاركة أو نقاطاً أو VIP مع تسجيل السبب.'),
      h('div', { class: 'toolbar wtool' }, wheelSel, qIn, filterSel, sortSel, h('button', { type: 'button', class: 'primary', 'data-act': 'search', on: { click: go } }, 'بحث')), body);
  }

  function rewardActionButtons(r, after) {
    const acts = rewardActions(r);
    const auditBtn = r.spinId && (r.wheel === 'LUCKY' || r.wheel === 'REFERRAL')
      ? h('button', { type: 'button', class: 'act', 'data-act': 'audit', 'data-id': r.id, title: 'إعادة حساب السحب من السجل المحفوظ', on: { click: () => showDrawAudit(r) } }, '🔍 تحقق من السحب') : null;
    if (!acts.length && !auditBtn) return '';
    return h('div', { class: 'wact' }, acts.map(a => h('button', { type: 'button', class: 'act ' + (a === 'MARK_DELIVERED' ? 'success' : a === 'REPLACE' ? 'warn' : 'danger'), 'data-act': a, 'data-id': r.id, on: { click: () => rewardActionDialog(r, a, after) } }, ACT_L[a])), auditBtn);
  }
  /* v1.8: replays the stored CSPRNG draw (prize ids + weights at spin time) on the server and says whether the
     recorded prize is exactly what the odds produced. Admin-only — users never see weights or odds. */
  async function showDrawAudit(r) {
    try {
      const a = await api('/admin/wheels/' + (r.wheel === 'REFERRAL' ? 'referral' : 'lucky') + '/spins/' + encodeURIComponent(r.spinId) + '/audit');
      const att = (a.audit && a.audit.attempts) || [];
      const rows = att.map((x, i) => [String(i + 1), fmt(x.roll), fmt(x.total), h('code', { dir: 'ltr', class: 'wcode', text: String(x.picked || '').slice(0, 8) }), x.rejected ? 'تخطٍّ: ' + x.rejected : '✓']);
      await modal('🔍 التحقق من السحب — ' + (a.prizeLabel || r.label),
        h('div', { class: 'wmsg', 'data-audit': a.verified ? 'ok' : 'bad' },
          a.verified ? badge('✅ النتيجة مطابقة للسحب العشوائي المسجّل', 'green') : badge('⚠️ ' + (a.reason === 'NO_AUDIT' ? 'لفة قديمة بلا سجل سحب (قبل v1.8)' : 'غير مطابق: ' + (a.reason || '')), a.reason === 'NO_AUDIT' ? 'gray' : 'red'),
          hint('الخوارزمية: ' + ((a.audit && a.audit.algorithm) || '—') + ' · وقت اللفة ' + fmtDT(a.createdAt)),
          att.length ? table(['المحاولة', 'الرقم العشوائي', 'مجموع الأوزان', 'الجائزة', 'النتيجة'], rows, '', 'waudit-table') : null),
        [{ label: 'إغلاق', value: true, cls: 'primary' }]);
    } catch (e) { fail(e); }
  }
  async function rewardActionDialog(r, action, after) {
    const reason = inp('reason', 'text', '', { maxlength: '300', placeholder: 'اكتب السبب (يُسجَّل في سجل التدقيق)' });
    let prizeSel = null;
    if (action === 'REPLACE') {
      try {
        const list = await api('/admin/wheels/' + (r.wheel === 'REFERRAL' ? 'referral' : 'main') + '/prizes');
        const opts = (list.items || []).filter(p => p.type !== 'NOTHING' && !p.deletedAt).map(p => [p.id, p.label + ' — ' + (TYPE_L[p.type] || p.type)]);
        if (!opts.length) return toast('لا توجد جوائز بديلة في هذه العجلة', 'err');
        prizeSel = sel('prizeId', opts, opts[0][0], { 'aria-label': 'الجائزة الصحيحة' });
      } catch (e) { return fail(e); }
    }
    const what = {
      MARK_DELIVERED: 'تأكيد أنك سلّمت الهدية «' + r.label + '» للفائز.',
      CANCEL: 'إلغاء «' + r.label + '». لن يتمكن الفائز من استخدامها، وتبقى النتيجة الأصلية في السجل.',
      REVOKE_POINTS: 'سحب ' + fmt(r.points) + ' نقطة من رصيد الفائز (تصحيح). تبقى اللفة الأصلية في السجل كما هي، وتُسجَّل عملية التصحيح.',
      REPLACE: 'إلغاء «' + r.label + '» ومنح الجائزة الصحيحة بدلاً منها في عملية تصحيح جديدة مرتبطة بالأصلية. لا تُعدَّل نتيجة اللفة نفسها.',
    }[action];
    const done = await formModal(ACT_L[action] + ' — رقم العملية ' + String(r.id).slice(0, 8), h('div', null, h('p', { class: 'wmsg', text: what }), prizeSel ? fld('الجائزة الصحيحة', prizeSel) : null, fld('السبب', reason)), {
      submit: 'تنفيذ', danger: action !== 'MARK_DELIVERED',
      onSubmit: async () => {
        const why = reason.value.trim(); if (why.length < 3) throw new Error('اكتب سبب العملية (3 أحرف على الأقل).');
        return api('/admin/wheels/rewards/' + encodeURIComponent(r.id) + '/action', { method: 'POST', body: Object.assign({ action, reason: why }, prizeSel ? { prizeId: prizeSel.value } : {}) });
      },
    });
    if (done) { toast(action === 'MARK_DELIVERED' ? 'سُجّل تسليم الهدية' : 'سُجّلت عملية التصحيح', 'success'); after(); }
  }

  function rewardRow(r, after, withUser) {
    const vipCell = r.vipUntilAfter ? h('div', { class: 'wuser' }, h('span', { text: 'حتى ' + fmtDT(r.vipUntilAfter) }), r.policyApplied ? h('small', { text: APPLIED_L[r.policyApplied] || r.policyApplied }) : null, withUser ? (r.vipNow ? badge('👑 VIP الآن', 'warn') : badge('انتهى', 'gray')) : null) : '—';
    const cells = [
      fmtDT(r.createdAt),
      withUser ? userCell({ name: r.userName, email: r.userEmail, userId: r.userId }) : null,
      h('div', { class: 'wuser' }, h('span', { text: WHEEL_L[r.wheel] || r.wheel }), r.isOffer ? badge('💎 عرض', 'warn') : null),
      h('div', { class: 'wuser' }, h('b', { text: (TYPE_I[r.type] || '') + ' ' + r.label }), h('small', { text: r.typeLabel || TYPE_L[r.type] || r.type })),
      rewardValue(r),
      h('div', { class: 'wuser' }, rBadge(r.status), r.expiresAt ? h('small', { text: (r.status === 'EXPIRED' ? 'انتهت ' : 'تنتهي ') + fmtDT(r.expiresAt) }) : null, r.usedAt ? h('small', { text: 'استُخدمت ' + fmtDT(r.usedAt) }) : null, r.deliveredAt && r.type === 'CUSTOM' ? h('small', { text: 'سُلّمت ' + fmtDT(r.deliveredAt) }) : null),
      vipCell,
      h('div', { class: 'wuser' }, h('span', { text: SRC_L[r.source] || r.source }), r.reason ? h('small', { text: r.reason }) : null, r.correctsId ? h('small', { dir: 'ltr', text: '↩ ' + String(r.correctsId).slice(0, 8) }) : null),
      h('code', { class: 'wcode', dir: 'ltr', title: r.operationId || r.id, text: String(r.operationId || r.id).slice(0, 8) }),
      rewardActionButtons(r, after),
    ].filter(c => c !== null);
    return h('tr', { 'data-id': r.id }, cells.map(c => h('td', null, c)));
  }

  async function tabWinners() {
    const pre = S.winnersPreset || {}; S.winnersPreset = null;
    const st = { wheel: '', type: '', status: pre.status || '', offers: false, q: '', from: '', to: '', page: 1 };
    const body = h('div', { class: 'wlist' }, loading());
    const wheelSel = sel('wWheel', [['', 'كل المصادر'], ['LUCKY', '🎡 عجلة الحظ'], ['REFERRAL', '🤝 عجلة الإحالات'], ['ADMIN', '🛠️ منح إداري']], '', { 'aria-label': 'العجلة' });
    const typeSel = sel('wType', [['', 'كل الأنواع']].concat(TYPES.filter(t => t !== 'NOTHING').map(t => [t, TYPE_L[t]])), '', { 'aria-label': 'النوع' });
    const statusSel = sel('wStatus', [['', 'كل الحالات']].concat(Object.keys(RST_L).map(k => [k, RST_L[k][0]])), st.status, { 'aria-label': 'حالة التسليم' });
    const offersOnly = h('input', { type: 'checkbox', name: 'offersOnly' });
    const qIn = inp('q', 'search', '', { placeholder: 'بحث: اسم، بريد، معرّف المستخدم، رقم العملية، الجائزة', 'aria-label': 'بحث' });
    const fromIn = inp('from', 'date', '', { 'aria-label': 'من تاريخ' }), toIn = inp('to', 'date', '', { 'aria-label': 'إلى تاريخ' });
    const params = () => ({ wheel: st.wheel, type: st.type, status: st.status, offers: st.offers ? '1' : '', q: st.q, from: st.from, to: st.to });
    async function load() {
      try {
        await getPlans();
        const r = await api('/admin/wheels/winners' + qs(Object.assign(params(), { page: st.page, limit: PAGE })));
        body.replaceChildren(table(['التاريخ', 'الفائز', 'العجلة', 'الجائزة', 'القيمة', 'حالة التسليم', 'VIP بعد الفوز', 'نوع العملية', 'رقم العملية', ''], (r.items || []).map(x => rewardRow(x, load, true)), 'لا توجد نتائج مطابقة', 'wwin-table'),
          pager(r.total || 0, st.page, p => { st.page = p; load(); }));
      } catch (e) { body.replaceChildren(warnBox(e)); }
    }
    const go = () => { st.wheel = wheelSel.value; st.type = typeSel.value; st.status = statusSel.value; st.offers = offersOnly.checked; st.q = qIn.value.trim(); st.from = dayStart(fromIn.value); st.to = dayEnd(toIn.value); st.page = 1; load(); };
    [wheelSel, typeSel, statusSel, offersOnly].forEach(x => x.addEventListener('change', go));
    qIn.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    load();
    return card('🏅 الفائزون', hint('كل جائزة سُلّمت من العجلتين أو بمنح إداري، بحالة تسليمها ورقم العملية. لا تُعدَّل نتيجة سابقة أبداً: «سحب النقاط» و«استبدال» و«إلغاء» تُسجَّل كعمليات تصحيح مع السبب والمسؤول.'),
      h('div', { class: 'toolbar wtool' }, wheelSel, typeSel, statusSel, h('label', { class: 'wchk' }, offersOnly, h('span', { text: 'العروض فقط' })), qIn,
        h('label', { class: 'wdate' }, h('span', { text: 'من' }), fromIn), h('label', { class: 'wdate' }, h('span', { text: 'إلى' }), toIn),
        h('button', { type: 'button', class: 'primary', 'data-act': 'search', on: { click: go } }, 'بحث'),
        h('button', { type: 'button', class: 'act', 'data-act': 'csv', on: { click: async () => { try { await downloadCsv('/admin/wheels/winners/export.csv' + qs(params()), 'tikboz-wheel-winners.csv'); } catch (e) { fail(e); } } } }, '⬇️ تصدير CSV')),
      body);
  }

  // ------------------------------------------------------------------ individual control
  function grantForm(user, kind, title, note, fields, build, describe, after) {
    let key = uid();
    const reason = inp('reason', 'text', '', { maxlength: '300', placeholder: 'السبب (إجباري، يُسجَّل)' });
    const btn = h('button', { type: 'submit', class: 'primary', 'data-act': 'grant' }, 'منح');
    const form = h('form', { class: 'wform wgrant', 'data-grant': kind, novalidate: true }, h('h4', { text: title }), note ? hint(note) : null,
      h('div', { class: 'grid-3 wgr' }, fields, fld('السبب', reason)), h('div', { class: 'wsave' }, btn));
    form.addEventListener('submit', async ev => {
      ev.preventDefault(); if (btn.disabled) return;
      try {
        const why = reason.value.trim(); if (why.length < 3) throw new Error('اكتب سبب العملية (3 أحرف على الأقل).');
        const body = Object.assign(build(), { reason: why, idempotencyKey: key });
        if (!(await confirmBox('تأكيد المنح', describe(body) + ' للمستخدم «' + (user.name || user.email || user.id) + '». السبب: ' + why, 'منح'))) return;
        btn.disabled = true;
        const res = await api('/admin/wheels/users/' + encodeURIComponent(user.id) + '/grant', { method: 'POST', body });
        key = uid(); reason.value = '';
        toast(res.replayed ? 'هذه العملية نُفّذت سابقاً ولم تتكرر' : 'تم المنح وسُجّل مع السبب', 'success'); after();
      } catch (e) { fail(e); } finally { btn.disabled = false; }
    });
    return form;
  }

  async function showUser(key, out) {
    out.replaceChildren(loading());
    let s;
    try { [s] = await Promise.all([api('/admin/wheels/users/' + encodeURIComponent(key) + '/summary'), getPlans()]); } catch (e) { out.replaceChildren(card('تعذّر فتح المستخدم', warnBox(e))); return; }
    const u = s.user; const reload = () => showUser(u.id, out);
    const ref = s.referral || {}; const nx = ref.nextLevel;
    const head = card('👤 ' + (u.name || '—'),
      h('div', { class: 'wline' }, h('small', { dir: 'ltr', text: u.email || '' }), h('small', { dir: 'ltr', class: 'muted', text: u.id }), u.vipActive ? badge('👑 VIP حتى ' + fmtDT(u.vipProUntil) + (u.vipPlanKey ? ' · ' + planName(u.vipPlanKey) : ''), 'warn') : badge('ليس مشتركاً في VIP', 'gray'), u.deletedAt ? badge('حساب محذوف', 'red') : null),
      h('div', { class: 'wcards' }, kpi('رصيد النقاط', fmt(u.points)), kpi('مشاركات عجلة الحظ', fmt(s.participations.lucky)), kpi('مشاركات عجلة الإحالات', fmt(s.participations.referral)),
        kpi('إحالات مؤهلة', fmt(ref.qualified)), kpi('إحالات محتسبة', fmt(ref.counted)), kpi('نحو المستوى التالي', nx ? fmt(ref.availableTowardNext) + ' من ' + fmt(nx.increment) : 'اكتملت')),
      nx ? hint('يحتاج ' + fmt(Math.max(0, nx.increment - (ref.availableTowardNext || 0))) + ' إحالة مؤهلة أخرى ليحصل على ' + fmt(nx.spins) + ' مشاركة في عجلة الإحالات.') : hint('اكتملت مستويات الإحالة في القواعد الحالية.'));
    const plans = S.plans || [];
    const wheelPick = name => sel(name, [['REFERRAL', '🤝 عجلة الإحالات'], ['LUCKY', '🎡 عجلة الحظ']], 'REFERRAL', { 'aria-label': 'العجلة' });
    // 1) participations
    const spW = wheelPick('wheel');
    const fSpins = grantForm(u, 'SPINS', '🎟️ منح مشاركات', 'تُضاف إلى رصيد مشاركاته ويستخدمها بلفّة حقيقية (الخادم يختار الجائزة).',
      [fld('العجلة', spW), fld('عدد المشاركات', inp('quantity', 'number', '1', { min: '1', max: '100', step: '1' })), fld('صالحة لمدة (أيام، اختياري)', inp('expiresInDays', 'number', '', { min: '1', max: '365', step: '1' }))],
      () => { const f = fSpins; return { kind: 'SPINS', wheel: spW.value, quantity: numOf(f, 'quantity'), expiresInDays: numOf(f, 'expiresInDays') || null }; },
      b => 'منح ' + fmt(b.quantity) + ' مشاركة في ' + (b.wheel === 'LUCKY' ? 'عجلة الحظ' : 'عجلة الإحالات'), reload);
    // 2) points
    const fPts = grantForm(u, 'POINTS', '🪙 منح نقاط', 'تتطلب صلاحية «النقاط». تُسجَّل في سجل النقاط وفي «الفائزون» كمنح إداري.',
      [fld('عدد النقاط', inp('points', 'number', '', { min: '1', max: '10000000', step: '1' }))],
      () => { const v = q(fPts, 'points').value.trim(); if (!/^\d+$/.test(v) || Number(v) < 1) throw new Error('حدّد عدد النقاط (1 – 10,000,000).'); return { kind: 'POINTS', points: v }; },
      b => 'منح ' + fmt(b.points) + ' نقطة', reload);
    // 3) VIP
    const vPlan = sel('planKey', [['', '— باقته الحالية أو الأدنى —']].concat(plans.map(p => [p.key, p.name])), '', { 'aria-label': 'الباقة' });
    const vPol = sel('policy', [['ADD_TO_END', POLICY_L.ADD_TO_END], ['EXTEND_CURRENT', POLICY_L.EXTEND_CURRENT], ['UPGRADE_PLAN', POLICY_L.UPGRADE_PLAN]], 'ADD_TO_END', { 'aria-label': 'إن كان مشتركاً' });
    const fVip = grantForm(u, 'VIP', '👑 منح VIP', 'تتطلب صلاحية «VIP». يُفعَّل اشتراك حقيقي بتاريخ بداية ونهاية ومزايا الباقة، ويُسجَّل في سجل الاشتراكات ويصل للمستخدم إشعار.',
      [fld('المدة (أيام)', inp('days', 'number', '7', { min: '1', max: '3650', step: '1' })), fld('الباقة', vPlan), fld('إن كان مشتركاً حالياً', vPol)],
      () => ({ kind: 'VIP', days: numOf(fVip, 'days'), planKey: vPlan.value || null, policy: vPol.value }),
      b => 'منح VIP لمدة ' + fmt(b.days) + ' يوم' + (b.planKey ? ' (' + planName(b.planKey) + ')' : ''), reload);
    // 4) a prize or an offer of a wheel
    const pW = sel('wheel', [['LUCKY', '🎡 عجلة الحظ'], ['REFERRAL', '🤝 عجلة الإحالات']], 'LUCKY', { 'aria-label': 'العجلة' });
    const pSel = sel('prizeId', [], '', { 'aria-label': 'الجائزة' });
    let pList = []; let pFor = null; let pSeq = 0;
    const fillPrizes = async () => {
      if (pFor === pW.value) return; // same wheel: keep the list and the admin's choice
      const mine = ++pSeq; const wheelNow = pW.value;
      try {
        const r = await api('/admin/wheels/' + (wheelNow === 'REFERRAL' ? 'referral' : 'main') + '/prizes');
        if (mine !== pSeq) return; // a newer choice of wheel won
        const keep = pSel.value;
        pList = (r.items || []).filter(p => p.type !== 'NOTHING' && !p.deletedAt); pFor = wheelNow;
        pSel.replaceChildren(...pList.map(p => h('option', { value: p.id, text: (p.isOffer ? '💎 ' : '') + p.label + ' — ' + prizeValue(p) })));
        if (pList.some(p => p.id === keep)) pSel.value = keep;
      } catch (e) { if (mine === pSeq) pSel.replaceChildren(h('option', { value: '', text: (e && e.message) || 'تعذّر تحميل الجوائز' })); }
    };
    pW.addEventListener('change', fillPrizes); fillPrizes();
    const fPrize = grantForm(u, 'PRIZE', '🎁 منح جائزة أو عرض', 'تُسلَّم الجائزة كما لو فاز بها (VIP حقيقي، خصم، نقاط، أو هدية بانتظار التسليم)، وتُحسب من كميتها وحدّ فائزيها.',
      [fld('العجلة', pW), fld('الجائزة', pSel)],
      () => { const p = pList.find(x => x.id === pSel.value); if (!p) throw new Error('اختر جائزة.'); return { kind: p.isOffer ? 'OFFER' : 'PRIZE', wheel: pW.value, prizeId: p.id }; },
      b => 'منح «' + ((pList.find(x => x.id === b.prizeId) || {}).label || '') + '»', reload);
    const credits = card('سجل المشاركات', table(['التاريخ', 'العجلة', 'العدد', 'المستخدم منها', 'المصدر', 'السبب', 'تنتهي'],
      (s.credits || []).map(c => [fmtDT(c.createdAt), WHEEL_L[c.wheel] || c.wheel, fmt(c.quantity), fmt(c.usedCount), CSRC_L[c.source] || c.source, c.reason || '—', c.expiresAt ? fmtDT(c.expiresAt) : 'لا تنتهي']), 'لا توجد مشاركات بعد'));
    const rewards = card('جوائزه الأخيرة', table(['التاريخ', 'العجلة', 'الجائزة', 'القيمة', 'حالة التسليم', 'VIP بعد الفوز', 'نوع العملية', 'رقم العملية', ''],
      (s.rewards || []).map(r => rewardRow(r, reload, false)), 'لم يربح جوائز بعد', 'wwin-table'));
    out.replaceChildren(head, card('المنح الفردي', hint('كل منح يحتاج سبباً، ويُسجَّل باسم المسؤول في «سجل التدقيق». الضغط المكرر أو إعادة المحاولة بعد انقطاع الشبكة لا يكرر المنح.'), fSpins, fPts, fVip, fPrize), credits, rewards);
  }

  async function tabControl() {
    const out = h('div', { class: 'wgrid', id: 'ctlOut' });
    const who = inp('who', 'text', S.controlUser || '', { placeholder: 'معرّف المستخدم أو بريده الإلكتروني', dir: 'ltr', 'aria-label': 'المستخدم' });
    const form = h('form', { class: 'toolbar wtool', id: 'ctlFind', novalidate: true }, who, h('button', { type: 'submit', class: 'primary', 'data-act': 'find-user' }, 'فتح'));
    form.addEventListener('submit', e => { e.preventDefault(); const v = who.value.trim(); if (!v) return toast('اكتب معرّف المستخدم أو بريده', 'err'); S.controlUser = v; showUser(v, out); });
    if (S.controlUser) showUser(S.controlUser, out);
    return h('div', { class: 'wgrid' }, card('🎛️ التحكم الفردي', hint('افتح مستخدماً بمعرّفه أو بريده (أو من زر «تحكم» في جدول المشاركين) لترى إحالاته ومشاركاته وجوائزه، وتمنحه مشاركة أو نقاطاً أو VIP أو جائزة أو عرضاً.'), form), out);
  }

  async function tabBoard() {
    const res = await api('/admin/wheels/referral/config'); const c = res.config, lb = c.leaderboard || {};
    let ranks = (c.rankPrizes || []).map(r => ({ rank: r.rank, points: String(r.points), label: r.label || '' })).sort((a, b) => a.rank - b.rank);
    const rankBox = h('div', { class: 'wranks' });
    const drawRanks = () => rankBox.replaceChildren(table(['المركز', 'نقاط الجائزة', 'وصف (اختياري)', ''], ranks.map((r, i) => [
      h('input', { type: 'number', min: '1', max: '100', step: '1', value: r.rank, 'aria-label': 'المركز', 'data-f': 'rank', on: { input: e => { r.rank = Number(e.target.value); } } }),
      h('input', { type: 'number', min: '0', step: '1', value: r.points, 'aria-label': 'النقاط', 'data-f': 'points', on: { input: e => { r.points = e.target.value; } } }),
      h('input', { type: 'text', maxlength: '80', value: r.label, 'aria-label': 'الوصف', 'data-f': 'label', on: { input: e => { r.label = e.target.value; } } }),
      h('button', { type: 'button', class: 'act danger', 'data-act': 'remove-rank', on: { click: () => { ranks.splice(i, 1); drawRanks(); } } }, 'حذف')]), 'لا توجد جوائز مراكز بعد'));
    const form = h('form', { class: 'wform', id: 'boardCfg', novalidate: true },
      h('div', { class: 'wchecks' }, chk('lbEnabled', lb.enabled !== false, 'لوحة المتصدرين ظاهرة في التطبيق')),
      h('div', { class: 'grid-3 wgr' },
        fld('حجم اللوحة (عدد المعروضين)', inp('lbSize', 'number', lb.size == null ? 10 : lb.size, { min: '1', max: '100', step: '1' })),
        fld('عدد الفائزين', inp('lbWinners', 'number', lb.winnersCount == null ? 3 : lb.winnersCount, { min: '0', max: '100', step: '1' })),
        fld('من يرى اللوحة', sel('lbVisibility', [['ALL', 'الجميع'], ['PARTICIPANTS', 'المشاركون فقط']], lb.visibility === 'PARTICIPANTS' ? 'PARTICIPANTS' : 'ALL')),
        fld('بداية المسابقة', inp('lbStart', 'datetime-local', toLocalInput(lb.periodStart)), 'بتوقيت جهازك'),
        fld('نهاية المسابقة', inp('lbEnd', 'datetime-local', toLocalInput(lb.periodEnd)), 'عند النهاية يوزّع الخادم الجوائز تلقائيًا مرة واحدة')),
      h('h4', { text: 'جوائز المراكز' }), rankBox,
      h('div', { class: 'wline' }, h('button', { type: 'button', class: 'act', 'data-act': 'add-rank', on: { click: () => { ranks.push({ rank: ranks.reduce((m, r) => Math.max(m, Number(r.rank) || 0), 0) + 1, points: '0', label: '' }); drawRanks(); } } }, '＋ إضافة مركز')),
      h('div', { class: 'wsave' }, h('button', { type: 'submit', class: 'primary', 'data-act': 'save-config' }, 'حفظ إعدادات المسابقة')));
    drawRanks();
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      try {
        const seen = new Set(); for (const r of ranks) { const k = Number(r.rank); if (!(k >= 1 && k <= 100)) throw new Error('المركز يجب أن يكون بين 1 و100'); if (seen.has(k)) throw new Error('المركز ' + k + ' مكرر'); seen.add(k); }
        await saveRef(Object.assign({}, c, {
          leaderboard: { enabled: q(form, 'lbEnabled').checked, size: numOf(form, 'lbSize'), winnersCount: numOf(form, 'lbWinners'), visibility: q(form, 'lbVisibility').value, periodStart: fromLocalInput(q(form, 'lbStart').value), periodEnd: fromLocalInput(q(form, 'lbEnd').value) },
          rankPrizes: ranks.map(r => ({ rank: Number(r.rank), points: intStr(r.points), label: String(r.label || '').trim() })),
        }));
        toast('تم حفظ إعدادات المسابقة', 'success'); render();
      } catch (e) { fail(e); }
    });
    const live = h('div', null, loading());
    (async () => {
      try {
        const l = await api('/admin/wheels/referral/leaderboard');
        live.replaceChildren(h('p', { class: 'whint', text: 'الفترة: ' + fmtDT(l.periodStart) + ' ← ' + fmtDT(l.periodEnd) + ' — تتحدّث تلقائيًا مع كل دعوة مؤهلة.' }),
          table(['المركز', 'المستخدم', 'الدعوات المؤهلة'], (l.entries || []).map(r => [fmt(r.rank), userCell(r), fmt(r.invites)]), 'لا توجد دعوات مؤهلة داخل فترة المسابقة بعد'));
      } catch (e) { live.replaceChildren(warnBox(e)); }
    })();
    const awards = h('div', null, loading()); const ast = { page: 1 };
    const loadAwards = async () => {
      try {
        const a = await api('/admin/wheels/referral/awards' + qs({ page: ast.page, pageSize: PAGE }));
        awards.replaceChildren(table(['التاريخ', 'المسابقة', 'المركز', 'المستخدم', 'الدعوات', 'النقاط', 'الوصف'], (a.items || []).map(r => [fmtDT(r.createdAt), r.contestKey, fmt(r.rank), userCell(r), fmt(r.invites), fmt(r.points), r.label || '—']), 'لم تُوزَّع جوائز بعد'), pager(a.total || 0, ast.page, p => { ast.page = p; loadAwards(); }));
      } catch (e) { awards.replaceChildren(warnBox(e)); }
    };
    loadAwards();
    return h('div', { class: 'wgrid' },
      card('إعدادات مسابقة المتصدرين', hint('ترتيب أكثر المستخدمين دعوةً (دعوات مؤهلة فقط: المدعو سجّل وأكّد بريده وفق شروط الإدارة). يرى المستخدمون اسمًا مختصرًا فقط، لا بريدًا ولا معرّفًا.'), form),
      card('الترتيب الحالي', live), card('الجوائز الموزَّعة', awards));
  }

  async function tabInvites() {
    const st = { page: 1, status: '' }; const body = h('div', null, loading());
    const statusSel = sel('status', [['', 'كل الحالات'], ['PENDING', 'معلّقة'], ['QUALIFIED', 'مؤهلة'], ['REJECTED', 'مرفوضة']], '', { 'aria-label': 'الحالة' });
    async function load() {
      try {
        const r = await api('/admin/wheels/referral/invites' + qs({ page: st.page, pageSize: PAGE, status: st.status }));
        body.replaceChildren(table(['التاريخ', 'الداعي', 'المدعو', 'الحالة', 'السبب', ''], (r.items || []).map(i => [fmtDT(i.createdAt), userCell(i.referrer || {}),
          h('div', null, userCell(i.referee || {}), i.referee && i.referee.emailVerified ? badge('البريد مؤكد', 'green') : badge('البريد غير مؤكد', 'warn')),
          h('div', null, badge((INV_L[i.status] || [i.status, 'gray'])[0], (INV_L[i.status] || [0, 'gray'])[1]), i.isLegacy ? badge('قديمة', 'gray') : null),
          i.rejectReason || '—',
          i.status === 'REJECTED' ? '' : h('button', { type: 'button', class: 'act danger', 'data-act': 'reject', 'data-id': i.id, on: { click: async () => {
            const reason = await askReason('رفض دعوة', 'سبب الرفض (إجباري)'); if (reason === null) return; if (!reason) return toast('سبب الرفض مطلوب', 'err');
            try { await api('/admin/wheels/referral/invites/' + encodeURIComponent(i.id) + '/reject', { method: 'POST', body: { reason } }); toast('تم رفض الدعوة واستُبعدت من الاحتساب', 'success'); load(); } catch (e) { fail(e); } } } }, 'رفض')]),
        'لا توجد دعوات'), pager(r.total || 0, st.page, p => { st.page = p; load(); }));
      } catch (e) { body.replaceChildren(warnBox(e)); }
    }
    statusSel.addEventListener('change', () => { st.status = statusSel.value; st.page = 1; load(); });
    load();
    return card('الدعوات', hint('الدعوة تُحتسب فقط إن سجّل المدعو وأكّد بريده وحقّق شروط الإدارة ولم تكن مكررة أو ذاتية. يمكنك رفض دعوة مشبوهة مع ذكر السبب؛ يُسجَّل ذلك في سجل الإدارة.'), h('div', { class: 'toolbar wtool' }, statusSel), body);
  }

  const TAB_FN = { overview: tabOverview, main: tabMain, referral: tabReferral, offers: tabOffers, participants: tabParticipants, winners: tabWinners, control: tabControl, board: tabBoard, invites: tabInvites };

  async function render() {
    const root = document.getElementById('wheelsRoot'); if (!root) return;
    const my = ++S.token;
    const bar = h('div', { class: 'wtabs', role: 'tablist' }, TABS.map(t => h('button', { type: 'button', role: 'tab', class: 'wtab' + (t[0] === S.tab ? ' on' : ''), 'aria-selected': String(t[0] === S.tab), 'data-tab': t[0], on: { click: () => { S.tab = t[0]; render(); } } }, t[1])));
    const body = h('div', { class: 'wbody', id: 'wBody' }, loading());
    root.replaceChildren(h('h2', { class: 'wtitle', text: 'إدارة العجلات – Wheel Management' }), bar, body);
    try {
      const el = await TAB_FN[S.tab]();
      if (my === S.token) body.replaceChildren(el);
    } catch (e) {
      if (my === S.token) body.replaceChildren(card('تعذّر التحميل', warnBox(e), h('button', { type: 'button', class: 'primary', on: { click: render } }, 'إعادة المحاولة')));
    }
  }

  window.loadWheels = render;
})();
