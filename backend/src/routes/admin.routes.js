const r = require('express').Router();
const { authRequired, requireRole } = require('../middleware/auth');
const { requireAdminPermission: P, requireSuperAdmin } = require('../middleware/adminPermissions');
const ctrl = require('../controllers/admin.controller');
const v16 = require('../controllers/adminV16.controller');
const packageCtrl = require('../controllers/package.controller');
const offerCtrl = require('../controllers/offer.controller');
const purchaseCtrl = require('../controllers/purchase.controller');
const vipCtrl = require('../controllers/vip.controller');
const tools = require('../controllers/adminTools.controller');

// Every route below needs a staff role AND one explicit permission (v1.6: no more "prefix guessing").
r.use(authRequired, requireRole('MODERATOR', 'FINANCE', 'ADMIN', 'SUPER_ADMIN'));

r.get('/me', v16.me);

// users
r.get('/users', P('users'), ctrl.listUsers);
r.get('/users/:id', P('users'), ctrl.userDetail);
r.put('/users/:id', P('users'), ctrl.updateUser);
r.delete('/users/:id', requireSuperAdmin, ctrl.deleteUser);
r.post('/users/:id/freeze', P('users'), ctrl.freezeUser);
r.post('/users/:id/unfreeze', P('users'), ctrl.unfreezeUser);
r.post('/users/:id/ban', P('users'), ctrl.banUser);
r.post('/users/:id/grant-points', P('points'), ctrl.grantPoints);
r.put('/users/:id/role', requireSuperAdmin, ctrl.updateRole);

r.get('/campaigns', P('campaigns'), ctrl.listCampaigns);
r.post('/campaigns/:id/action', P('campaigns'), ctrl.campaignAction);

r.get('/purchases', P(['purchases', 'payments']), ctrl.listPurchases);
r.get('/purchases/:id/receipt', P(['purchases', 'payments']), purchaseCtrl.purchaseReceipt);
r.post('/purchases/:id/approve', P(['purchases', 'payments']), ctrl.approvePurchase);
r.post('/purchases/:id/reject', P(['purchases', 'payments']), ctrl.rejectPurchase);

r.get('/reports', P('reports'), ctrl.listReports);
r.post('/reports/:id/resolve', P('reports'), ctrl.resolveReport);

r.post('/notifications/send', P('notifications'), tools.sendNotification);
r.get('/notifications/history', P('notifications'), tools.notificationHistory);
r.get('/push/status', P('notifications'), tools.pushStatus);
r.post('/push/test', P('notifications'), tools.pushTest);
r.get('/system/health', P('dashboard'), tools.systemHealth);
r.get('/commands', P('settings'), tools.listCommands);
r.post('/commands/run', P('settings'), tools.runCommand);

// password reset requests: the backup code itself needs its own permission (every reveal is audited)
r.get('/password-reset-requests', P('users'), ctrl.listPasswordResetRequests);
r.post('/password-reset-requests/:id/reveal', P('password_reset_reveal'), ctrl.revealPasswordResetCode);
r.post('/password-reset-requests/:id/regenerate', P('users'), ctrl.regeneratePasswordResetCode);
r.post('/password-reset-requests/:id/cancel', P('users'), ctrl.cancelPasswordResetRequest);

// settings
r.get('/settings/app', P('settings'), ctrl.getAppSettings);
r.put('/settings/app', P('settings'), ctrl.updateAppSettings);
r.get('/settings/pricing', P('settings'), ctrl.getPricingSettings);
r.put('/settings/pricing', P('settings'), ctrl.updatePricingSettings);
r.get('/settings/payments', P(['payments', 'purchases']), ctrl.getPaymentSettings);
r.put('/settings/payments', P('payments'), ctrl.updatePaymentSettings);
r.get('/settings/rewards', P('rewards'), ctrl.getRewardSettings);
r.put('/settings/rewards', P('rewards'), ctrl.updateRewardSettings);
r.get('/settings/ads', P('ads'), ctrl.getAdSettings);
r.put('/settings/ads', P('ads'), ctrl.updateAdSettings);
r.get('/settings/links', P('settings'), v16.getLinks);
r.put('/settings/links', P('settings'), v16.putLinks);
r.post('/links/check', P(['settings', 'maintenance']), v16.checkLinkHandler);

// maintenance + updates
r.get('/maintenance', P('maintenance'), v16.getMaintenance);
r.put('/maintenance', P('maintenance'), v16.putMaintenance);
r.get('/maintenance/history', P('maintenance'), v16.maintenanceHistory);
r.get('/updates', P('maintenance'), v16.getUpdates);
r.put('/updates', P('maintenance'), v16.putUpdates);
r.post('/updates/releases', P('maintenance'), v16.createRelease);

// e-mail
r.get('/email/status', P('email'), v16.emailStatus);
r.post('/email/test', P('email'), v16.emailTest);
r.get('/email/logs', P('email'), v16.emailLogs);

