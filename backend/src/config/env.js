require('dotenv').config();

const NODE_ENV = process.env.NODE_ENV || 'development';
const APP_URL = process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:4000';

module.exports = {
  NODE_ENV,
  PORT: parseInt(process.env.PORT || '4000', 10),
  APP_NAME: process.env.APP_NAME || 'TIKBOZ',
  APP_URL,
  DATABASE_URL: process.env.DATABASE_URL,
  JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET || 'dev_access_secret',
  JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET || 'dev_refresh_secret',
  JWT_ACCESS_EXPIRES: process.env.JWT_ACCESS_EXPIRES || '15m',
  JWT_REFRESH_EXPIRES: process.env.JWT_REFRESH_EXPIRES || '30d',
  BCRYPT_ROUNDS: parseInt(process.env.BCRYPT_ROUNDS || '10', 10),
  SEED_ADMIN_EMAIL: process.env.SEED_ADMIN_EMAIL || '',
  SEED_ADMIN_PASSWORD: process.env.SEED_ADMIN_PASSWORD || '',
  SEED_ADMIN_NAME: process.env.SEED_ADMIN_NAME || 'Super Admin',
  // one-boot opt-in: reset the env admin's password to SEED_ADMIN_PASSWORD (otherwise existing accounts are never touched)
  SEED_ADMIN_RESET_PASSWORD: process.env.SEED_ADMIN_RESET_PASSWORD === 'true',
  TASK_COOLDOWN_SECONDS: parseInt(process.env.TASK_COOLDOWN_SECONDS || '8', 10),
  MAX_CAMPAIGNS_PER_USER: parseInt(process.env.MAX_CAMPAIGNS_PER_USER || '20', 10),
  FREEZE_DURATION_MIN: parseInt(process.env.FREEZE_DURATION_MIN || '60', 10),
  SOCKET_CORS_ORIGIN:
    process.env.SOCKET_CORS_ORIGIN || (NODE_ENV === 'production' ? APP_URL : '*'),
  ENABLE_GOOGLE_LOGIN: (process.env.ENABLE_GOOGLE_LOGIN || 'false') === 'true',
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || '',
  GOOGLE_PLAY_PACKAGE_NAME: process.env.GOOGLE_PLAY_PACKAGE_NAME || 'com.whsto.tikboz', // the Play Console app (Google Play build)
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || '',
  // v1.8 Google Play Real-time developer notifications (Pub/Sub push). Configure at least one:
  //  - GOOGLE_PLAY_RTDN_AUDIENCE: the "audience" set on the authenticated push subscription (OIDC token checked)
  //  - GOOGLE_PLAY_RTDN_TOKEN: a long random secret appended to the push endpoint as ?token=...
  GOOGLE_PLAY_RTDN_AUDIENCE: process.env.GOOGLE_PLAY_RTDN_AUDIENCE || '',
  GOOGLE_PLAY_RTDN_SERVICE_ACCOUNT: process.env.GOOGLE_PLAY_RTDN_SERVICE_ACCOUNT || '',
  GOOGLE_PLAY_RTDN_TOKEN: process.env.GOOGLE_PLAY_RTDN_TOKEN || '',
  // v1.9: key that encrypts stored subscription purchase tokens (defaults to a key derived from JWT_REFRESH_SECRET)
  PLAY_TOKEN_KEY: process.env.PLAY_TOKEN_KEY || '',
  ENABLE_LEGACY_PASSWORD_RESET:
    (process.env.ENABLE_LEGACY_PASSWORD_RESET || 'false') === 'true',
  EMAIL_OTP_TTL_MIN: parseInt(process.env.EMAIL_OTP_TTL_MIN || '10', 10),
  PASSWORD_RESET_TTL_MIN: parseInt(process.env.PASSWORD_RESET_TTL_MIN || '15', 10),
  RESET_OTP_ENCRYPTION_KEY: process.env.RESET_OTP_ENCRYPTION_KEY || '',

  // HTTPS email provider (preferred over SMTP on Render free tier)
  EMAIL_PROVIDER: (process.env.EMAIL_PROVIDER || 'brevo').toLowerCase(),
  EMAIL_API_KEY: process.env.EMAIL_API_KEY || '',
  MAILGUN_DOMAIN: process.env.MAILGUN_DOMAIN || '',
  MAIL_FROM: process.env.MAIL_FROM || 'TIKBOZ Security <security@whsto.com>',

  // Legacy SMTP kept only as manual fallback when EMAIL_PROVIDER=smtp
  SMTP_HOST: process.env.SMTP_HOST || '',
  SMTP_PORT: parseInt(process.env.SMTP_PORT || '465', 10),
  SMTP_USER: process.env.SMTP_USER || '',
  SMTP_PASSWORD: process.env.SMTP_PASSWORD || '',
  SMTP_SECURE: process.env.SMTP_SECURE || '',

  // Firebase Cloud Messaging (HTTP v1). Set the JSON for a Firebase service account
  // in Render/production; never commit the private key.
  FIREBASE_SERVICE_ACCOUNT_JSON: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
  FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID || 'tikboost-df79c',
};
