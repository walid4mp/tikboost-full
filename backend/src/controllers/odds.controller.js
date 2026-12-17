/** TIKBOZ v1.10 — published odds: JSON for the app (/api/odds, /api/odds/me) and a public page (/odds). */
const odds = require('../services/odds.service');
const { asyncHandler } = require('../utils/helpers');

const publicJson = asyncHandler(async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ success: true, ...(await odds.publicOdds()) });
});

const mine = asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, ...(await odds.personalOdds(req.user.id)) });
});

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (n) => `${Number(n).toFixed(2)}%`;

function rowsHtml(rows) {
  if (!rows.length) return '<p class="muted">لا توجد جوائز متاحة حالياً · No prizes available right now</p>';
  return `<table><thead><tr><th>الجائزة · Prize</th><th>النوع · Type</th><th>الاحتمال · Chance</th><th>ملاحظات · Notes</th></tr></thead><tbody>${rows.map((r) => {
    const notes = [];
    if (r.stockLeft != null) notes.push(`الكمية المتبقية ${r.stockLeft}`);
    if (r.maxWinsPerUser != null) notes.push(`حد ${r.maxWinsPerUser} لكل مستخدم`);
    if (r.maxWinners != null) notes.push(`حد ${r.maxWinners} فائز`);
    if (r.endsAt) notes.push(`حتى ${r.endsAt.slice(0, 10)}`);
    return `<tr><td>${esc(r.label)}</td><td>${esc(r.typeLabel || r.type)}</td><td><b>${pct(r.chancePct)}</b></td><td>${esc(notes.join(' · '))}</td></tr>`;
  }).join('')}</tbody></table>`;
}

const page = asyncHandler(async (_req, res) => {
  const d = await odds.publicOdds();
  const wheel = (key, ar, en) => {
    const g = d.wheels[key];
    return `<h2>${ar} · ${en}</h2>
<h3>المستخدمون العاديون · Standard users</h3>${rowsHtml(g.standard)}
${g.vipDiffers ? `<h3>مشتركو VIP · VIP subscribers</h3>${rowsHtml(g.vip)}` : '<p class="muted">الجدول نفسه لمشتركي VIP · Same table for VIP subscribers</p>'}
${g.targetedPrizes ? `<p class="muted">توجد ${g.targetedPrizes} جائزة مخصّصة لمستخدمين محددين؛ يرى كل مستخدم احتمالاته الدقيقة داخل التطبيق. · ${g.targetedPrizes} prize(s) are for selected users only; each user sees their exact odds in the app.</p>` : ''}`;
  };
  const chest = d.chest.enabled
    ? `<table><thead><tr><th>المكافأة · Reward</th><th>الاحتمال · Chance</th></tr></thead><tbody>${d.chest.rows.map((r) => `<tr><td>${esc(r.label)} · ${esc(r.labelEn)}</td><td><b>${pct(r.chancePct)}</b></td></tr>`).join('')}</tbody></table><p class="muted">${esc(d.chest.note.ar)} · ${esc(d.chest.note.en)}</p>`
    : '<p class="muted">الصندوق اليومي غير مفعّل · The daily chest is off</p>';
  res.set('Cache-Control', 'public, max-age=60');
  res.type('html').send(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>TIKBOZ — احتمالات الجوائز · Prize odds</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;max-width:860px;margin:0 auto;padding:20px;line-height:1.6;color:#1c1c28;background:#fafafc}
h1{font-size:1.5rem}h2{margin-top:2rem;border-bottom:2px solid #7c3aed;padding-bottom:4px}table{width:100%;border-collapse:collapse;margin:8px 0;background:#fff}
th,td{border:1px solid #ddd;padding:8px;text-align:start;vertical-align:top}th{background:#f1ecff}.muted{color:#666;font-size:.9rem}li{margin:4px 0}</style></head><body>
<h1>TIKBOZ — احتمالات الجوائز وطريقة الاختيار · Prize odds and selection method</h1>
<p class="muted">آخر تحديث · Updated: ${esc(d.generatedAt)} (UTC) — الأرقام تُحسب مباشرة من إعدادات السحب الحالية · computed live from the current draw settings.</p>
<h2>طريقة الاختيار · How prizes are chosen</h2>
<ul>${d.method.ar.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
<ul dir="ltr" lang="en">${d.method.en.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
${wheel('LUCKY', 'عجلة الحظ', 'Lucky wheel')}
${wheel('REFERRAL', 'عجلة الإحالات', 'Referral wheel')}
<h2>الصندوق اليومي · Daily chest</h2>${chest}
</body></html>`);
});

module.exports = { publicJson, mine, page };
