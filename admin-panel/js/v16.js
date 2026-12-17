/* TIKBOZ v1.6 admin sections: maintenance & updates, points (individual + group + ledger + "+5" rule),
   referrals, VIP subscribers & plans, payments, e-mail center, legal links, audit log.
   Thin client: the SERVER enforces permissions, validation, idempotency and the audit log. */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const e = (s) => (s ?? '').toString().replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const page = (name) => document.querySelector(`.page[data-page="${name}"]`);
  const key = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
  const dt = (v) => { if (!v) return '—'; const d = new Date(v); return isNaN(d) ? '—' : d.toLocaleString('ar-DZ', { dateStyle: 'short', timeStyle: 'short' }); };
  const toLocalInput = (v) => { if (!v) return ''; const d = new Date(v); if (isNaN(d)) return ''; const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
  const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);
  const num = (v) => Number(v || 0).toLocaleString('en-US');
  const note = (msg, type = '') => (typeof toast === 'function' ? toast(msg, type) : alert(msg));
  const fail = (err) => note(err && err.message ? err.message : 'حدث خطأ', 'err');
  const busy = async (btn, fn) => { if (btn.disabled) return; const t = btn.textContent; btn.disabled = true; btn.textContent = '…'; try { await fn(); } catch (err) { fail(err); } finally { btn.disabled = false; btn.textContent = t; } };
  // `store` is a top-level const of admin.js (shared global scope, not a window property)
  const me = () => (typeof store !== 'undefined' && store.me ? store.me : {});
  const perms = () => (Array.isArray(me().effectivePermissions) ? me().effectivePermissions : []);
  const can = (p) => me().role === 'SUPER_ADMIN' || perms().includes(p);
  const statusBadge = (s) => {
    const map = { ACTIVE: 'green', APPROVED: 'green', SENT: 'green', DONE: 'green', PROCESSED: 'green', PENDING: 'warn', RUNNING: 'blue', RECEIVED: 'blue', FAILED: 'red', REJECTED: 'red', SKIPPED: 'red', EXPIRED: 'gray', CANCELLED: 'gray', SUSPENDED: 'warn', REFUNDED: 'warn', IGNORED: 'gray', USED: 'gray', LOCKED: 'red' };
    return `<span class="badge ${map[s] || 'gray'}">${e(s)}</span>`;
  };
  function modal(title, html, onMount) {
    let m = $('#v16Modal');
    if (!m) {
      m = document.createElement('div');
      m.id = 'v16Modal'; m.className = 'modal hidden';
      m.innerHTML = '<div class="modal-card v16-modal"><button class="modal-close" type="button">✕</button><h3></h3><div class="v16-modal-body"></div></div>';
      document.body.appendChild(m);
      m.querySelector('.modal-close').addEventListener('click', () => m.classList.add('hidden'));
      m.addEventListener('click', (ev) => { if (ev.target === m) m.classList.add('hidden'); });
    }
    m.querySelector('h3').textContent = title;
    m.querySelector('.v16-modal-body').innerHTML = html;
    m.classList.remove('hidden');
    if (onMount) onMount(m.querySelector('.v16-modal-body'), () => m.classList.add('hidden'));
  }

  /* ================================================================ MAINTENANCE & UPDATES */
  const FEATURE_LABELS = { signup: 'التسجيل', tasks: 'المهام', campaigns: 'الحملات', purchases: 'الشراء', wheel: 'العجلات', rewards: 'المكافآت', referrals: 'الإحالات', vip: 'VIP', offers: 'العروض' };

  async function loadMaintenance() {
    const root = page('maintenance');
    root.innerHTML = '<div class="muted">جارٍ التحميل…</div>';
    try {
      const [m, u, h] = await Promise.all([api('/admin/maintenance'), api('/admin/updates'), api('/admin/maintenance/history')]);
      renderMaintenance(root, m, u, h.items || []);
    } catch (err) { root.innerHTML = `<div class="result-box bad">${e(err.message)}</div>`; }
  }

  function btnFields(k, b) {
    return `<div class="v16-btn-row"><label class="v16-check"><input type="checkbox" data-b="${k}.show" ${b.show ? 'checked' : ''}> إظهار</label>
      <input data-b="${k}.labelAr" value="${e(b.labelAr)}" placeholder="النص (عربي)"><input data-b="${k}.labelEn" value="${e(b.labelEn)}" placeholder="Label (EN)">
      <input data-b="${k}.labelFr" value="${e(b.labelFr)}" placeholder="Libellé (FR)">${k === 'retry' ? '' : `<input data-b="${k}.url" value="${e(b.url)}" placeholder="https://…" dir="ltr">`}</div>`;
  }

  function renderMaintenance(root, mres, ures, history) {
    const m = mres.maintenance; const u = ures.updates;
    root.innerHTML = `
    <div class="grid-2 v16-grid">
      <div class="card form-card">
        <div class="section-head"><h3>🛠️ وضع الصيانة</h3>${m.enabled ? '<span class="badge red">مفعّل الآن</span>' : '<span class="badge green">التطبيق يعمل</span>'}</div>
        <label class="v16-switch"><input type="checkbox" id="mEnabled" ${m.enabled ? 'checked' : ''}> تفعيل الصيانة</label>
        <div class="row-2"><label>النوع<select id="mMode"><option value="FULL" ${m.mode === 'FULL' ? 'selected' : ''}>صيانة كاملة</option><option value="PARTIAL" ${m.mode === 'PARTIAL' ? 'selected' : ''}>صيانة جزئية (ميزات محددة)</option></select></label>
          <label class="v16-check"><input type="checkbox" id="mAllowAdmins" ${m.allowAdmins ? 'checked' : ''}> السماح للمشرفين بالدخول</label></div>
        <div id="mFeatures" class="v16-chips ${m.mode === 'PARTIAL' ? '' : 'hidden'}">${(mres.features || []).map((f) => `<label class="v16-chip"><input type="checkbox" value="${f}" ${m.features.includes(f) ? 'checked' : ''}> ${e(FEATURE_LABELS[f] || f)}</label>`).join('')}</div>
        <div class="row-2"><label>وقت البداية (اختياري)<input type="datetime-local" id="mStarts" value="${toLocalInput(m.startsAt)}"></label>
          <label>العودة المتوقعة (العد التنازلي)<input type="datetime-local" id="mEnds" value="${toLocalInput(m.endsAt)}"></label></div>
        <div class="row-2"><label class="v16-check"><input type="checkbox" id="mCountdown" ${m.showCountdown ? 'checked' : ''}> إظهار العد التنازلي</label>
          <label class="v16-check"><input type="checkbox" id="mAutoEnd" ${m.autoEnd ? 'checked' : ''}> إنهاء تلقائي عند وقت العودة</label></div>
        <label>العنوان (AR / EN / FR)<div class="grid-3"><input id="mTitleAr" value="${e(m.titleAr)}"><input id="mTitleEn" value="${e(m.titleEn)}" dir="ltr"><input id="mTitleFr" value="${e(m.titleFr)}" dir="ltr"></div></label>
        <label>الرسالة العربية<textarea id="mMsgAr" rows="2">${e(m.messageAr)}</textarea></label>
        <div class="row-2"><label>Message (EN)<textarea id="mMsgEn" rows="2" dir="ltr">${e(m.messageEn)}</textarea></label><label>Message (FR)<textarea id="mMsgFr" rows="2" dir="ltr">${e(m.messageFr)}</textarea></label></div>
        <label>سبب الصيانة (اختياري، يظهر للمستخدم)<div class="grid-3"><input id="mReasonAr" value="${e(m.reasonAr)}" placeholder="عربي"><input id="mReasonEn" value="${e(m.reasonEn)}" dir="ltr" placeholder="EN"><input id="mReasonFr" value="${e(m.reasonFr)}" dir="ltr" placeholder="FR"></div></label>
        <label>حسابات اختبار مستثناة (بريد في كل سطر)<textarea id="mExempt" rows="2" dir="ltr">${e((m.exemptEmails || []).join('\n'))}</textarea></label>
        <h4>أزرار شاشة الصيانة</h4>
        ${btnFields('retry', m.buttons.retry)}${btnFields('update', m.buttons.update)}${btnFields('website', m.buttons.website)}${btnFields('support', m.buttons.support)}
        <div class="btn-row"><button class="primary" id="mSave">حفظ</button><button id="mPreviewBtn" type="button">معاينة</button><button id="mCheckLinks" type="button">فحص الروابط</button></div>
        <div id="mLinkResult"></div>
      </div>
      <div>
        <div class="card"><h3>📱 معاينة شاشة التطبيق</h3><div id="mPreview" class="v16-phone"></div></div>
        <div class="card form-card">
          <div class="section-head"><h3>⬆️ التحديثات</h3><span class="muted">آخر إصدار: v${e(u.latestVersion)} (${e(u.latestBuild)})</span></div>
          <div class="row-2"><label>آخر إصدار<input id="uVersion" value="${e(u.latestVersion)}" dir="ltr"></label><label>رقم البناء (build)<input id="uBuild" type="number" min="1" value="${e(u.latestBuild)}"></label></div>
          <div class="row-2"><label>أقل build مسموح (أقل منه = تحديث إجباري)<input id="uMin" type="number" min="0" value="${e(u.minSupportedBuild)}"></label>
            <div><label class="v16-check"><input type="checkbox" id="uForce" ${u.forceUpdate ? 'checked' : ''}> تحديث إجباري لكل الإصدارات الأقدم</label><label class="v16-check"><input type="checkbox" id="uLater" ${u.allowLater ? 'checked' : ''}> زر «لاحقاً» في التحديث الاختياري</label></div></div>
          <label>رابط Google Play<input id="uPlay" value="${e(u.playUrl)}" dir="ltr"></label>
          <label>رابط التحميل المباشر (من النطاقات الموثوقة فقط)<input id="uDirect" value="${e(u.downloadUrl)}" dir="ltr" placeholder="https://whsto.com/…"></label>
          <label>النطاقات الموثوقة لروابط التحديث<input id="uHosts" value="${e((u.allowedHosts || []).join(', '))}" dir="ltr"></label>
          <label>رسالة التحديث<div class="grid-3"><input id="uMsgAr" value="${e(u.messageAr)}"><input id="uMsgEn" value="${e(u.messageEn)}" dir="ltr"><input id="uMsgFr" value="${e(u.messageFr)}" dir="ltr"></div></label>
          <label>وصف التحديث (ما الجديد)<div class="grid-3"><textarea id="uNotesAr" rows="2">${e(u.notesAr)}</textarea><textarea id="uNotesEn" rows="2" dir="ltr">${e(u.notesEn)}</textarea><textarea id="uNotesFr" rows="2" dir="ltr">${e(u.notesFr)}</textarea></div></label>
          <div class="btn-row"><button class="primary" id="uSave">حفظ سياسة التحديث</button><button id="uPublish" type="button">نشر كإصدار جديد في السجل</button></div>
          <h4>سجل الإصدارات</h4>
          <div class="table-wrap"><table><thead><tr><th>الإصدار</th><th>Build</th><th>إجباري</th><th>التاريخ</th></tr></thead><tbody>${(ures.releases || []).map((r) => `<tr><td>${e(r.version)}</td><td>${e(r.build)}</td><td>${r.forceUpdate ? 'نعم' : 'لا'}</td><td>${dt(r.createdAt)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">لا يوجد</td></tr>'}</tbody></table></div>
        </div>
        <div class="card"><h3>🕘 سجل الصيانة</h3><div class="table-wrap"><table><thead><tr><th>الحدث</th><th>المشرف</th><th>التاريخ</th></tr></thead><tbody>${history.slice(0, 30).map((x) => `<tr><td>${statusBadge(x.action.replace('MAINTENANCE_', ''))}</td><td>${e(x.actor ? x.actor.name || x.actor.email : '')}</td><td>${dt(x.createdAt)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">لا يوجد</td></tr>'}</tbody></table></div></div>
      </div>
    </div>`;

    const collect = () => {
      const buttons = {};
      $$('[data-b]', root).forEach((el) => { const [b, f] = el.dataset.b.split('.'); buttons[b] = buttons[b] || {}; buttons[b][f] = el.type === 'checkbox' ? el.checked : el.value.trim(); });
      return {
        enabled: $('#mEnabled', root).checked, mode: $('#mMode', root).value, allowAdmins: $('#mAllowAdmins', root).checked,
        features: $$('#mFeatures input:checked', root).map((i) => i.value),
        startsAt: fromLocalInput($('#mStarts', root).value), endsAt: fromLocalInput($('#mEnds', root).value),
        showCountdown: $('#mCountdown', root).checked, autoEnd: $('#mAutoEnd', root).checked,
        titleAr: $('#mTitleAr', root).value, titleEn: $('#mTitleEn', root).value, titleFr: $('#mTitleFr', root).value,
        messageAr: $('#mMsgAr', root).value, messageEn: $('#mMsgEn', root).value, messageFr: $('#mMsgFr', root).value,
        reasonAr: $('#mReasonAr', root).value, reasonEn: $('#mReasonEn', root).value, reasonFr: $('#mReasonFr', root).value,
        exemptEmails: $('#mExempt', root).value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean),
        buttons,
      };
    };
    const preview = () => {
      const c = collect();
      const end = c.endsAt ? new Date(c.endsAt) : null;
      const left = end ? Math.max(0, end - Date.now()) : 0;
      const hh = Math.floor(left / 3600000); const mm = Math.floor((left % 3600000) / 60000);
      $('#mPreview', root).innerHTML = `<div class="v16-phone-inner"><div class="v16-logo">TIKBOZ</div><h4>${e(c.titleAr)}</h4><p>${e(c.messageAr)}</p>${c.reasonAr ? `<div class="v16-reason">ℹ️ ${e(c.reasonAr)}</div>` : ''}
        ${c.showCountdown && end ? `<div class="v16-count">${hh} ساعة : ${mm} دقيقة</div>` : ''}
        ${Object.entries(c.buttons).filter(([, b]) => b.show).map(([k, b]) => `<button type="button" class="${k === 'retry' ? 'primary' : ''}">${e(b.labelAr || k)}</button>`).join('')}</div>`;
    };
    $('#mMode', root).addEventListener('change', (ev) => $('#mFeatures', root).classList.toggle('hidden', ev.target.value !== 'PARTIAL'));
    $('#mPreviewBtn', root).addEventListener('click', preview);
    root.addEventListener('input', (ev) => { if (ev.target.closest('.form-card') && ev.target.id && ev.target.id.startsWith('m')) preview(); });
    preview();
    $('#mSave', root).addEventListener('click', (ev) => busy(ev.target, async () => {
      const c = collect();
      if (c.enabled && !confirm(c.mode === 'FULL' ? 'سيتوقف التطبيق لكل المستخدمين (عدا المستثنين). متابعة؟' : 'ستتوقف الميزات المحددة. متابعة؟')) return;
      await api('/admin/maintenance', { method: 'PUT', body: c });
      note('تم حفظ إعدادات الصيانة', 'success'); loadMaintenance();
    }));
    $('#mCheckLinks', root).addEventListener('click', (ev) => busy(ev.target, async () => {
      const urls = $$('[data-b$=".url"]', root).map((i) => i.value.trim()).filter(Boolean);
      const out = [];
      for (const url of urls) { const r = (await api('/admin/links/check', { method: 'POST', body: { url } })).result; out.push(`<div class="result-box ${r.ok ? 'ok' : 'bad'}">${r.ok ? '✅' : '❌'} <span dir="ltr">${e(url)}</span> — ${e(r.status || r.error || '')} ${r.title ? '• ' + e(r.title) : ''}</div>`); }
      $('#mLinkResult', root).innerHTML = out.join('') || '<div class="muted">لا توجد روابط</div>';
    }));
    const updBody = () => ({
      latestVersion: $('#uVersion', root).value.trim(), latestBuild: Number($('#uBuild', root).value), minSupportedBuild: Number($('#uMin', root).value),
      forceUpdate: $('#uForce', root).checked, allowLater: $('#uLater', root).checked, playUrl: $('#uPlay', root).value.trim(), downloadUrl: $('#uDirect', root).value.trim(),
      allowedHosts: $('#uHosts', root).value.split(',').map((s) => s.trim()).filter(Boolean),
      messageAr: $('#uMsgAr', root).value, messageEn: $('#uMsgEn', root).value, messageFr: $('#uMsgFr', root).value,
      notesAr: $('#uNotesAr', root).value, notesEn: $('#uNotesEn', root).value, notesFr: $('#uNotesFr', root).value,
    });
    $('#uSave', root).addEventListener('click', (ev) => busy(ev.target, async () => { await api('/admin/updates', { method: 'PUT', body: updBody() }); note('تم حفظ سياسة التحديث', 'success'); loadMaintenance(); }));
    $('#uPublish', root).addEventListener('click', (ev) => busy(ev.target, async () => {
      const b = updBody();
      if (!confirm(`نشر الإصدار ${b.latestVersion} (build ${b.latestBuild})؟ ستظهر رسالة التحديث للمستخدمين الأقدم.`)) return;
      await api('/admin/updates/releases', { method: 'POST', body: { version: b.latestVersion, build: b.latestBuild, forceUpdate: b.forceUpdate, minSupportedBuild: b.minSupportedBuild, notesAr: b.notesAr, notesEn: b.notesEn, notesFr: b.notesFr, playUrl: b.playUrl, downloadUrl: b.downloadUrl } });
      note('تم نشر الإصدار', 'success'); loadMaintenance();
    }));
  }

  /* ================================================================ POINTS */
  let pointsUser = null;
  async function loadPoints() {
    const root = page('points');
    root.innerHTML = `
      <div class="v16-tabs"><button class="active" data-tab="one">نقاط مستخدم</button><button data-tab="bulk">منح جماعي</button><button data-tab="ledger">سجل النقاط</button><button data-tab="rule">مكافأة المهام (+5)</button><button data-tab="settings">إعدادات النقاط والمكافآت</button></div>
      <div data-pane="one"><div class="toolbar"><input id="pSearch" placeholder="ابحث بالبريد / الاسم / ID / كود الإحالة"><button class="primary" id="pSearchBtn">بحث</button></div><div id="pResults"></div><div id="pProfile"></div></div>
      <div data-pane="bulk" class="hidden"></div>
      <div data-pane="ledger" class="hidden"></div>
      <div data-pane="rule" class="hidden"></div>
      <div data-pane="settings" class="hidden"></div>`;
    $$('.v16-tabs button', root).forEach((b) => b.addEventListener('click', () => {
      $$('.v16-tabs button', root).forEach((x) => x.classList.toggle('active', x === b));
      $$('[data-pane]', root).forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== b.dataset.tab));
      if (b.dataset.tab === 'bulk') renderBulk($('[data-pane="bulk"]', root));
      if (b.dataset.tab === 'ledger') renderLedger($('[data-pane="ledger"]', root));
      if (b.dataset.tab === 'rule') renderTaskBonus($('[data-pane="rule"]', root));
      if (b.dataset.tab === 'settings') renderPointsSettings($('[data-pane="settings"]', root));
    }));
    const search = () => busy($('#pSearchBtn', root), async () => {
      const r = await api(`/admin/points/users?q=${encodeURIComponent($('#pSearch', root).value.trim())}`);
      $('#pResults', root).innerHTML = r.items.length ? `<div class="table-wrap card"><table><thead><tr><th>المستخدم</th><th>النقاط</th><th>VIP</th><th></th></tr></thead><tbody>${r.items.map((u) => `<tr><td>${e(u.name)}<br><small class="muted" dir="ltr">${e(u.email)}</small></td><td>${num(u.points)}</td><td>${u.vip ? '👑' : '—'}</td><td><button class="act" data-open="${e(u.id)}">فتح</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="muted">لا نتائج</div>';
      $$('[data-open]', root).forEach((b) => b.addEventListener('click', () => openPointsUser(b.dataset.open)));
    });
    $('#pSearchBtn', root).addEventListener('click', search);
    $('#pSearch', root).addEventListener('keydown', (ev) => { if (ev.key === 'Enter') search(); });
    if (pointsUser) openPointsUser(pointsUser);
  }

  async function openPointsUser(id) {
    pointsUser = id;
    const box = $('#pProfile', page('points'));
    box.innerHTML = '<div class="muted">جارٍ التحميل…</div>';
    try {
      const p = await api(`/admin/points/users/${encodeURIComponent(id)}`);
      const u = p.user;
      box.innerHTML = `
      <div class="card">
        <div class="section-head"><h3>${e(u.name)} ${u.vip ? '<span class="badge warn">👑 VIP</span>' : ''}</h3><span class="muted" dir="ltr">${e(u.email)} • ${e(u.id)}</span></div>
        <div class="cards"><div class="kpi accent"><div class="kpi-label">الرصيد</div><div class="kpi-value">${num(u.points)}</div></div>
          <div class="kpi"><div class="kpi-label">إجمالي المكتسب</div><div class="kpi-value">${num(p.totals.earned)}</div></div>
          <div class="kpi"><div class="kpi-label">إجمالي المستخدم</div><div class="kpi-value">${num(p.totals.used)}</div></div>
          <div class="kpi"><div class="kpi-label">مكافآت</div><div class="kpi-value">${num(p.totals.rewards)}</div></div>
          <div class="kpi"><div class="kpi-label">نقاط مؤقتة متبقية</div><div class="kpi-value">${num(p.temporaryRemaining)}</div></div></div>
        <div class="form-card">
          <div class="v16-quick">${[5, 10, 50, 100].map((n) => `<button type="button" data-quick="${n}">+${n}</button>`).join('')}</div>
          <div class="grid-3"><label>العملية<select id="pType"><option value="GRANT">إضافة نقاط</option><option value="DEDUCT">خصم نقاط</option><option value="GIFT">هدية خاصة</option><option value="VIP_REWARD">مكافأة VIP</option><option value="COMPENSATION">تعويض</option><option value="SET">تعيين الرصيد إلى قيمة محددة</option></select></label>
            <label>المبلغ<input id="pAmount" type="number" min="1" step="1" placeholder="أي مبلغ"></label>
            <label>السبب (إلزامي)<input id="pReason" placeholder="مثال: تعويض عن خطأ في المهمة"></label></div>
          <div class="grid-3"><label>نقاط مؤقتة: تنتهي بعد (أيام، اختياري — للإضافة فقط)<input id="pExpiry" type="number" min="1" max="3650" step="1" placeholder="بلا انتهاء"></label></div>
          <label class="v16-check"><input type="checkbox" id="pNotify" checked> إشعار المستخدم</label>
          <div class="btn-row"><button class="primary" id="pApply">تنفيذ</button></div>
        </div>
        <h4>سجل النقاط (غير قابل للتعديل)</h4>
        <div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>النوع</th><th>القيمة</th><th>قبل</th><th>بعد</th><th>السبب</th><th>المشرف</th></tr></thead><tbody>
        ${p.logs.map((l) => `<tr><td>${dt(l.createdAt)}</td><td>${e(l.kind || l.reason)}</td><td class="${String(l.delta).startsWith('-') ? 'err' : ''}">${e(l.delta)}</td><td>${e(l.balanceBefore ?? '—')}</td><td>${e(l.balanceAfter)}</td><td>${e(l.note || '')}</td><td>${e(l.actor ? l.actor.name || l.actor.email || l.actor.id : '—')}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">لا توجد عمليات</td></tr>'}</tbody></table></div>
        ${(p.lots || []).length ? `<h4>النقاط المؤقتة</h4><div class="table-wrap"><table><thead><tr><th>مُنحت</th><th>الكمية</th><th>المتبقي</th><th>تنتهي</th><th>الحالة</th></tr></thead><tbody>${p.lots.map((l) => `<tr><td>${dt(l.createdAt)}</td><td>${num(l.amount)}</td><td>${num(l.remaining)}</td><td>${dt(l.expiresAt)}</td><td>${statusBadge(l.status)}</td></tr>`).join('')}</tbody></table></div>` : ''}
        <h4>سجل الشراء</h4>
        <div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>الطريقة</th><th>النقاط</th><th>الحالة</th></tr></thead><tbody>${p.purchases.map((x) => `<tr><td>${dt(x.createdAt)}</td><td>${e(x.method)}</td><td>${num(x.pointsGiven)}</td><td>${statusBadge(x.status)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">لا يوجد</td></tr>'}</tbody></table></div>
      </div>`;
      $$('[data-quick]', box).forEach((b) => b.addEventListener('click', () => { $('#pType', box).value = 'GRANT'; $('#pAmount', box).value = b.dataset.quick; $('#pReason', box).focus(); }));
      $('#pApply', box).addEventListener('click', (ev) => busy(ev.target, async () => {
        const type = $('#pType', box).value; const amount = $('#pAmount', box).value.trim(); const reason = $('#pReason', box).value.trim();
        const expiry = $('#pExpiry', box).value.trim();
        if (!/^\d+$/.test(amount) || (type !== 'SET' && Number(amount) <= 0)) throw new Error('أدخل مبلغاً صحيحاً');
        if (reason.length < 3) throw new Error('اكتب سبب العملية');
        if (expiry && (type === 'DEDUCT' || type === 'SET')) throw new Error('الانتهاء يخص النقاط المضافة فقط');
        const verb = type === 'SET' ? `تعيين رصيد ${u.email} إلى ${amount} نقطة (الحالي ${u.points})` : `${type === 'DEDUCT' ? 'خصم' : 'إضافة'} ${amount} نقطة لـ ${u.email}${expiry ? ` (تنتهي بعد ${expiry} يوم)` : ''}`;
        if (!confirm(`${verb}؟`)) return;
        const body = { type, amount, reason, idempotencyKey: key(), notify: $('#pNotify', box).checked };
        if (expiry) body.expiresInDays = Number(expiry);
        const r = await api(`/admin/points/users/${encodeURIComponent(u.id)}/adjust`, { method: 'POST', body });
        note(`تم. الرصيد الجديد: ${num(r.balance)}`, 'success'); openPointsUser(u.id);
      }));
    } catch (err) { box.innerHTML = `<div class="result-box bad">${e(err.message)}</div>`; }
  }

  function renderBulk(root) {
    if (!can('points_bulk')) { root.innerHTML = '<div class="result-box bad">تحتاج صلاحية «المنح الجماعي» (points_bulk) من المشرف العام.</div>'; return; }
    root.innerHTML = `
      <div class="card form-card">
        <h3>🎁 منح جماعي</h3>
        <div class="grid-3"><label>الجمهور<select id="bMode"><option value="ALL">كل المستخدمين</option><option value="VIP">مشتركو VIP فقط</option><option value="REGULAR">المستخدمون العاديون فقط</option><option value="MANY">مستخدمون محددون</option><option value="FILTER">حسب فلتر</option></select></label>
          <label>النقاط لكل مستخدم<input id="bAmount" type="number" min="1" value="50"></label><label>السبب<input id="bReason" placeholder="مثال: هدية العيد"></label></div>
        <label id="bManyBox" class="hidden">المعرفات أو البريد (سطر لكل مستخدم)<textarea id="bMany" rows="3" dir="ltr"></textarea></label>
        <div id="bFilterBox" class="grid-3 hidden"><label>أقل رصيد<input id="fMin" type="number"></label><label>أعلى رصيد<input id="fMax" type="number"></label><label>نشط خلال (أيام)<input id="fActive" type="number"></label>
          <label>الدولة (رمز من حرفين)<input id="fCountry" maxlength="2"></label><label>الجنس<select id="fGender"><option value="">الكل</option><option value="MALE">ذكر</option><option value="FEMALE">أنثى</option></select></label><label>مسجّل بعد<input id="fAfter" type="date"></label></div>
        <div class="btn-row"><button id="bPreview" class="primary">معاينة (لا يتم المنح)</button></div>
        <div id="bPreviewBox"></div>
      </div>
      <div class="card"><h3>الدفعات السابقة</h3><div id="bBatches" class="muted">…</div></div>`;
    const audience = () => {
      const mode = $('#bMode', root).value;
      if (mode === 'MANY') {
        const items = $('#bMany', root).value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
        return { mode, userIds: items.filter((x) => !x.includes('@')), emails: items.filter((x) => x.includes('@')) };
      }
      if (mode === 'FILTER') {
        const f = {};
        if ($('#fMin', root).value) f.minPoints = $('#fMin', root).value; if ($('#fMax', root).value) f.maxPoints = $('#fMax', root).value;
        if ($('#fActive', root).value) f.activeWithinDays = Number($('#fActive', root).value); if ($('#fCountry', root).value) f.countryCode = $('#fCountry', root).value;
        if ($('#fGender', root).value) f.gender = $('#fGender', root).value; if ($('#fAfter', root).value) f.createdAfter = $('#fAfter', root).value;
        return { mode, filter: f };
      }
      return { mode };
    };
    $('#bMode', root).addEventListener('change', (ev) => { $('#bManyBox', root).classList.toggle('hidden', ev.target.value !== 'MANY'); $('#bFilterBox', root).classList.toggle('hidden', ev.target.value !== 'FILTER'); });
    $('#bPreview', root).addEventListener('click', (ev) => busy(ev.target, async () => {
      const input = { audience: audience(), amount: $('#bAmount', root).value, reason: $('#bReason', root).value.trim() };
      const p = (await api('/admin/points/bulk/preview', { method: 'POST', body: input })).preview;
      const k = key();
      $('#bPreviewBox', root).innerHTML = `<div class="result-box ok">سيستلم <b>${num(p.recipients)}</b> مستخدم <b>${num(p.amountPerUser)}</b> نقطة لكل واحد — المجموع <b>${num(p.totalPoints)}</b> نقطة.<br><small>${p.sample.map((s) => e(s.email)).join(' • ')}${p.recipients > p.sample.length ? ' …' : ''}</small></div>
        <div class="btn-row"><button class="primary" id="bConfirm">تأكيد التنفيذ</button></div>`;
      $('#bConfirm', root).addEventListener('click', (ev2) => busy(ev2.target, async () => {
        if (!confirm(`تأكيد نهائي: منح ${num(p.totalPoints)} نقطة إلى ${num(p.recipients)} مستخدم؟`)) return;
        const r = await api('/admin/points/bulk', { method: 'POST', body: { ...input, idempotencyKey: k, confirm: p.confirmToken } });
        note(r.background ? 'بدأ التنفيذ في الخلفية — تابع التقدم في الدفعات' : `تم: ${num(r.batch.grantedUsers)} مستخدم`, 'success');
        $('#bPreviewBox', root).innerHTML = ''; loadBatches();
      }));
    }));
    const loadBatches = async () => {
      try {
        const r = await api('/admin/points/batches');
        $('#bBatches', root).innerHTML = `<div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>الجمهور</th><th>لكل مستخدم</th><th>المستلمون</th><th>المجموع</th><th>الحالة</th><th></th></tr></thead><tbody>${r.items.map((b) => `<tr><td>${dt(b.createdAt)}</td><td>${e(b.audience && b.audience.mode)}</td><td>${num(b.amount)}</td><td>${num(b.grantedUsers)} / ${num(b.totalUsers)}</td><td>${num(b.totalPoints)}</td><td>${statusBadge(b.status)}</td><td>${['FAILED', 'RUNNING'].includes(b.status) ? `<button class="act warn" data-resume="${e(b.id)}">استئناف</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">لا يوجد</td></tr>'}</tbody></table></div>`;
        $$('[data-resume]', root).forEach((b) => b.addEventListener('click', () => busy(b, async () => { await api(`/admin/points/batches/${b.dataset.resume}/resume`, { method: 'POST' }); loadBatches(); })));
      } catch (err) { $('#bBatches', root).textContent = err.message; }
    };
    loadBatches();
  }

  async function renderLedger(root) {
    root.innerHTML = `<div class="toolbar"><input id="lUser" placeholder="ID المستخدم (اختياري)" dir="ltr"><select id="lKind"><option value="">كل الأنواع</option>${['ADMIN_GRANT', 'ADMIN_DEDUCT', 'ADMIN_GIFT', 'ADMIN_SET', 'COMPENSATION', 'VIP_REWARD', 'BULK_GRANT', 'TASK_REWARD', 'TASK_BONUS', 'PURCHASE', 'PURCHASE_REFUND', 'REFERRAL_QUALIFIED', 'REFERRAL_WELCOME', 'REFERRAL_MILESTONE', 'WHEEL_POINTS', 'WHEEL_BONUS_POINTS', 'WHEEL_VIP_CONVERTED', 'WHEEL_CORRECTION', 'POINTS_EXPIRED', 'VIP_DAILY', 'VIP_RENEWAL'].map((k) => `<option>${k}</option>`).join('')}</select>
      <label class="v16-check">من <input id="lFrom" type="date"></label><label class="v16-check">إلى <input id="lTo" type="date"></label>
      <button class="primary" id="lGo">عرض</button><button class="act" id="lCsv">⬇️ تصدير CSV</button></div><div id="lBox"></div>`;
    const filters = () => {
      const qs = new URLSearchParams(); if ($('#lUser', root).value.trim()) qs.set('userId', $('#lUser', root).value.trim()); if ($('#lKind', root).value) qs.set('kind', $('#lKind', root).value);
      if ($('#lFrom', root).value) qs.set('from', new Date(`${$('#lFrom', root).value}T00:00:00`).toISOString());
      if ($('#lTo', root).value) qs.set('to', new Date(`${$('#lTo', root).value}T23:59:59.999`).toISOString());
      return qs;
    };
    $('#lCsv', root).addEventListener('click', (ev) => busy(ev.target, async () => {
      const res = await fetch(`${API.base}/admin/points/ledger/export?${filters()}`, { headers: { Authorization: `Bearer ${store.access}` }, credentials: 'include' });
      if (!res.ok) { let m = 'تعذّر التصدير'; try { m = (await res.json()).message || m; } catch (_) { /* not json */ } throw new Error(m); }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a'); a.href = url; a.download = `tikboz-points-ledger-${new Date().toISOString().slice(0, 10)}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
      note('تم التصدير وسُجّل في سجل التدقيق', 'success');
    }));
    const go = () => busy($('#lGo', root), async () => {
      const qs = filters();
      const r = await api(`/admin/points/ledger?${qs}`);
      $('#lBox', root).innerHTML = `<div class="muted">${num(r.total)} عملية — السجل غير قابل للتعديل أو الحذف (حماية على مستوى قاعدة البيانات).</div><div class="table-wrap card"><table><thead><tr><th>التاريخ</th><th>المستخدم</th><th>النوع</th><th>القيمة</th><th>قبل</th><th>بعد</th><th>السبب</th><th>المشرف</th></tr></thead><tbody>${r.items.map((l) => `<tr><td>${dt(l.createdAt)}</td><td>${e(l.user ? l.user.email : l.userId)}</td><td>${e(l.kind || l.reason)}</td><td>${e(l.delta)}</td><td>${e(l.balanceBefore ?? '—')}</td><td>${e(l.balanceAfter)}</td><td>${e(l.note || '')}</td><td>${e(l.actor ? l.actor.name || l.actor.email : '—')}</td></tr>`).join('')}</tbody></table></div>`;
    });
    $('#lGo', root).addEventListener('click', go); go();
  }

  /* v1.8: every points value of the app in one place; saved in the database and applied at once (no app update). */
  async function renderPointsSettings(root) {
    root.innerHTML = '<div class="muted">…</div>';
    try {
      const r = await api('/admin/points/settings');
      const rw = r.rewards || {}; const vr = r.vipRewards || {}; const pp = r.pointsPolicy || {};
      const f = (id, label, v, hint) => `<label>${label}<input id="${id}" type="number" min="0" step="1" value="${e(v ?? 0)}">${hint ? `<small class="muted">${hint}</small>` : ''}</label>`;
      root.innerHTML = `<div class="card form-card" id="psForm"><h3>⚙️ إعدادات النقاط والمكافآت</h3>
        <p class="muted">تُحفظ في قاعدة البيانات وتُطبَّق فوراً. كل تغيير يُسجَّل في سجل التدقيق (القيم قبل وبعد والمشرف). جوائز العجلتين تُدار من «إدارة العجلات»، ومكافأة المهام من تبويبها.</p>
        <h4>التسجيل والإحالة</h4><div class="grid-3">${f('psSignup', 'رصيد البداية (مكافأة التسجيل)', rw.signupBonusPoints)}${f('psRef', 'نقاط المُحيل لكل إحالة مؤهلة', rw.referralBonusPoints)}${f('psRefNew', 'نقاط المستخدم الجديد المُحال', rw.referralNewUserBonusPoints)}</div>
        <h4>مكافآت يومية</h4><div class="grid-3">${f('psLogin', 'مكافأة تسجيل الدخول اليومي', rw.loginRewardPoints)}${f('psAd', 'نقاط لكل إعلان مكافأة', rw.pointsPerRewardedAd)}${f('psAdLimit', 'حد إعلانات المكافأة يومياً', rw.dailyRewardAdsLimit)}</div>
        <h4>مكافآت VIP (0 = معطّلة)</h4><div class="grid-3">${f('psVDaily', 'يومية', vr.dailyPoints)}${f('psVLogin', 'عند تسجيل الدخول', vr.loginPoints)}${f('psVRenew', 'عند التجديد', vr.renewalPoints)}${f('psVGift', 'هدية عند المنح الإداري', vr.grantGiftPoints)}</div>
        <h4>سياسة التعديل الإداري</h4><div class="grid-3">${f('psMin', 'أقل مبلغ للعملية', pp.minAdjust)}${f('psMax', 'أكبر مبلغ للعملية', pp.maxAdjust)}${f('psMaxBal', 'أقصى رصيد بعد الإضافة (0 = بلا حد)', pp.maxBalance)}${f('psExp', 'مدة صلاحية افتراضية للنقاط المؤقتة (أيام، 0 = بلا)', pp.defaultExpiryDays, 'تُطبَّق عند الإضافة إذا لم تُحدَّد مدة')}</div>
        <div class="btn-row"><button class="primary" id="psSave">حفظ</button></div></div>`;
      $('#psSave', root).addEventListener('click', (ev) => busy(ev.target, async () => {
        const v = (id) => { const x = $(`#${id}`, root).value.trim(); if (!/^\d{1,13}$/.test(x)) throw new Error('كل القيم أعداد صحيحة ≥ 0'); return x; };
        const body = {
          rewards: { signupBonusPoints: v('psSignup'), referralBonusPoints: v('psRef'), referralNewUserBonusPoints: v('psRefNew'), loginRewardPoints: v('psLogin'), pointsPerRewardedAd: v('psAd'), dailyRewardAdsLimit: v('psAdLimit') },
          vipRewards: { dailyPoints: v('psVDaily'), loginPoints: v('psVLogin'), renewalPoints: v('psVRenew'), grantGiftPoints: v('psVGift') },
          pointsPolicy: { minAdjust: v('psMin'), maxAdjust: v('psMax'), maxBalance: v('psMaxBal'), defaultExpiryDays: v('psExp') },
        };
        await api('/admin/points/settings', { method: 'PUT', body }); note('تم الحفظ — يطبَّق فوراً', 'success'); renderPointsSettings(root);
      }));
    } catch (err) { root.innerHTML = `<div class="result-box bad">${e(err.message)}</div>`; }
  }

  async function renderTaskBonus(root) {
    root.innerHTML = '<div class="muted">…</div>';
    try {
      const r = await api('/admin/points/task-bonus'); const t = r.taskBonus;
      const types = ['FOLLOWERS', 'LIKES', 'VIEWS', 'COMMENTS'];
      root.innerHTML = `<div class="card form-card"><h3>⚡ مكافأة المهام (+${e(t.points)})</h3>
        <p class="muted">تُحسب في الخادم لكل منفّذ وتُطبّق فوراً بدون تحديث التطبيق. تُسجّل كعملية منفصلة (TASK_BONUS) ولا تُمنح مرتين لنفس المهمة.</p>
        <label class="v16-switch"><input type="checkbox" id="tEnabled" ${t.enabled ? 'checked' : ''}> تفعيل المكافأة</label>
        <div class="grid-3"><label>القيمة للمستخدم العادي<input id="tPoints" type="number" min="0" value="${t.points}"></label><label>القيمة لمشترك VIP<input id="tVip" type="number" min="0" value="${t.vipPoints}"></label>
          <label class="v16-check"><input type="checkbox" id="tPlan" ${t.usePlanBonusForVip ? 'checked' : ''}> VIP يأخذ قيمة باقته (${r.vipPlans.map((p) => `${e(p.name)}: ${p.bonusPerTask}`).join('، ')})</label></div>
        <div class="grid-3"><label>تُمنح على<select id="tScope"><option value="VIP_CAMPAIGNS" ${t.appliesTo === 'VIP_CAMPAIGNS' ? 'selected' : ''}>حملات مشتركي VIP فقط</option><option value="ALL_CAMPAIGNS" ${t.appliesTo === 'ALL_CAMPAIGNS' ? 'selected' : ''}>كل الحملات</option></select></label>
          <label>من يحصل عليها<select id="tAudience"><option value="ALL" ${t.audience === 'ALL' ? 'selected' : ''}>الجميع</option><option value="VIP_ONLY" ${t.audience === 'VIP_ONLY' ? 'selected' : ''}>VIP فقط</option><option value="REGULAR_ONLY" ${t.audience === 'REGULAR_ONLY' ? 'selected' : ''}>العاديون فقط</option></select></label>
          <div class="v16-chips">${types.map((x) => `<label class="v16-chip"><input type="checkbox" data-type="${x}" ${t.campaignTypes.includes(x) ? 'checked' : ''}> ${x}</label>`).join('')}</div></div>
        <div class="grid-3"><label>حد يومي (0 = بلا حد)<input id="tDay" type="number" min="0" value="${t.maxPerDay}"></label><label>حد أسبوعي<input id="tWeek" type="number" min="0" value="${t.maxPerWeek}"></label><label>الحد الإجمالي لكل مستخدم<input id="tTotal" type="number" min="0" value="${t.maxTotal}"></label></div>
        <div class="grid-3"><label>مدة الانتظار بين مكافأتين (ثوانٍ)<input id="tCool" type="number" min="0" value="${t.cooldownSeconds}"></label>
          ${types.map((x) => `<label>مضاعِف VIP لـ ${x}<input data-mult="${x}" type="number" min="1" max="10" step="0.1" value="${t.vipMultipliers[x]}"></label>`).join('')}</div>
        <div class="btn-row"><button class="primary" id="tSave">حفظ</button></div></div>`;
      $('#tSave', root).addEventListener('click', (ev) => busy(ev.target, async () => {
        const body = { enabled: $('#tEnabled', root).checked, points: Number($('#tPoints', root).value), vipPoints: Number($('#tVip', root).value), usePlanBonusForVip: $('#tPlan', root).checked,
          appliesTo: $('#tScope', root).value, audience: $('#tAudience', root).value, campaignTypes: $$('[data-type]:checked', root).map((i) => i.dataset.type),
          maxPerDay: Number($('#tDay', root).value), maxPerWeek: Number($('#tWeek', root).value), maxTotal: Number($('#tTotal', root).value), cooldownSeconds: Number($('#tCool', root).value),
          vipMultipliers: Object.fromEntries($$('[data-mult]', root).map((i) => [i.dataset.mult, Number(i.value)])) };
        await api('/admin/points/task-bonus', { method: 'PUT', body }); note('تم الحفظ — يطبَّق فوراً', 'success'); renderTaskBonus(root);
      }));
    } catch (err) { root.innerHTML = `<div class="result-box bad">${e(err.message)}</div>`; }
  }

  /* ================================================================ REFERRALS */
  async function loadReferralsAdmin() {
    const root = page('referralsAdmin');
    root.innerHTML = `<div class="toolbar"><input id="rSearch" placeholder="ابحث عن مستخدم بالبريد / الاسم / ID"><button class="primary" id="rSearchBtn">بحث</button><button id="rProgramBtn">إعدادات مكافآت الإحالة</button><button id="rLogBtn">سجل التعديلات</button></div><div id="rResults"></div><div id="rView"></div>`;
    const search = () => busy($('#rSearchBtn', root), async () => {
      const r = await api(`/admin/points/users?q=${encodeURIComponent($('#rSearch', root).value.trim())}`);
      $('#rResults', root).innerHTML = r.items.map((u) => `<button class="act" data-r="${e(u.id)}">${e(u.name)} — <span dir="ltr">${e(u.email)}</span></button>`).join(' ') || '<div class="muted">لا نتائج</div>';
      $$('[data-r]', root).forEach((b) => b.addEventListener('click', () => openReferralUser(b.dataset.r)));
    });
    $('#rSearchBtn', root).addEventListener('click', search);
    $('#rSearch', root).addEventListener('keydown', (ev) => { if (ev.key === 'Enter') search(); });
    $('#rProgramBtn', root).addEventListener('click', referralProgramModal);
    $('#rLogBtn', root).addEventListener('click', async () => {
      try {
        const r = await api('/admin/referrals/adjustments');
        modal('سجل تعديلات الإحالات', `<div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>المستخدم</th><th>النوع</th><th>قبل</th><th>التغيير</th><th>بعد</th><th>للمكافآت</th><th>السبب</th></tr></thead><tbody>${r.items.map((a) => `<tr><td>${dt(a.createdAt)}</td><td>${e(a.user ? a.user.email : a.userId)}</td><td>${e(a.type)}</td><td>${a.countBefore}</td><td>${a.delta > 0 ? '+' : ''}${a.delta}</td><td>${a.countAfter}</td><td>${a.countsForRewards ? 'نعم' : 'لا'}</td><td>${e(a.reason)}</td></tr>`).join('')}</tbody></table></div>`);
      } catch (err) { fail(err); }
    });
  }

  async function openReferralUser(id) {
    const box = $('#rView', page('referralsAdmin'));
    box.innerHTML = '<div class="muted">…</div>';
    try {
      const v = await api(`/admin/referrals/users/${encodeURIComponent(id)}`); const s = v.stats;
      box.innerHTML = `<div class="card">
        <div class="section-head"><h3>${e(v.user.name)}</h3><span class="muted" dir="ltr">${e(v.user.email)} • كود: ${e(v.user.referralCode)}</span></div>
        <div class="cards"><div class="kpi accent"><div class="kpi-label">الإحالات الناجحة (المعروضة)</div><div class="kpi-value">${s.successfulCount}</div></div>
          <div class="kpi"><div class="kpi-label">حقيقية مؤهلة</div><div class="kpi-value">${s.real.qualified}</div></div><div class="kpi"><div class="kpi-label">قيد الانتظار</div><div class="kpi-value">${s.pendingCount}</div></div>
          <div class="kpi"><div class="kpi-label">تعديل إداري</div><div class="kpi-value">${s.adminAdjustment}</div></div><div class="kpi"><div class="kpi-label">تُحتسب للمكافآت</div><div class="kpi-value">${s.rewardCount}</div></div>
          <div class="kpi"><div class="kpi-label">مكافآت الإحالة</div><div class="kpi-value">${num(v.totalReferralRewards)}</div></div></div>
        <div class="form-card"><div class="v16-quick">${[1, 5, 10, 50].map((n) => `<button type="button" data-radd="${n}">+${n}</button>`).join('')}</div>
          <div class="grid-3"><label>العملية<select id="rOp"><option value="ADD">إضافة</option><option value="DEDUCT">خصم</option><option value="SET">تصحيح إلى رقم محدد</option>${can('referrals_reset') ? '<option value="RESET">إعادة التعيين إلى 0</option>' : ''}</select></label>
            <label>العدد<input id="rAmount" type="number" min="0" step="1"></label><label>السبب (إلزامي)<input id="rReason"></label></div>
          <label class="v16-check"><input type="checkbox" id="rCounts"> يُحتسب في المكافآت والمسابقات (لن تُمنح أي مكافأة بدون تفعيل هذا الخيار)</label>
          <div class="btn-row"><button class="primary" id="rApply">تنفيذ</button></div>
          <p class="muted">التعديلات الإدارية لا تنشئ مستخدمين وهميين ولا تُخلط بالإحالات الحقيقية، وتُسجّل في سجل غير قابل للتعديل.</p></div>
        <h4>الأشخاص المدعوون (حقيقيون فقط)</h4>
        <div class="table-wrap"><table><thead><tr><th>الاسم</th><th>البريد</th><th>الحالة</th><th>التاريخ</th></tr></thead><tbody>${v.referees.map((r) => `<tr><td>${e(r.referee ? r.referee.name : '')}</td><td dir="ltr">${e(r.referee ? r.referee.email : '')}</td><td>${statusBadge(r.status)}</td><td>${dt(r.createdAt)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">لا يوجد</td></tr>'}</tbody></table></div>
        <h4>سجل تعديلات المشرفين</h4>
        <div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>النوع</th><th>قبل</th><th>التغيير</th><th>بعد</th><th>للمكافآت</th><th>مكافأة ممنوحة</th><th>السبب</th><th>المشرف</th></tr></thead><tbody>${v.adjustments.map((a) => `<tr><td>${dt(a.createdAt)}</td><td>${e(a.type)}</td><td>${a.countBefore}</td><td>${a.delta > 0 ? '+' : ''}${a.delta}</td><td>${a.countAfter}</td><td>${a.countsForRewards ? 'نعم' : 'لا'}</td><td>${a.rewardGranted ? num(a.rewardPoints) : '—'}</td><td>${e(a.reason)}</td><td>${e(a.actor ? a.actor.name || a.actor.email : '')}</td></tr>`).join('') || '<tr><td colspan="9" class="muted">لا يوجد</td></tr>'}</tbody></table></div></div>`;
      $$('[data-radd]', box).forEach((b) => b.addEventListener('click', () => { $('#rOp', box).value = 'ADD'; $('#rAmount', box).value = b.dataset.radd; $('#rReason', box).focus(); }));
      $('#rApply', box).addEventListener('click', (ev) => busy(ev.target, async () => {
        const op = $('#rOp', box).value; const body = { op, amount: $('#rAmount', box).value, reason: $('#rReason', box).value.trim(), countsForRewards: $('#rCounts', box).checked, idempotencyKey: key() };
        if (body.reason.length < 3) throw new Error('اكتب السبب');
        if (op === 'RESET') { const t = prompt('إعادة تعيين عدد الإحالات إلى 0. اكتب RESET للتأكيد'); if (t !== 'RESET') return; body.confirm = 'RESET'; } else if (!confirm('تأكيد التعديل؟')) return;
        const r = await api(`/admin/referrals/users/${encodeURIComponent(id)}/adjust`, { method: 'POST', body });
        note(`تم: ${r.adjustment.countBefore} ← ${r.adjustment.countAfter}`, 'success'); openReferralUser(id);
      }));
    } catch (err) { box.innerHTML = `<div class="result-box bad">${e(err.message)}</div>`; }
  }

  async function referralProgramModal() {
    try {
      const r = await api('/admin/referrals/program'); const p = r.referralProgram;
      modal('إعدادات مكافآت الإحالة', `<div class="form-card">
        <label class="v16-check"><input type="checkbox" id="rpPer" ${p.perQualifiedEnabled ? 'checked' : ''}> مكافأة لكل إحالة مؤهلة</label>
        <div class="row-2"><label>نقاط للمُحيل<input id="rpPts" type="number" min="0" value="${r.referralBonusPoints}"></label><label>نقاط للمستخدم الجديد<input id="rpNew" type="number" min="0" value="${r.referralNewUserBonusPoints}"></label></div>
        <label class="v16-check"><input type="checkbox" id="rpMs" ${p.milestonesEnabled ? 'checked' : ''}> مكافآت المراحل</label>
        <label>المراحل (سطر لكل مرحلة: العدد=النقاط)<textarea id="rpList" rows="4" dir="ltr">${p.milestones.map((m) => `${m.count}=${m.points}`).join('\n')}</textarea></label>
        <label class="v16-check"><input type="checkbox" id="rpAdm" ${p.adminAdjustmentsCountForRewards ? 'checked' : ''}> الاختيار الافتراضي: التعديلات الإدارية تُحتسب في المكافآت</label>
        <div class="btn-row"><button class="primary" id="rpSave">حفظ</button></div></div>`, (body, close) => {
        $('#rpSave', body).addEventListener('click', (ev) => busy(ev.target, async () => {
          const milestones = $('#rpList', body).value.split('\n').map((l) => l.split('=')).filter((x) => x.length === 2).map(([c, pt]) => ({ count: Number(c), points: Number(pt) }));
          await api('/admin/referrals/program', { method: 'PUT', body: { referralBonusPoints: Number($('#rpPts', body).value), referralNewUserBonusPoints: Number($('#rpNew', body).value), referralProgram: { perQualifiedEnabled: $('#rpPer', body).checked, milestonesEnabled: $('#rpMs', body).checked, milestones, adminAdjustmentsCountForRewards: $('#rpAdm', body).checked } } });
          note('تم الحفظ', 'success'); close();
        }));
      });
    } catch (err) { fail(err); }
  }

  /* ================================================================ VIP */
  const VIP_SRC = { PLAY: '▶️ Google Play (مدفوع)', LUCKY_WHEEL: '🎡 عجلة الحظ', REFERRAL_WHEEL: '🤝 عجلة الإحالات', ADMIN: '🛠️ منح إداري', LEGACY_MANUAL: '💳 دفع يدوي قديم', LEGACY: 'قديم' };
  async function loadVipAdmin() {
    const root = page('vipAdmin');
    root.innerHTML = `<div class="v16-tabs"><button class="active" data-vtab="subs">المشتركون</button><button data-vtab="plans">الباقات والمكافآت</button></div>
      <div data-vpane="subs"><div class="toolbar"><select id="vFilter"><option value="active">النشطون</option><option value="expiring">تنتهي خلال 7 أيام</option><option value="expired">المنتهية</option><option value="suspended">الموقوفة</option><option value="all">الكل</option></select><select id="vSource" aria-label="مصدر VIP"><option value="">كل المصادر</option><option value="PLAY">▶️ مدفوع عبر Google Play</option><option value="REWARD">🎡 جائزة عجلة (الحظ/الإحالات)</option><option value="LUCKY_WHEEL">🎡 عجلة الحظ</option><option value="REFERRAL_WHEEL">🤝 عجلة الإحالات</option><option value="ADMIN">🛠️ منح إداري</option><option value="LEGACY_MANUAL">💳 دفع يدوي قديم</option></select><input id="vQ" placeholder="بحث بالبريد / الاسم / ID"><button class="primary" id="vGo">عرض</button><button id="vGrant">منح VIP لمستخدم</button></div><div id="vList"></div></div>
      <div data-vpane="plans" class="hidden"></div>`;
    $$('[data-vtab]', root).forEach((b) => b.addEventListener('click', () => {
      $$('[data-vtab]', root).forEach((x) => x.classList.toggle('active', x === b));
      $$('[data-vpane]', root).forEach((p) => p.classList.toggle('hidden', p.dataset.vpane !== b.dataset.vtab));
      if (b.dataset.vtab === 'plans') renderVipPlans($('[data-vpane="plans"]', root));
    }));
    const list = () => busy($('#vGo', root), async () => {
      const r = await api(`/admin/vip/subscribers?filter=${$('#vFilter', root).value}&source=${encodeURIComponent($('#vSource', root).value)}&q=${encodeURIComponent($('#vQ', root).value.trim())}`);
      const gp = (g) => (g ? `<br><small class="muted">${e(g.state || '')}${g.autoRenewing ? ' • تجديد تلقائي' : g.state ? ' • بلا تجديد' : ''}</small>` : '');
      $('#vList', root).innerHTML = `<div class="muted">${num(r.total)} مشترك</div><div class="table-wrap card"><table><thead><tr><th>المستخدم</th><th>الباقة</th><th>المصدر</th><th>ينتهي</th><th>المتبقي</th><th></th></tr></thead><tbody>${r.items.map((u) => `<tr><td>${e(u.name)} ${u.active ? '👑' : ''}<br><small dir="ltr" class="muted">${e(u.email)}</small></td><td>${e(u.vipPlanKey || '—')}</td><td>${e(VIP_SRC[u.source] || u.source || '—')}${(u.sources || []).length > 1 ? `<br><small class="muted">${u.sources.map((x) => e(VIP_SRC[x] || x)).join(' + ')}</small>` : ''}${gp(u.googlePlay)}</td><td>${dt(u.vipProUntil)}</td><td>${u.active ? `${u.daysLeft} يوم` : '—'}</td><td><button class="act" data-vu="${e(u.id)}">إدارة</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">لا يوجد</td></tr>'}</tbody></table></div>`;
      $$('[data-vu]', root).forEach((b) => b.addEventListener('click', () => vipUserModal(b.dataset.vu)));
    });
    $('#vGo', root).addEventListener('click', list);
    $('#vSource', root).addEventListener('change', list);
    $('#vGrant', root).addEventListener('click', async () => {
      const q = prompt('بريد المستخدم أو ID'); if (!q) return;
      try { const r = await api(`/admin/points/users?q=${encodeURIComponent(q)}`); if (!r.items.length) throw new Error('لا يوجد مستخدم'); vipUserModal(r.items[0].id); } catch (err) { fail(err); }
    });
    list();
  }

  async function vipUserModal(id) {
    try {
      const [v, s] = await Promise.all([api(`/admin/vip/users/${encodeURIComponent(id)}`), api('/admin/vip/settings')]);
      const plans = s.vipPro.plans || [];
      modal(`VIP — ${v.user.email}`, `<div class="form-card">
        <div class="cards"><div class="kpi ${v.status.active ? 'accent' : ''}"><div class="kpi-label">الحالة</div><div class="kpi-value">${v.status.active ? `👑 نشط (${v.status.daysLeft} يوم)` : 'غير نشط'}</div></div><div class="kpi"><div class="kpi-label">ينتهي</div><div class="kpi-value">${dt(v.user.vipProUntil)}</div></div></div>
        <div class="grid-3"><label>الإجراء<select id="vaAction"><option value="GRANT">منح (مجاني)</option><option value="EXTEND">تمديد</option><option value="RENEW">تجديد</option><option value="GIFT">هدية</option><option value="SET_PERIOD">تحديد البداية والنهاية</option><option value="SUSPEND">إيقاف مؤقت</option><option value="RESUME">استئناف</option><option value="CANCEL">إلغاء</option></select></label>
          <label>الباقة<select id="vaPlan"><option value="">—</option>${plans.map((p) => `<option value="${e(p.key)}">${e(p.icon || '👑')} ${e(p.name)} (${p.durationDays} يوم)</option>`).join('')}</select></label>
          <label>المدة (أيام)<input id="vaDays" type="number" min="1" max="3650" value="30"></label></div>
        <div class="row-2"><label>البداية<input id="vaStart" type="datetime-local"></label><label>النهاية<input id="vaEnd" type="datetime-local"></label></div>
        <label>السبب / ملاحظة<input id="vaNote"></label>
        <div class="btn-row"><button class="primary" id="vaGo">تنفيذ</button></div>
        <p class="muted">ملاحظة: إلغاء أو إيقاف VIP هنا يوقف المزايا داخل TIKBOZ فقط. اشتراك Google Play المدفوع يُلغيه المستخدم من متجر Play (أو يُسترجع من Play Console)، وتصل الحالة تلقائياً (إشعارات RTDN إن كانت مهيّأة، ومزامنة الخادم كل 30 دقيقة قرب التجديد) أو بزر «مزامنة مع Google».</p>
        <h4>السجل</h4><div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>النوع</th><th>المصدر</th><th>الحالة</th><th>من</th><th>إلى</th><th>الطريقة</th></tr></thead><tbody>${v.history.map((h) => `<tr><td>${dt(h.createdAt)}</td><td>${e(h.kind || '—')}</td><td>${e(VIP_SRC[h.source] || h.source || '—')}${h.storeState ? `<br><small class="muted">${e(h.storeState)}</small>` : ''}</td><td>${statusBadge(h.status)}</td><td>${dt(h.startsAt)}</td><td>${dt(h.expiresAt)}</td><td>${e(h.method)}${h.method === 'google_play' ? `<br><button class="act" data-gpsync="${e(h.id)}">مزامنة مع Google</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">لا يوجد</td></tr>'}</tbody></table></div></div>`, (body, close) => {
        // v1.9: re-read a Google Play subscription now (renewal, cancellation, expiry)
        $$('[data-gpsync]', body).forEach((b) => b.addEventListener('click', (ev) => busy(ev.target, async () => {
          const r = await api(`/admin/payments/play-subscriptions/${encodeURIComponent(b.dataset.gpsync)}/sync`, { method: 'POST', body: {} });
          note(`Google Play: ${r.storeState || r.status || 'تمت المزامنة'}`, 'success'); close(); vipUserModal(id);
        })));
        $('#vaGo', body).addEventListener('click', (ev) => busy(ev.target, async () => {
          const action = $('#vaAction', body).value;
          const payload = { action, planKey: $('#vaPlan', body).value || null, days: Number($('#vaDays', body).value), note: $('#vaNote', body).value, reason: $('#vaNote', body).value,
            startAt: fromLocalInput($('#vaStart', body).value), endAt: fromLocalInput($('#vaEnd', body).value) };
          if (['SUSPEND', 'CANCEL'].includes(action) && !confirm('سيتوقف VIP ومزاياه فوراً. متابعة؟')) return;
          await api(`/admin/vip/users/${encodeURIComponent(id)}/action`, { method: 'POST', body: payload });
          note('تم', 'success'); close(); loadVipAdmin();
        }));
      });
    } catch (err) { fail(err); }
  }

  async function renderVipPlans(root) {
    root.innerHTML = '<div class="muted">…</div>';
    try {
      const s = await api('/admin/vip/settings'); const v = s.vipPro; const rw = v.rewards || {};
      const row = (p, i) => `<div class="card v16-plan" data-i="${i}">
        <div class="grid-3"><label>المفتاح<input data-f="key" value="${e(p.key)}" dir="ltr"></label><label>الاسم<input data-f="name" value="${e(p.name)}"></label><label>معرّف Google Play<input data-f="productId" value="${e(p.productId || p.key)}" dir="ltr"></label></div>
        <div class="grid-3"><label>السعر (سنت)<input data-f="priceCents" type="number" min="1" value="${p.priceCents}"></label><label>المدة (أيام)<input data-f="durationDays" type="number" min="1" value="${p.durationDays}"></label>
          <label>النوع<select data-f="period">${['WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY', 'CUSTOM'].map((x) => `<option ${p.period === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label></div>
        <div class="grid-3"><label>نقاط إضافية لكل مهمة<input data-f="bonusPerTask" type="number" min="0" value="${p.bonusPerTask}"></label><label>الأيقونة<input data-f="icon" value="${e(p.icon || '👑')}"></label><label>اللون<input data-f="color" type="color" value="${e(p.color || '#F5B300')}"></label></div>
        <div class="grid-3"><label>الترتيب<input data-f="sortOrder" type="number" value="${p.sortOrder}"></label><label>خصم %<input data-f="discountPct" type="number" min="0" max="90" value="${p.discountPct || 0}"></label><label>شارة العرض<input data-f="badge" value="${e(p.badge || '')}"></label></div>
        <label>المزايا (سطر لكل ميزة)<textarea data-f="perks" rows="2">${e((p.perks || []).join('\n'))}</textarea></label>
        <label>منتجات Google Play المخفّضة لجوائز «خصم VIP» (سطر لكل خصم: النسبة=معرّف المنتج، مثال 20=vip_month_20off)<textarea data-f="discountProducts" rows="2" dir="ltr">${e(Object.keys(p.discountProducts || {}).map((k) => `${k}=${p.discountProducts[k]}`).join('\n'))}</textarea></label>
        <div class="btn-row"><label class="v16-check"><input type="checkbox" data-f="enabled" ${p.enabled !== false ? 'checked' : ''}> مفعّلة</label><button type="button" class="act danger" data-del="${i}">حذف</button></div></div>`;
      let plans = (v.plans || []).slice();
      const draw = () => {
        root.innerHTML = `<div class="card form-card"><h3>إعدادات VIP</h3><div class="grid-3"><label class="v16-check"><input type="checkbox" id="vsEnabled" ${v.enabled !== false ? 'checked' : ''}> تفعيل VIP</label><label>العملة<input id="vsCur" value="${e(v.currency || 'USD')}"></label><span></span></div>
          <h4>مكافآت VIP (0 = معطّلة)</h4><div class="grid-3"><label>يومية<input id="vsDaily" type="number" min="0" value="${rw.dailyPoints || 0}"></label><label>عند تسجيل الدخول (مرة يومياً)<input id="vsLogin" type="number" min="0" value="${rw.loginPoints || 0}"></label><label>عند التجديد<input id="vsRenew" type="number" min="0" value="${rw.renewalPoints || 0}"></label><label>هدية عند المنح الإداري<input id="vsGift" type="number" min="0" value="${rw.grantGiftPoints || 0}"></label></div></div>
          <div id="vsPlans">${plans.map(row).join('')}</div>
          <div class="btn-row"><button id="vsAdd" type="button">+ باقة جديدة</button><button class="primary" id="vsSave">حفظ الكل</button></div>`;
        $$('[data-del]', root).forEach((b) => b.addEventListener('click', () => { if (confirm('حذف الباقة؟ المشتركون الحاليون يحتفظون باشتراكهم.')) { plans = readPlans(); plans.splice(Number(b.dataset.del), 1); draw(); } }));
        $('#vsAdd', root).addEventListener('click', () => { plans = readPlans(); plans.push({ key: `vip_${Date.now().toString(36)}`, name: 'VIP', priceCents: 499, durationDays: 30, bonusPerTask: 25, enabled: true, sortOrder: plans.length, period: 'MONTHLY', perks: [] }); draw(); });
        $('#vsSave', root).addEventListener('click', (ev) => busy(ev.target, async () => {
          const body = { enabled: $('#vsEnabled', root).checked, currency: $('#vsCur', root).value.trim() || 'USD', rewards: { dailyPoints: Number($('#vsDaily', root).value), loginPoints: Number($('#vsLogin', root).value), renewalPoints: Number($('#vsRenew', root).value), grantGiftPoints: Number($('#vsGift', root).value) }, plans: readPlans() };
          await api('/admin/vip/settings', { method: 'PUT', body }); note('تم حفظ VIP', 'success'); renderVipPlans(root);
        }));
      };
      const readPlans = () => $$('.v16-plan', root).map((card) => {
        const o = {};
        $$('[data-f]', card).forEach((el) => {
          const f = el.dataset.f;
          if (f === 'discountProducts') {
            // "20=vip_month_20off" per line -> { "20": "vip_month_20off" } (the server validates the % and the product id)
            o[f] = {}; el.value.split('\n').map((x) => x.trim()).filter(Boolean).forEach((line) => { const [k, v] = line.split('=').map((x) => (x || '').trim()); if (k && v) o[f][k] = v; });
            return;
          }
          o[f] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : f === 'perks' ? el.value.split('\n').map((x) => x.trim()).filter(Boolean) : el.value.trim();
        });
        return o;
      });
      draw();
    } catch (err) { root.innerHTML = `<div class="result-box bad">${e(err.message)}</div>`; }
  }

  /* ================================================================ PAYMENTS */
  async function loadPaymentsV16() {
    const root = page('paymentsV16');
    root.innerHTML = `<div class="v16-tabs"><button class="active" data-ptab="tx">سجل المعاملات</button><button data-ptab="methods">Google Play Billing</button><button data-ptab="events">إشعارات Google Play (RTDN)</button></div>
      <div data-ppane="tx"><div class="toolbar"><select id="txStatus"><option value="">كل الحالات</option>${['PENDING', 'APPROVED', 'FAILED', 'CANCELLED', 'REJECTED', 'REFUNDED'].map((x) => `<option>${x}</option>`).join('')}</select><input id="txQ" placeholder="بحث: بريد / رقم المعاملة / مرجع المزود"><button class="primary" id="txGo">عرض</button></div><div id="txBox"></div></div>
      <div data-ppane="methods" class="hidden"></div><div data-ppane="events" class="hidden"></div>`;
    $$('[data-ptab]', root).forEach((b) => b.addEventListener('click', () => {
      $$('[data-ptab]', root).forEach((x) => x.classList.toggle('active', x === b));
      $$('[data-ppane]', root).forEach((p) => p.classList.toggle('hidden', p.dataset.ppane !== b.dataset.ptab));
      if (b.dataset.ptab === 'methods') renderPaymentMethods($('[data-ppane="methods"]', root));
      if (b.dataset.ptab === 'events') renderPaymentEvents($('[data-ppane="events"]', root));
    }));
    const go = () => busy($('#txGo', root), async () => {
      const qs = new URLSearchParams(); if ($('#txStatus', root).value) qs.set('status', $('#txStatus', root).value); if ($('#txQ', root).value.trim()) qs.set('q', $('#txQ', root).value.trim());
      const r = await api(`/admin/payments/transactions?${qs}`);
      $('#txBox', root).innerHTML = `<div class="muted">${num(r.total)} معاملة — لا تُضاف النقاط إلا عند الحالة «APPROVED» (مدفوع) بعد التحقق.</div><div class="table-wrap card"><table><thead><tr><th>التاريخ</th><th>المعرّف</th><th>المستخدم</th><th>الباقة</th><th>السعر</th><th>الطريقة</th><th>النقاط</th><th>الحالة</th><th>مرجع المزود</th><th></th></tr></thead><tbody>${r.items.map((p) => `<tr><td>${dt(p.createdAt)}</td><td><small dir="ltr">${e(p.id.slice(0, 8))}</small></td><td>${e(p.user ? p.user.email : '')}</td><td>${e(p.package ? p.package.name : '')}</td><td>${e(p.price)} ${e(p.currency)}</td><td>${e(p.method)}</td><td>${num(p.pointsGiven)}</td><td>${statusBadge(p.status)}</td><td><small dir="ltr">${e(p.providerRef || p.transactionId || '—')}</small></td><td>${p.status === 'PENDING' ? `<button class="act success" data-pa="APPROVE" data-id="${e(p.id)}">اعتماد</button><button class="act danger" data-pa="REJECT" data-id="${e(p.id)}">رفض</button>` : ''}${p.status === 'APPROVED' ? `<button class="act warn" data-pa="REFUND" data-id="${e(p.id)}">استرجاع</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="10" class="muted">لا يوجد</td></tr>'}</tbody></table></div>`;
      $$('[data-pa]', root).forEach((b) => b.addEventListener('click', () => busy(b, async () => {
        const action = b.dataset.pa; const body = { action };
        if (action === 'APPROVE' && !confirm('اعتماد الدفع وإضافة النقاط؟ تأكد من وصول المبلغ فعلاً.')) return;
        if (action === 'REJECT') { body.reason = prompt('سبب الرفض') || ''; }
        if (action === 'REFUND') { body.reason = prompt('سبب الاسترجاع') || ''; const t = prompt('سيتم سحب نقاط الشراء من المستخدم. اكتب REFUND للتأكيد'); if (t !== 'REFUND') return; body.confirm = 'REFUND'; }
        const r2 = await api(`/admin/payments/transactions/${b.dataset.id}/action`, { method: 'POST', body });
        note(action === 'REFUND' ? `تم الاسترجاع: سُحبت ${r2.reversed} نقطة${r2.shortfall !== '0' ? ` (عجز ${r2.shortfall})` : ''}` : 'تم', 'success'); go();
      })));
    });
    $('#txGo', root).addEventListener('click', go); go();
  }

  /** v1.8: Google Play Billing is the only payment method — server status only (secrets never leave the server). */
  async function renderPaymentMethods(root) {
    root.innerHTML = '<div class="muted">…</div>';
    try {
      const r = await api('/admin/payments/methods'); const gp = r.providers.google_play; const rt = gp.rtdn || {};
      root.innerHTML = `<div class="card"><h3>Google Play Billing — طريقة الدفع الوحيدة</h3><div class="warn-list">
        <div class="warn-item ${gp.configured ? 'info' : 'error'}">التحقق من المشتريات عبر Google Play Developer API: ${gp.configured ? 'مهيّأ' : 'غير مهيّأ — أضف GOOGLE_PLAY_SERVICE_ACCOUNT_JSON في Render'} (<span dir="ltr">${e(gp.packageName)}</span>)</div>
        <div class="warn-item ${rt.configured ? 'info' : 'warn'}">الإشعارات الفورية (RTDN): ${rt.configured ? `مهيّأة (${e(rt.mode)})` : 'غير مهيّأة — اضبط GOOGLE_PLAY_RTDN_AUDIENCE أو GOOGLE_PLAY_RTDN_TOKEN'} — نقطة الاستقبال: <span dir="ltr">${e(rt.endpoint || '')}</span></div></div>
        <p class="muted">النقاط تُضاف وVIP يُفعَّل فقط بعد أن يؤكد Google Play عملية الشراء على الخادم. التجديد والإلغاء والتعليق والاسترداد تصل عبر RTDN ويُعاد التحقق منها من Google دائماً.</p>
        <p class="muted">أُزيلت: ${(r.removed || []).map((k) => `<code>${e(k)}</code>`).join(' ')} — سجلاتها القديمة باقية في «سجل المعاملات».</p></div>`;
    } catch (err) { root.innerHTML = `<div class="result-box bad">${e(err.message)}</div>`; }
  }

  async function renderPaymentEvents(root) {
    try {
      const r = await api('/admin/payments/events');
      root.innerHTML = `<div class="muted">كل إشعار من Google Play يُسجَّل مرة واحدة (معرّف الرسالة)، ولا يُعالج إلا بعد التحقق من مصدره وإعادة قراءة الحالة من Google.</div><div class="table-wrap card"><table><thead><tr><th>التاريخ</th><th>المزود</th><th>الحدث</th><th>النوع</th><th>الحالة</th><th>الطلب</th><th>الخطأ</th></tr></thead><tbody>${r.items.map((x) => `<tr><td>${dt(x.createdAt)}</td><td>${e(x.provider)}</td><td><small dir="ltr">${e(x.eventId)}</small></td><td>${e(x.type)}</td><td>${statusBadge(x.status)}</td><td><small dir="ltr">${e((x.purchaseId || '').slice(0, 8))}</small></td><td>${e(x.error || '')}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">لا يوجد</td></tr>'}</tbody></table></div>`;
    } catch (err) { root.innerHTML = `<div class="result-box bad">${e(err.message)}</div>`; }
  }

  /* ================================================================ E-MAIL CENTER */
  async function loadEmailCenter() {
    const root = page('emailCenter');
    root.innerHTML = '<div class="muted">…</div>';
    try {
      const [st, logs] = await Promise.all([api('/admin/email/status'), api('/admin/email/logs')]);
      const p = st.provider;
      root.innerHTML = `<div class="grid-2 v16-grid"><div class="card form-card"><h3>✉️ إعدادات البريد</h3>
        <div class="warn-list"><div class="warn-item ${p.ready ? 'info' : 'error'}">المزود: <b>${e(p.provider)}</b> — ${p.ready ? 'جاهز' : 'غير جاهز (تحقق من EMAIL_API_KEY في Render)'}</div><div class="warn-item info">المرسل: ${e(p.fromName)} &lt;<span dir="ltr">${e(p.fromEmail)}</span>&gt;</div></div>
        <div class="cards"><div class="kpi"><div class="kpi-label">مرسلة (24 ساعة)</div><div class="kpi-value">${st.last24h.sent}</div></div><div class="kpi"><div class="kpi-label">فاشلة</div><div class="kpi-value">${st.last24h.failed}</div></div><div class="kpi"><div class="kpi-label">مرفوضة قبل الإرسال</div><div class="kpi-value">${st.last24h.skipped}</div></div></div>
        <label>إرسال رسالة اختبار إلى<input id="eTo" dir="ltr" value="${e(me().email || '')}"></label><div class="btn-row"><button class="primary" id="eTest">إرسال اختبار</button></div><div id="eResult"></div>
        <p class="muted">قبول المزود للرسالة لا يثبت وصولها: افتح صندوق الوارد (أو البريد المزعج) للتأكد.</p></div>
        <div class="card"><h3>سجل البريد</h3><div class="toolbar"><select id="eStatus"><option value="">كل الحالات</option><option>SENT</option><option>FAILED</option><option>SKIPPED</option></select><select id="ePurpose"><option value="">كل الأنواع</option><option>PASSWORD_RESET</option><option>VERIFY_EMAIL</option><option>DELETE_ACCOUNT</option><option>TEST</option></select><button id="eFilter">عرض</button></div><div id="eLogs"></div></div></div>`;
      const drawLogs = (items) => { $('#eLogs', root).innerHTML = `<div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>النوع</th><th>إلى</th><th>الحالة</th><th>السبب</th></tr></thead><tbody>${items.map((l) => `<tr><td>${dt(l.createdAt)}</td><td>${e(l.purpose)}</td><td dir="ltr">${e(l.toMasked)}</td><td>${statusBadge(l.status)}</td><td>${e(l.errorCode || '')} ${l.errorMessage ? `<br><small class="muted">${e(l.errorMessage)}</small>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">لا يوجد</td></tr>'}</tbody></table></div>`; };
      drawLogs(logs.items);
      $('#eFilter', root).addEventListener('click', (ev) => busy(ev.target, async () => { const qs = new URLSearchParams(); if ($('#eStatus', root).value) qs.set('status', $('#eStatus', root).value); if ($('#ePurpose', root).value) qs.set('purpose', $('#ePurpose', root).value); drawLogs((await api(`/admin/email/logs?${qs}`)).items); }));
      $('#eTest', root).addEventListener('click', (ev) => busy(ev.target, async () => {
        try { const r = await api('/admin/email/test', { method: 'POST', body: { to: $('#eTo', root).value.trim() } }); $('#eResult', root).innerHTML = `<div class="result-box ok">✅ قبِل المزود الرسالة (${e(r.providerMessageId || '')}). ${e(r.note)}</div>`; }
        catch (err) { $('#eResult', root).innerHTML = `<div class="result-box bad">❌ ${e(err.data && err.data.code || '')} ${e(err.message)}</div>`; }
      }));
    } catch (err) { root.innerHTML = `<div class="result-box bad">${e(err.message)}</div>`; }
  }

  /* ================================================================ LEGAL LINKS */
  async function loadLegalLinks() {
    const root = page('legalLinks');
    try {
      const r = await api('/admin/settings/links');
      root.innerHTML = `<div class="card form-card"><h3>🔗 سياسة الخصوصية وشروط الاستخدام</h3>
        <p class="muted">تُطبّق في التطبيق فوراً بدون تحديث. الروابط القديمة (TikBoost) أو غير الآمنة تُستبدل تلقائياً بالروابط الرسمية.</p>
        <label>سياسة الخصوصية<div class="v16-inline"><input id="lkPrivacy" dir="ltr" value="${e(r.links.privacyUrl)}"><button type="button" data-check="lkPrivacy">معاينة</button><a href="${e(r.links.privacyUrl)}" target="_blank" rel="noopener">فتح</a></div></label>
        <label>شروط الاستخدام<div class="v16-inline"><input id="lkTerms" dir="ltr" value="${e(r.links.termsUrl)}"><button type="button" data-check="lkTerms">معاينة</button><a href="${e(r.links.termsUrl)}" target="_blank" rel="noopener">فتح</a></div></label>
        <div id="lkResult"></div>
        <div class="btn-row"><button class="primary" id="lkSave">حفظ</button><button type="button" id="lkDefaults">استعادة الروابط الرسمية</button></div></div>`;
      $$('[data-check]', root).forEach((b) => b.addEventListener('click', () => busy(b, async () => {
        const url = $(`#${b.dataset.check}`, root).value.trim();
        const x = (await api('/admin/links/check', { method: 'POST', body: { url } })).result;
        $('#lkResult', root).innerHTML = `<div class="result-box ${x.ok ? 'ok' : 'bad'}">${x.ok ? '✅ الرابط يعمل' : '❌ الرابط لا يعمل'} — ${e(x.status || x.error || '')} ${x.title ? `• «${e(x.title)}»` : ''}</div>`;
      })));
      $('#lkDefaults', root).addEventListener('click', () => { $('#lkPrivacy', root).value = r.defaults.privacyUrl; $('#lkTerms', root).value = r.defaults.termsUrl; });
      $('#lkSave', root).addEventListener('click', (ev) => busy(ev.target, async () => { await api('/admin/settings/links', { method: 'PUT', body: { privacyUrl: $('#lkPrivacy', root).value.trim(), termsUrl: $('#lkTerms', root).value.trim() } }); note('تم الحفظ', 'success'); loadLegalLinks(); }));
    } catch (err) { root.innerHTML = `<div class="result-box bad">${e(err.message)}</div>`; }
  }

  /* ================================================================ AUDIT */
  async function loadAudit() {
    const root = page('audit');
    root.innerHTML = '<div class="toolbar"><input id="auAction" placeholder="الإجراء (مثال: POINTS, VIP, MAINTENANCE, ROLE)"><button class="primary" id="auGo">عرض</button></div><div id="auBox"></div>';
    const go = () => busy($('#auGo', root), async () => {
      const r = await api(`/admin/audit?action=${encodeURIComponent($('#auAction', root).value.trim())}`);
      $('#auBox', root).innerHTML = `<div class="muted">${num(r.total)} عملية — سجل غير قابل للتعديل أو الحذف.</div><div class="table-wrap card"><table><thead><tr><th>التاريخ</th><th>المشرف</th><th>الإجراء</th><th>الهدف</th><th>التفاصيل</th></tr></thead><tbody>${r.items.map((x) => `<tr><td>${dt(x.createdAt)}</td><td>${e(x.actor ? `${x.actor.name} (${x.actor.role})` : '')}</td><td>${e(x.action)}</td><td><small dir="ltr">${e(x.target || '')}</small></td><td><small dir="ltr" class="v16-json">${e(JSON.stringify(x.details || {}).slice(0, 300))}</small></td></tr>`).join('')}</tbody></table></div>`;
    });
    $('#auGo', root).addEventListener('click', go); go();
  }

  /* ================================================================ registry */
  const LOADERS = { maintenance: loadMaintenance, points: loadPoints, referralsAdmin: loadReferralsAdmin, vipAdmin: loadVipAdmin, paymentsV16: loadPaymentsV16, emailCenter: loadEmailCenter, legalLinks: loadLegalLinks, audit: loadAudit };
  const TITLES = { maintenance: 'الصيانة والتحديثات', points: 'إدارة النقاط', referralsAdmin: 'إدارة الإحالات', vipAdmin: 'إدارة VIP', paymentsV16: 'المدفوعات والمعاملات', emailCenter: 'البريد الإلكتروني', legalLinks: 'الخصوصية والشروط', audit: 'سجل التدقيق' };
  window.V16 = {
    load(name) { const f = LOADERS[name]; if (f) f(); },
    title(name) { return TITLES[name]; },
  };
})();
