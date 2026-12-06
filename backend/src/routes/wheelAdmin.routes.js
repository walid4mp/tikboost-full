const r = require('express').Router();
const c = require('../controllers/wheelAdmin.controller');

// Mounted at /api/admin/wheels  (auth + role + permission 'wheels' are enforced by admin.routes.js)
r.get('/overview', c.overview);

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
