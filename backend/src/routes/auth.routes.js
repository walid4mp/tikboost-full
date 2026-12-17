const r = require('express').Router();
const validate = require('../middleware/validate');
const { authRequired } = require('../middleware/auth');
const ctrl = require('../controllers/auth.controller');
const { forgotPasswordLimiter, resetPasswordLimiter, loginLimiter } = require('../middleware/authRateLimit');

r.post('/signup', ctrl.requireEmailOtpClient, ctrl.validateSignup, validate, ctrl.signup);
r.post('/register', ctrl.requireEmailOtpClient, ctrl.validateSignup, validate, ctrl.signup);
r.post('/verify-email', resetPasswordLimiter, ctrl.validateVerifyEmail, validate, ctrl.verifyEmail);
r.post('/resend-verification', forgotPasswordLimiter, ctrl.validateResendVerification, validate, ctrl.resendVerification);
r.post('/login', loginLimiter, ctrl.validateLogin, validate, ctrl.login);
r.post('/google', ctrl.validateGoogleLogin, validate, ctrl.googleLogin);
r.post('/refresh', ctrl.validateRefresh, validate, ctrl.refresh);
r.post('/forgot', forgotPasswordLimiter, ctrl.validateForgotPassword, validate, ctrl.forgotPassword);
r.post('/reset', resetPasswordLimiter, ctrl.validateResetPassword, validate, ctrl.resetPassword);
r.post('/logout', ctrl.logout);
r.get('/me', authRequired, ctrl.me);

module.exports = r;
