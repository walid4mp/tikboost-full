const r = require('express').Router();
const c = require('../controllers/wheelAdmin.controller');
const v17 = require('../controllers/wheelAdminV17.controller');

// Mounted at /api/admin/wheels  (auth + role + permission 'wheels' are enforced by admin.routes.js)
r.get('/overview', c.overview);

// ---- v1.7 Wheel Management (both wheels: :wheel = main | lucky | referral). Registered first, so these handle
// /referral/prizes too (the v1.5 referral prize handlers below stay for reference only).
r.get('/plans', v17.plans);
r.get('/participants', v17.participants);
r.get('/winners', v17.winners);
r.get('/winners/export.csv', v17.winnersExport);
r.get('/users/:id/summary', v17.userSummary);
r.post('/users/:id/grant', v17.userGrant);
r.post('/rewards/:id/action', v17.rewardAction);
r.get('/:wheel(main|lucky|referral)/prizes', v17.prizesList);
r.post('/:wheel(main|lucky|referral)/prizes', v17.prizeCreate);
r.put('/:wheel(main|lucky|referral)/prizes/:id', v17.prizeUpdate);
r.post('/:wheel(main|lucky|referral)/prizes/:id/toggle', v17.prizeToggle);
r.delete('/:wheel(main|lucky|referral)/prizes/:id', v17.prizeDelete);
r.put('/:wheel(main|lucky|referral)/odds', v17.oddsSave);
r.get('/:wheel(main|lucky|referral)/spins/:id/audit', v17.spinAudit); // v1.8 draw verification

r.get('/main/config', c.mainGetConfig);
r.put('/main/config', c.mainPutConfig);
r.get('/main/spins', c.mainSpins);
r.get('/main/stats', c.mainStats);
r.get('/main/export.csv', c.mainExport);

r.get('/referral/config', c.refGetConfig);
r.put('/referral/config', c.refPutConfig);
r.get('/referral/prizes', c.refPrizesList);
r.post('/referral/prizes', c.refPrizeCreate);
r.put('/referral/prizes/:id', c.refPrizeUpdate);
r.delete('/referral/prizes/:id', c.refPrizeDelete);
r.get('/referral/spins', c.refSpins);
r.get('/referral/stats', c.refStats);
r.get('/referral/leaderboard', c.refLeaderboard);
r.get('/referral/invites', c.refInvites);
r.post('/referral/invites/:id/reject', c.refInviteReject);
r.get('/referral/awards', c.refAwards);
r.get('/referral/export.csv', c.refExport);

module.exports = r;
