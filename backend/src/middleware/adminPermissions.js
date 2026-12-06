const { AppError } = require('../utils/errors');

/**
 * Admin permissions (TIKBOZ v1.6).
 *
 * SUPER_ADMIN has every permission. Other staff roles get EXACTLY the list a Super Admin stored on their account
 * (User.adminPermissions); '*' means every permission. Until v1.5 an empty list meant "everything": staff accounts
 * without an explicit list now receive their ROLE DEFAULTS below (least privilege). High-risk permissions
 * (admins, bulk grants, referral reset, backup reset codes) are never part of a default.
 */
const ALL_PERMISSIONS = [
  // since v1.0
  'dashboard', 'users', 'campaigns', 'purchases', 'reports', 'notifications',
  'logs', 'ads', 'packages', 'offers', 'rewards', 'wheels', 'admins', 'settings', 'analytics',
  // v1.6
  'points',                // individual points management + points ledger
  'points_bulk',           // group grants (many / all / VIP / filters)
  'referrals',             // referral management (adjust / correct)
  'referrals_reset',       // reset a user's referral count to zero
  'vip',                   // VIP subscribers, plans and VIP rewards
  'payments',              // payment methods, payment log, refunds
  'maintenance',           // maintenance mode + app updates
  'email',                 // e-mail provider status, test e-mail, e-mail log (incl. failure reasons)
  'password_reset_reveal', // see/regenerate a backup reset code (every access is audited)
  'audit',                 // audit log
];

const HIGH_RISK = ['admins', 'points_bulk', 'referrals_reset', 'password_reset_reveal'];

const ROLE_DEFAULTS = {
  ADMIN: ALL_PERMISSIONS.filter((p) => !HIGH_RISK.includes(p)),
  MODERATOR: ['dashboard', 'users', 'campaigns', 'reports', 'notifications', 'logs'],
  FINANCE: ['dashboard', 'purchases', 'packages', 'offers', 'payments', 'vip', 'points', 'logs', 'analytics'],
};

const STAFF_ROLES = ['ADMIN', 'MODERATOR', 'FINANCE', 'SUPER_ADMIN'];

function effectivePermissions(user) {
  if (!user) return [];
  if (user.role === 'SUPER_ADMIN') return ALL_PERMISSIONS.slice();
  if (!ROLE_DEFAULTS[user.role]) return [];
  const list = Array.isArray(user.adminPermissions) ? user.adminPermissions : [];
  if (list.includes('*')) return ALL_PERMISSIONS.slice();
  if (list.length === 0) return ROLE_DEFAULTS[user.role].slice();
  return ALL_PERMISSIONS.filter((p) => list.includes(p));
}

function hasAdminPermission(user, permission) {
  if (!user) return false;
  if (user.role === 'SUPER_ADMIN') return true;
  return effectivePermissions(user).includes(permission);
}

/** Accepts one permission or a list (any of them is enough). */
const requireAdminPermission = (permission) => (req, _res, next) => {
  const wanted = Array.isArray(permission) ? permission : [permission];
  if (!wanted.some((p) => hasAdminPermission(req.user, p))) {
    return next(new AppError(`Missing admin permission: ${wanted.join(' | ')}`, 403, 'ADMIN_PERMISSION_DENIED'));
  }
  return next();
};

const requireSuperAdmin = (req, _res, next) => {
  if (req.user?.role !== 'SUPER_ADMIN') return next(new AppError('Super admin required', 403, 'SUPER_ADMIN_REQUIRED'));
  return next();
};

/** Keeps only known permission keys (plus '*'), without duplicates. */
function sanitizePermissions(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((p) => p === '*' || ALL_PERMISSIONS.includes(p)))];
}

module.exports = {
  ALL_PERMISSIONS,
  HIGH_RISK,
  ROLE_DEFAULTS,
  STAFF_ROLES,
  effectivePermissions,
  hasAdminPermission,
  requireAdminPermission,
  requireSuperAdmin,
  sanitizePermissions,
};
