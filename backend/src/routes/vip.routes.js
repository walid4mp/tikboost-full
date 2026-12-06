const r = require('express').Router();
const { authRequired, requireRole } = require('../middleware/auth');
const { requireAdminPermission } = require('../middleware/adminPermissions');
const ctrl = require('../controllers/vip.controller');
const googlePlay = require('../controllers/google-play.controller');

r.get('/status', authRequired, ctrl.status);
r.post('/subscribe', authRequired, ctrl.subscribe);
r.post('/rewards/claim', authRequired, ctrl.claimReward);
r.post('/google-play/verify', authRequired, googlePlay.verifyVipSubscription);
// legacy admin aliases (v1.5 panel): same 'vip' permission as /api/admin/vip/*
r.get('/admin', authRequired, requireRole('ADMIN', 'SUPER_ADMIN', 'MODERATOR', 'FINANCE'), requireAdminPermission('vip'), ctrl.listAdmin);
r.post('/admin/:id/action', authRequired, requireRole('ADMIN', 'SUPER_ADMIN', 'MODERATOR', 'FINANCE'), requireAdminPermission('vip'), ctrl.actionAdmin);
module.exports = r;
