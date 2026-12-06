const bcrypt = require('bcrypt');
const r = require('express').Router();
const prisma = require('../config/db');
const { AppError } = require('../utils/errors');
const { signAccess, signRefresh, verifyRefresh } = require('../utils/jwt');
const { truthyIp, randomToken } = require('../utils/helpers');
const { setAuthCookies } = require('../utils/authCookies');
const { adminLoginLimiter } = require('../middleware/authRateLimit');
const { effectivePermissions } = require('../middleware/adminPermissions');

const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'MODERATOR', 'FINANCE'];

async function issueAdminTokens(user) {
  const accessToken = signAccess({ sub: user.id, role: user.role, tv: user.sessionVersion || 0 });
  const refreshToken = signRefresh({ sub: user.id, role: user.role, type: 'refresh', jti: randomToken(16) });
  const payload = verifyRefresh(refreshToken);
  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      token: refreshToken,
      expiresAt: new Date(payload.exp * 1000),
    },
  });
  return { accessToken, refreshToken };
}

r.post('/login', adminLoginLimiter, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!email || !password) throw new AppError('Email and password are required', 400);

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) return res.status(401).json({ success: false, message: 'Invalid credentials' });

    const ok = await bcrypt.compare(password, user.password);
    if (!ok) return res.status(401).json({ success: false, message: 'Invalid credentials' });
    if (!ADMIN_ROLES.includes(user.role)) {
      return res.status(403).json({ success: false, message: 'Not an admin' });
    }
    if (user.status === 'BANNED' || user.deletedAt) throw new AppError('Account banned', 403);
    if (user.status === 'FROZEN' && user.freezeUntil && user.freezeUntil > new Date()) {
      throw new AppError('Account frozen', 403);
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date(), lastIp: truthyIp(req) },
    });

    const { accessToken, refreshToken } = await issueAdminTokens(user);
    setAuthCookies(res, accessToken, refreshToken);

    res.json({
      success: true,
      accessToken,
      refreshToken,
      admin: { id: user.id, name: user.name, email: user.email, role: user.role, status: user.status, adminPermissions: user.adminPermissions, effectivePermissions: effectivePermissions(user) },
    });
  } catch (e) {
    next(e);
  }
});

module.exports = r;