// points
r.get('/points/users', P('points'), v16.pointsSearch);
r.get('/points/users/:id', P('points'), v16.pointsProfile);
r.post('/points/users/:id/adjust', P('points'), v16.pointsAdjust);
r.post('/points/bulk/preview', P('points_bulk'), v16.pointsBulkPreview);
r.post('/points/bulk', P('points_bulk'), v16.pointsBulkCreate);
r.get('/points/batches', P('points_bulk'), v16.pointsBatches);
r.get('/points/batches/:id', P('points_bulk'), v16.pointsBatch);
r.post('/points/batches/:id/resume', P('points_bulk'), v16.pointsBatchResume);
r.get('/points/ledger', P(['points', 'audit']), v16.pointsLedger);
r.get('/points/ledger/export', P(['points', 'audit']), v16.pointsLedgerExport);
r.get('/points/settings', P(['points', 'rewards']), v16.getPointsSettings);
r.put('/points/settings', P('rewards'), v16.putPointsSettings);
r.get('/points/task-bonus', P('rewards'), v16.getTaskBonus);
r.put('/points/task-bonus', P('rewards'), v16.putTaskBonus);

// referrals (RESET additionally needs 'referrals_reset', checked in the controller)
r.get('/referrals/users/:id', P('referrals'), v16.referralView);
r.post('/referrals/users/:id/adjust', P('referrals'), v16.referralAdjust);
r.get('/referrals/adjustments', P('referrals'), v16.referralAdjustments);
r.get('/referrals/program', P('referrals'), v16.getReferralProgram);
r.put('/referrals/program', P('referrals'), v16.putReferralProgram);

// packages / wheel prizes / wheels
r.get('/packages', P('packages'), packageCtrl.listAdmin);
r.post('/packages', P('packages'), packageCtrl.createAdmin);
r.put('/packages/:id', P('packages'), packageCtrl.updateAdmin);
r.delete('/packages/:id', P('packages'), packageCtrl.deleteAdmin);
r.get('/wheel/prizes', P('rewards'), ctrl.listWheelPrizes);
r.post('/wheel/prizes', P('rewards'), ctrl.createWheelPrize);
r.put('/wheel/prizes/:id', P('rewards'), ctrl.updateWheelPrize);
r.delete('/wheel/prizes/:id', P('rewards'), ctrl.deleteWheelPrize);
r.use('/wheels', P('wheels'), require('./wheelAdmin.routes'));

// VIP
r.get('/vip/subscriptions', P('vip'), vipCtrl.listAdmin);
r.get('/vip/subscriptions/:id/receipt', P('vip'), vipCtrl.receiptAdmin);
r.post('/vip/subscriptions/:id/action', P('vip'), vipCtrl.actionAdmin);
r.post('/vip/grant', P('vip'), vipCtrl.grantAdmin);
r.put('/vip/plans', P('vip'), vipCtrl.savePlans);
r.get('/vip/settings', P('vip'), v16.getVipSettings);
r.put('/vip/settings', P('vip'), v16.putVipSettings);
r.get('/vip/subscribers', P('vip'), v16.vipSubscribers);
r.get('/vip/users/:id', P('vip'), v16.vipUser);
r.post('/vip/users/:id/action', P('vip'), v16.vipAction);

// payments
r.get('/payments/methods', P(['payments', 'purchases']), v16.getPaymentMethods);
r.put('/payments/methods', P('payments'), v16.putPaymentMethods);
r.get('/payments/transactions', P(['payments', 'purchases']), v16.paymentTransactions);
r.post('/payments/transactions/:id/action', P('payments'), v16.paymentAction);
r.get('/payments/events', P('payments'), v16.paymentEvents);
// v1.9: Google Play catalog state, re-read of a subscription, sweep (subscriptions due + refunds)
r.get('/payments/play-catalog', P(['payments', 'purchases']), v16.playCatalogStatus);
r.post('/payments/play-catalog/refresh', P('payments'), v16.playCatalogStatus);
r.post('/payments/play-subscriptions/:id/sync', P(['payments', 'vip']), v16.playSubscriptionSync);
r.get('/payments/play-permissions', P('payments'), v16.playPermissions);
r.post('/payments/play-sweep', P('payments'), v16.playSweep);

r.get('/offers', P('offers'), offerCtrl.listAdmin);
r.post('/offers', P('offers'), offerCtrl.createAdmin);
r.put('/offers/:id', P('offers'), offerCtrl.updateAdmin);
r.delete('/offers/:id', P('offers'), offerCtrl.deleteAdmin);

r.get('/stats', P('dashboard'), ctrl.stats);
r.post('/stats/recalculate-revenue', P('dashboard'), ctrl.recalculateRevenue);
r.get('/stats/top-users', P('dashboard'), ctrl.topUsers);
r.get('/stats/chart', P('dashboard'), ctrl.chart);

r.get('/logs', P(['logs', 'audit']), ctrl.adminLogs);
r.get('/audit', P(['audit', 'logs']), v16.auditLog);
r.get('/analytics/ads', P('analytics'), ctrl.listAdAnalytics);

// admins & permissions: Super Admin only
r.get('/admins', requireSuperAdmin, ctrl.listAdmins);
r.post('/admins', requireSuperAdmin, ctrl.createAdmin);
r.put('/admins/:id', requireSuperAdmin, ctrl.updateAdmin);
r.delete('/admins/:id', requireSuperAdmin, ctrl.deleteAdmin);

module.exports = r;
