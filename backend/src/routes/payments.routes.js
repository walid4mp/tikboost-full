const r = require('express').Router();
const paypal = require('../controllers/paypal.controller');

// Provider notifications (no user session: authenticity = the provider's signature, verified server-side).
r.post('/paypal/webhook', paypal.webhook);

module.exports = r;
