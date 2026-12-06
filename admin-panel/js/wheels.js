/* TIKBOZ Admin — «إدارة العجلات والمسابقات»
   The main lucky wheel, the independent referral wheel (+ its schedule), the inviters leaderboard contest, the invites list.
   Everything is a thin client of /api/admin/wheels/* and /api/admin/wheel/prizes: the SERVER enforces authentication, the
   `wheels` permission, validation, odds and the audit log. Nothing here decides a prize, and no secret is kept here.
   Data coming from the API is only ever inserted as text (never as HTML). Loaded after admin.js (uses its api() / toast()). */
(function () {
  'use strict';
  if (typeof api !== 'function' || typeof toast !== 'function') return;

  const PAGE = 25;
  const STATE_L = { DISABLED: ['معطّلة', 'gray'], NOT_STARTED: ['لم تبدأ بعد', 'warn'], ENDED: ['انتهت', 'red'], OPEN: ['مفتوحة الآن', 'green'], CLOSED: ['مغلقة — بانتظار الموعد التالي', 'blue'] };
  const TYPE_L = { POINTS: 'نقاط', GIFT: 'هدية', NOTHING: 'حظ أوفر' };
  const SCH_L = { ALWAYS: 'متاحة دائماً خلال الفعالية', DAILY: 'يومياً', EVERY_N_DAYS: 'كل عدد من الأيام', WEEKLY: 'أسبوعياً', CUSTOM: 'مواعيد مخصصة' };
  const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const INV_L = { PENDING: ['معلّقة', 'warn'], QUALIFIED: ['مؤهلة', 'green'], REJECTED: ['مرفوضة', 'red'] };
  const ZONES = ['UTC', 'Africa/Algiers', 'Africa/Cairo', 'Africa/Casablanca', 'Africa/Tunis', 'Europe/Paris', 'Europe/London', 'Asia/Riyadh', 'Asia/Dubai', 'Asia/Baghdad', 'America/New_York'];
  const TABS = [['overview', '📊 نظرة عامة'], ['main', '🎡 العجلة الرئيسية'], ['referral', '🤝 عجلة الإحالة'], ['board', '🏆 المتصدرون والمسابقة'], ['invites', '📨 الدعوات']];
  const S = { tab: 'overview', token: 0 };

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
  const pad = n => String(n).padStart(2, '0');
  const toLocalInput = iso => { if (!iso) return ''; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const fromLocalInput = v => { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
  const dayStart = v => (v ? new Date(v + 'T00:00:00').toISOString() : '');
  const dayEnd = v => (v ? new Date(v + 'T23:59:59.999').toISOString() : '');
  const intStr = v => String(Math.max(0, Math.floor(Number(v) || 0)));
  const qs = o => { const p = new URLSearchParams(); for (const k of Object.keys(o)) if (o[k] !== '' && o[k] != null) p.set(k, o[k]); const s = p.toString(); return s ? '?' + s : ''; };

  const kpi = (label, value, id) => h('div', { class: 'kpi' }, h('div', { class: 'kpi-label', text: label }), h('div', { class: 'kpi-value', text: value, id }));
  const badge = (text, kind) => h('span', { class: 'badge ' + (kind || 'gray'), text });
  const stateBadge = s => { const x = STATE_L[s] || [s || '—', 'gray']; return badge(x[0], x[1]); };
  const card = (title, ...kids) => h('div', { class: 'card wcard' }, title ? h('h3', { text: title }) : null, ...kids);
  const hint = text => h('p', { class: 'whint', text });
  const table = (heads, rows, empty) => h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, heads.map(x => h('th', { text: x })))),
    h('tbody', null, rows.length ? rows.map(r => h('tr', null, r.map(c => h('td', null, c)))) : h('tr', null, h('td', { colspan: heads.length, class: 'muted', text: empty || 'لا توجد بيانات بعد' })))));
  const fld = (label, control, note, extra) => h('label', Object.assign({ class: 'wfld' }, extra || {}), h('span', { text: label }), control, note ? h('small', { text: note }) : null);
  const inp = (name, type, value, attrs) => h('input', Object.assign({ name, type, value: value == null ? '' : value }, attrs || {}));
  const chk = (name, checked, label) => h('label', { class: 'wchk' }, h('input', { type: 'checkbox', name, checked: !!checked }), h('span', { text: label }));
  const sel = (name, options, value, attrs) => { const el = h('select', Object.assign({ name }, attrs || {}), options.map(o => h('option', { value: o[0], text: o[1] }))); el.value = value; return el; };
  const q = (root, name) => root.querySelector('[name="' + name + '"]');
  const numOf = (root, name) => { const v = q(root, name).value; return v === '' ? undefined : Number(v); };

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

  // ------------------------------------------------------------------ prizes editor (main wheel + referral wheel share it)
  function prizesCard({ title, note, list, create, item, tag }) {
    const body = h('div', { class: 'wprizes', 'data-prizes': tag });
    const box = card(title, hint(note), body);
    const editRow = p => {
      const row = h('tr', { 'data-id': p.id || '' });
      const f = (name, el) => { el.dataset.f = name; return el; };
      const label = f('label', inp('label', 'text', p.label, { maxlength: '80', 'aria-label': 'اسم الجائزة', placeholder: 'اسم الجائزة' }));
      const type = f('type', sel('type', Object.keys(TYPE_L).map(k => [k, TYPE_L[k]]), p.type || 'POINTS', { 'aria-label': 'النوع' }));
      const points = f('points', inp('points', 'number', p.points == null ? 0 : p.points, { min: '0', step: '1', 'aria-label': 'النقاط' }));
      const gift = f('giftText', inp('giftText', 'text', p.giftText || '', { maxlength: '200', 'aria-label': 'نص الهدية', placeholder: 'للهدية فقط' }));
      const weight = f('weight', inp('weight', 'number', p.weight == null ? 10 : p.weight, { min: '0', max: '100000', step: '1', 'aria-label': 'الوزن' }));
      const color = f('color', inp('color', 'color', p.color || '#7c4dff', { 'aria-label': 'اللون' }));
      const active = f('isActive', h('input', { type: 'checkbox', name: 'isActive', checked: p.isActive !== false, 'aria-label': 'مفعّلة' }));
      const syncType = () => { points.disabled = type.value === 'NOTHING'; gift.disabled = type.value !== 'GIFT'; if (type.value === 'NOTHING') points.value = '0'; };
      type.addEventListener('change', syncType); syncType();
      const read = () => ({ label: label.value.trim(), type: type.value, points: intStr(points.value), giftText: type.value === 'GIFT' ? gift.value.trim() : '', weight: Math.floor(Number(weight.value)), color: color.value, isActive: active.checked });
      const check = d => { if (!d.label) throw new Error('اسم الجائزة مطلوب'); if (!(d.weight >= 0 && d.weight <= 100000)) throw new Error('الوزن يجب أن يكون بين 0 و100000'); if (d.type === 'GIFT' && !d.giftText) throw new Error('اكتب نص الهدية'); };
      const actions = p.id
        ? h('div', { class: 'wact' },
          h('button', { type: 'button', class: 'act success', 'data-act': 'save', on: { click: async () => { try { const d = read(); check(d); await api(item(p.id), { method: 'PUT', body: d }); toast('تم حفظ الجائزة', 'success'); await load(); } catch (e) { fail(e); } } } }, 'حفظ'),
          h('button', { type: 'button', class: 'act danger', 'data-act': 'delete', on: { click: async () => { if (!(await confirmBox('حذف جائزة', 'سيتم حذف «' + p.label + '». إن كانت قد فازت بها لفات سابقة فستُعطَّل فقط للحفاظ على السجل.', 'حذف', true))) return; try { const r = await api(item(p.id), { method: 'DELETE' }); toast(r && r.softDeleted ? 'عُطّلت الجائزة (لها لفات سابقة)' : 'تم حذف الجائزة', 'success'); await load(); } catch (e) { fail(e); } } } }, 'حذف'))
        : h('div', { class: 'wact' }, h('button', { type: 'button', class: 'primary', 'data-act': 'add', on: { click: async () => { try { const d = read(); check(d); await api(create, { method: 'POST', body: d }); toast('تمت إضافة الجائزة', 'success'); await load(); } catch (e) { fail(e); } } } }, '＋ إضافة'));
      row.append(h('td', null, label), h('td', null, type), h('td', null, points), h('td', null, gift), h('td', null, weight),
        h('td', { class: 'wchance', text: p.id ? (Number(p.chancePct || 0).toFixed(2).replace(/\.?0+$/, '') || '0') + '%' : '—' }), h('td', null, color), h('td', null, active), h('td', null, actions));
      return row;
    };
    async function load() {
      try {
        const r = await api(list); const items = r.items || [];
        const act = items.filter(i => i.isActive); const total = act.reduce((s, i) => s + Math.max(0, Number(i.weight) || 0), 0);
        const warn = !act.length ? h('p', { class: 'wwarn', text: '⚠️ لا توجد جائزة مفعّلة: لن تعمل العجلة حتى تضيف جائزة واحدة على الأقل.' }) : (total === 0 ? h('p', { class: 'wwarn', text: '⚠️ مجموع أوزان الجوائز المفعّلة صفر.' }) : null);
        body.replaceChildren(warn, h('div', { class: 'table-wrap' }, h('table', { class: 'wprize-table' },
          h('thead', null, h('tr', null, ['الاسم', 'النوع', 'النقاط', 'نص الهدية', 'الوزن', 'الاحتمال', 'اللون', 'مفعّلة', ''].map(x => h('th', { text: x })))),
          h('tbody', null, items.map(editRow), editRow({ isActive: true })))),
        h('p', { class: 'whint', text: 'مجموع أوزان الجوائز المفعّلة: ' + fmt(total) + ' — الاحتمال = وزن الجائزة ÷ هذا المجموع، ويحسبه الخادم عند كل لفة. الصف الأخير لإضافة جائزة جديدة.' }));
      } catch (e) { body.replaceChildren(h('p', { class: 'wwarn', text: (e && e.message) || 'تعذّر تحميل الجوائز' })); }
    }
    load();
    return box;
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
      } catch (e) { body.replaceChildren(h('p', { class: 'wwarn', text: (e && e.message) || 'تعذّر التحميل' })); }
    }
    const bar = h('div', { class: 'toolbar wtool' }, qIn, h('label', { class: 'wdate' }, h('span', { text: 'من' }), fromIn), h('label', { class: 'wdate' }, h('span', { text: 'إلى' }), toIn),
      h('button', { type: 'button', class: 'primary', 'data-act': 'search', on: { click: go } }, 'بحث'),
      h('button', { type: 'button', class: 'act', 'data-act': 'csv', on: { click: async () => { try { await downloadCsv(csv + qs({ from: dayStart(fromIn.value), to: dayEnd(toIn.value) }), csvName); } catch (e) { fail(e); } } } }, '⬇️ تصدير CSV'));
    qIn.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    load();
    return card(title, bar, body);
  }
  const userCell = r => h('div', { class: 'wuser' }, h('b', { text: r.name || '—' }), h('small', { dir: 'ltr', text: r.email || r.userId || '' }));

  function statsCard(title, path, extraKpis) {
    const body = h('div', null, h('p', { class: 'muted', text: 'جاري التحميل…' }));
    (async () => {
      try {
        const s = await api(path);
        body.replaceChildren(
          h('div', { class: 'wcards' }, kpi('المشاركون', fmt(s.participants)), kpi('عدد اللفات', fmt(s.totalSpins)), kpi('النقاط الموزّعة', fmt(s.totalPointsDistributed)), ...(extraKpis ? extraKpis(s) : [])),
          h('div', { class: 'grid-2 wstats' },
            h('div', null, h('h4', { text: 'الأكثر لفًّا' }), table(['المستخدم', 'اللفات', 'النقاط'], (s.perUser || []).slice(0, 10).map(r => [userCell(r), fmt(r.spins), fmt(r.points)]))),
            h('div', null, h('h4', { text: 'الجوائز الأكثر فوزًا' }), table(['الجائزة', 'مرات الفوز', 'النقاط'], (s.topPrizes || []).slice(0, 10).map(r => [r.label || '—', fmt(r.wins), fmt(r.points)])))));
      } catch (e) { body.replaceChildren(h('p', { class: 'wwarn', text: (e && e.message) || 'تعذّر تحميل الإحصاءات' })); }
    })();
    return card(title, body);
  }

  // ------------------------------------------------------------------ tabs
  async function tabOverview() {
    const o = await api('/admin/wheels/overview'); const m = o.main || {}, r = o.referral || {};
    const go = tab => () => { S.tab = tab; render(); };
    const when = r.state === 'OPEN' ? 'تُغلق: ' + fmtDT(r.closesAt) : (r.nextOpenAt ? 'الفتح القادم: ' + fmtDT(r.nextOpenAt) : '');
    return h('div', { class: 'wgrid' },
      card('🎡 العجلة الرئيسية', h('div', { class: 'wline' }, stateBadge(m.state), m.startsAt ? h('span', { class: 'muted', text: 'من ' + fmtDT(m.startsAt) }) : null, m.endsAt ? h('span', { class: 'muted', text: 'حتى ' + fmtDT(m.endsAt) }) : null, h('button', { type: 'button', class: 'act', 'data-go': 'main', on: { click: go('main') } }, 'إدارة')),
        h('div', { class: 'wcards' }, kpi('المشاركون', fmt(m.participants)), kpi('عدد اللفات', fmt(m.totalSpins)), kpi('النقاط الموزّعة', fmt(m.totalPointsDistributed)))),
      card('🤝 عجلة الإحالة', h('div', { class: 'wline' }, stateBadge(r.state), r.label ? h('span', { class: 'muted', text: r.label }) : null, when ? h('span', { class: 'muted', text: when }) : null, h('button', { type: 'button', class: 'act', 'data-go': 'referral', on: { click: go('referral') } }, 'إدارة')),
        h('div', { class: 'wcards' }, kpi('الدعوات المطلوبة للّفة', fmt(r.requiredInvites)), kpi('المشاركون', fmt(r.participants)), kpi('عدد اللفات', fmt(r.totalSpins)), kpi('النقاط الموزّعة', fmt(r.totalPointsDistributed)))),
      hint('العجلتان مستقلتان: لكل واحدة جوائزها وإعداداتها وسجلها. كل تعديل يُسجَّل في «سجلات الإدارة» ويُحسب الفوز في الخادم فقط.'));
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
        fld('حدّ الاحتفال (نقاط)', inp('confettiThreshold', 'number', c.confettiThreshold, { min: '0', step: '1' }), 'تظهر القصاصات الملوّنة عند الفوز بهذا المقدار أو أكثر')),
      h('div', { class: 'wsave' }, h('button', { type: 'submit', class: 'primary', 'data-act': 'save-config' }, 'حفظ إعدادات العجلة')));
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      try {
        const r = await api('/admin/wheels/main/config', { method: 'PUT', body: { enabled: q(form, 'enabled').checked, startsAt: fromLocalInput(q(form, 'startsAt').value), endsAt: fromLocalInput(q(form, 'endsAt').value),
          dailySpinsLimit: numOf(form, 'dailySpinsLimit'), periodHours: numOf(form, 'periodHours'), maxTotalSpinsPerUser: numOf(form, 'maxTotalSpinsPerUser'), maxExtraSpinsPerDay: numOf(form, 'maxExtraSpinsPerDay'), confettiThreshold: numOf(form, 'confettiThreshold') } });
        toast('تم حفظ إعدادات العجلة الرئيسية', 'success');
        const n = r.config || {}; q(form, 'enabled').checked = !!n.enabled; q(form, 'startsAt').value = toLocalInput(n.startsAt); q(form, 'endsAt').value = toLocalInput(n.endsAt);
      } catch (e) { fail(e); }
    });
    return h('div', { class: 'wgrid' },
      card('إعدادات العجلة الرئيسية', hint('المنطق كله في الخادم: التفعيل، التواريخ، عدد اللفات لكل فترة، وحدّ اللفات الإجمالي. الطلب المكرَّر (نفس requestId) يُرجع النتيجة نفسها دون دفع مرتين.'), form),
      prizesCard({ title: 'جوائز العجلة الرئيسية', note: 'الاسم، النوع (نقاط / هدية / حظ أوفر)، القيمة، والوزن الذي يحدد نسبة الفوز. تغيير الوزن يسري على اللفة التالية.', list: '/admin/wheel/prizes', create: '/admin/wheel/prizes', item: id => '/admin/wheel/prizes/' + encodeURIComponent(id), tag: 'main' }),
      statsCard('إحصاءات العجلة الرئيسية', '/admin/wheels/main/stats'),
      spinsCard({ title: 'سجل اللفات', path: '/admin/wheels/main/spins', csv: '/admin/wheels/main/export.csv', csvName: 'tikboz-lucky-wheel.csv',
        cols: ['التاريخ', 'المستخدم', 'الجائزة', 'النوع', 'النقاط', 'لفة إضافية'],
        row: r => [fmtDT(r.createdAt), userCell(r), r.prize || '—', TYPE_L[r.prizeType] || r.prizeType, fmt(r.points), r.isExtraSpin ? 'نعم' : 'لا'] }));
  }

  // The referral config is edited from two tabs; each one sends the COMPLETE object (nested parts are replaced by the server).
  async function saveRef(cfg) {
    const r = await api('/admin/wheels/referral/config', { method: 'PUT', body: cfg });
    return r;
  }

  async function tabReferral() {
    const res = await api('/admin/wheels/referral/config'); const c = res.config, sc = c.schedule || {}, el = c.eligibility || {};
    let custom = (sc.customTimes || []).slice();
    const customBox = h('div', { class: 'wcustom' });
    const drawCustom = () => customBox.replaceChildren(...custom.map((iso, i) => h('span', { class: 'wtag', 'data-iso': iso }, fmtDT(iso), h('button', { type: 'button', 'aria-label': 'حذف الموعد', on: { click: () => { custom.splice(i, 1); drawCustom(); } } }, '×'))));
    const labelOut = h('p', { class: 'whint', id: 'refScheduleLabel', text: res.scheduleLabel ? 'ما يراه المستخدم: ' + res.scheduleLabel : '' });
    const type = sel('schType', Object.keys(SCH_L).map(k => [k, SCH_L[k]]), sc.type || 'ALWAYS');
    const addAt = inp('customAdd', 'datetime-local', '', { 'aria-label': 'موعد جديد' });
    const only = (types, ...kids) => h('div', { class: 'wonly', 'data-for': types }, ...kids);
    const form = h('form', { class: 'wform', id: 'refCfg', novalidate: true },
      h('div', { class: 'wchecks' }, chk('enabled', c.enabled, 'عجلة الإحالة مفعّلة')),
      h('div', { class: 'grid-3 wgr' },
        fld('العنوان', inp('title', 'text', c.title, { maxlength: '80' })),
        fld('الدعوات المؤهلة المطلوبة لكل لفة', inp('requiredInvites', 'number', c.requiredInvites, { min: '1', step: '1' }), 'كل لفة تستهلك هذا العدد من الدعوات، ويبقى الإجمالي التاريخي محفوظًا'),
        fld('أقصى لفات لكل مستخدم في الجولة (0 = بلا حد)', inp('maxSpinsPerUserPerRound', 'number', c.maxSpinsPerUserPerRound, { min: '0', step: '1' })),
        fld('تبدأ في (اختياري)', inp('startsAt', 'datetime-local', toLocalInput(c.startsAt)), 'بتوقيت جهازك'),
        fld('تنتهي في (اختياري)', inp('endsAt', 'datetime-local', toLocalInput(c.endsAt)), 'بتوقيت جهازك')),
      fld('وصف يظهر للمستخدم', h('textarea', { name: 'description', rows: '2', maxlength: '400', value: c.description || '' }), null, { class: 'wfld wide' }),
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
      h('div', { class: 'wsave' }, h('button', { type: 'submit', class: 'primary', 'data-act': 'save-config' }, 'حفظ إعدادات عجلة الإحالة')));
    const vis = () => form.querySelectorAll('.wonly').forEach(n => n.classList.toggle('hidden', !n.dataset.for.split(' ').includes(type.value)));
    type.addEventListener('change', vis); vis(); drawCustom();
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      try {
        const next = Object.assign({}, c, {
          enabled: q(form, 'enabled').checked, title: q(form, 'title').value.trim(), description: q(form, 'description').value.trim(), requiredInvites: numOf(form, 'requiredInvites'), maxSpinsPerUserPerRound: numOf(form, 'maxSpinsPerUserPerRound'),
          startsAt: fromLocalInput(q(form, 'startsAt').value), endsAt: fromLocalInput(q(form, 'endsAt').value),
          eligibility: { minCompletedTasks: numOf(form, 'minCompletedTasks'), minAccountAgeHours: numOf(form, 'minAccountAgeHours'), blockSameIp: q(form, 'blockSameIp').checked, blockSameDevice: q(form, 'blockSameDevice').checked },
          schedule: { type: type.value, intervalDays: numOf(form, 'intervalDays'), weekday: numOf(form, 'weekday'), timeOfDay: q(form, 'timeOfDay').value.trim() || '20:00', timezone: q(form, 'timezone').value.trim() || 'UTC', windowMinutes: numOf(form, 'windowMinutes'), anchorAt: fromLocalInput(q(form, 'anchorAt').value), customTimes: custom.slice(), label: q(form, 'schLabel').value.trim() },
        });
        const r = await saveRef(next);
        toast('تم حفظ إعدادات عجلة الإحالة', 'success');
        labelOut.textContent = r.scheduleLabel ? 'ما يراه المستخدم: ' + r.scheduleLabel : '';
      } catch (e) { fail(e); }
    });
    return h('div', { class: 'wgrid' },
      card('إعدادات عجلة الإحالة', hint('عجلة مستقلة عن الرئيسية. يستهلك المستخدم عددًا من دعواته المؤهلة عند كل لفة؛ يُحتفظ بإجمالي الدعوات التاريخي، فمن لديه 250 دعوة مؤهلة والمطلوب 100 وقد استهلك 200 يبقى له 50 متاحة (لفة واحدة بعد 50 دعوة أخرى).'), form),
      prizesCard({ title: 'جوائز عجلة الإحالة', note: 'تُدار مثل جوائز العجلة الرئيسية، لكنها منفصلة تمامًا. لا يمكن تشغيل العجلة قبل إضافة جائزة مفعّلة واحدة على الأقل.', list: '/admin/wheels/referral/prizes', create: '/admin/wheels/referral/prizes', item: id => '/admin/wheels/referral/prizes/' + encodeURIComponent(id), tag: 'referral' }),
      statsCard('إحصاءات عجلة الإحالة', '/admin/wheels/referral/stats', s => [kpi('دعوات مستهلكة', fmt(s.totalInvitesConsumed)), kpi('دعوات مؤهلة', fmt(s.invites && s.invites.QUALIFIED)), kpi('دعوات معلّقة', fmt(s.invites && s.invites.PENDING)), kpi('دعوات مرفوضة', fmt(s.invites && s.invites.REJECTED))]),
      spinsCard({ title: 'سجل لفات عجلة الإحالة', path: '/admin/wheels/referral/spins', csv: '/admin/wheels/referral/export.csv', csvName: 'tikboz-referral-wheel.csv',
        cols: ['التاريخ', 'المستخدم', 'الجائزة', 'النقاط', 'دعوات مستهلكة', 'الجولة'],
        row: r => [fmtDT(r.createdAt), userCell(r), r.prize || '—', fmt(r.points), fmt(r.invitesConsumed), r.roundKey && r.roundKey !== 'always' ? fmtDT(r.roundKey) : '—'] }));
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
    const live = h('div', null, h('p', { class: 'muted', text: 'جاري التحميل…' }));
    (async () => {
      try {
        const l = await api('/admin/wheels/referral/leaderboard');
        live.replaceChildren(h('p', { class: 'whint', text: 'الفترة: ' + fmtDT(l.periodStart) + ' ← ' + fmtDT(l.periodEnd) + ' — تتحدّث تلقائيًا مع كل دعوة مؤهلة.' }),
          table(['المركز', 'المستخدم', 'الدعوات المؤهلة'], (l.entries || []).map(r => [fmt(r.rank), userCell(r), fmt(r.invites)]), 'لا توجد دعوات مؤهلة داخل فترة المسابقة بعد'));
      } catch (e) { live.replaceChildren(h('p', { class: 'wwarn', text: (e && e.message) || 'تعذّر التحميل' })); }
    })();
    const awards = h('div', null, h('p', { class: 'muted', text: 'جاري التحميل…' })); const ast = { page: 1 };
    const loadAwards = async () => {
      try {
        const a = await api('/admin/wheels/referral/awards' + qs({ page: ast.page, pageSize: PAGE }));
        awards.replaceChildren(table(['التاريخ', 'المسابقة', 'المركز', 'المستخدم', 'الدعوات', 'النقاط', 'الوصف'], (a.items || []).map(r => [fmtDT(r.createdAt), r.contestKey, fmt(r.rank), userCell(r), fmt(r.invites), fmt(r.points), r.label || '—']), 'لم تُوزَّع جوائز بعد'), pager(a.total || 0, ast.page, p => { ast.page = p; loadAwards(); }));
      } catch (e) { awards.replaceChildren(h('p', { class: 'wwarn', text: (e && e.message) || 'تعذّر التحميل' })); }
    };
    loadAwards();
    return h('div', { class: 'wgrid' },
      card('إعدادات مسابقة المتصدرين', hint('ترتيب أكثر المستخدمين دعوةً (دعوات مؤهلة فقط: المدعو سجّل وأكّد بريده وفق شروط الإدارة). يرى المستخدمون اسمًا مختصرًا فقط، لا بريدًا ولا معرّفًا.'), form),
      card('الترتيب الحالي', live), card('الجوائز الموزَّعة', awards));
  }

  async function tabInvites() {
    const st = { page: 1, status: '' }; const body = h('div');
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
      } catch (e) { body.replaceChildren(h('p', { class: 'wwarn', text: (e && e.message) || 'تعذّر التحميل' })); }
    }
    statusSel.addEventListener('change', () => { st.status = statusSel.value; st.page = 1; load(); });
    load();
    return card('الدعوات', hint('الدعوة تُحتسب فقط إن سجّل المدعو وأكّد بريده وحقّق شروط الإدارة ولم تكن مكررة أو ذاتية. يمكنك رفض دعوة مشبوهة مع ذكر السبب؛ يُسجَّل ذلك في سجل الإدارة.'), h('div', { class: 'toolbar wtool' }, statusSel), body);
  }

  const TAB_FN = { overview: tabOverview, main: tabMain, referral: tabReferral, board: tabBoard, invites: tabInvites };

  async function render() {
    const root = document.getElementById('wheelsRoot'); if (!root) return;
    const my = ++S.token;
    const bar = h('div', { class: 'wtabs', role: 'tablist' }, TABS.map(t => h('button', { type: 'button', role: 'tab', class: 'wtab' + (t[0] === S.tab ? ' on' : ''), 'aria-selected': String(t[0] === S.tab), 'data-tab': t[0], on: { click: () => { S.tab = t[0]; render(); } } }, t[1])));
    const body = h('div', { class: 'wbody', id: 'wBody' }, h('p', { class: 'muted', text: 'جاري التحميل…' }));
    root.replaceChildren(bar, body);
    try {
      const el = await TAB_FN[S.tab]();
      if (my === S.token) body.replaceChildren(el);
    } catch (e) {
      if (my === S.token) body.replaceChildren(card('تعذّر التحميل', h('p', { class: 'wwarn', text: (e && e.message) || 'حدث خطأ' }), h('button', { type: 'button', class: 'primary', on: { click: render } }, 'إعادة المحاولة')));
    }
  }

  window.loadWheels = render;
})();
