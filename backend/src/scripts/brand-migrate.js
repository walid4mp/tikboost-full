/**
 * TIKBOZ rebrand of the VALUES STORED IN THE DATABASE (AppSetting `system_config`). Idempotent; runs at boot.
 *
 * Only values that still equal the OLD built-in defaults are replaced; anything an administrator customised is kept
 * as it is. Nothing is deleted and no user data (accounts, points, history, notifications) is touched.
 */
const prisma = require('../config/db');
const { SETTINGS_KEY } = require('../services/appSettings.service');

const norm = (v) => String(v == null ? '' : v).trim().toLowerCase().replace(/\/+$/, '');

const RULES = [
  { path: ['app', 'name'], from: ['tikboost.wh', 'tikboost', 'tik boost'], to: 'TIKBOZ' },
  { path: ['app', 'privacyUrl'], from: ['https://whsto.com/tikboost/privacy'], to: 'https://WHSTO.com/tikboz/privacy/' },
  { path: ['app', 'termsUrl'], from: ['https://whsto.com/tikboost/terms'], to: 'https://WHSTO.com/tikboz/terms/' },
  { path: ['notifications', 'reviewTitle'], from: ['قيّم tikboost.wh ⭐'], to: 'قيّم TIKBOZ ⭐' },
];

function getAt(obj, path) { return path.reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj); }
function setAt(obj, path, value) {
  let o = obj;
  for (const k of path.slice(0, -1)) o = o[k];
  o[path[path.length - 1]] = value;
}

/** Pure: returns the rebranded copy of a settings object and the list of paths that changed. */
function applyBrandRules(json) {
  const next = JSON.parse(JSON.stringify(json || {}));
  const changed = [];
  for (const rule of RULES) {
    const cur = getAt(next, rule.path);
    if (typeof cur !== 'string') continue;
    if (rule.from.includes(norm(cur)) && cur !== rule.to) { setAt(next, rule.path, rule.to); changed.push(rule.path.join('.')); }
  }
  return { next, changed };
}

async function migrateBrandSettings() {
  const row = await prisma.appSetting.findUnique({ where: { key: SETTINGS_KEY } });
  if (!row || !row.valueJson) return { changed: [] };
  const { next, changed } = applyBrandRules(row.valueJson);
  if (changed.length) {
    await prisma.appSetting.update({ where: { key: SETTINGS_KEY }, data: { valueJson: next } });
    console.log(`[brand] stored settings rebranded to TIKBOZ: ${changed.join(', ')}`);
  }
  return { changed };
}

module.exports = { migrateBrandSettings, applyBrandRules, RULES };
