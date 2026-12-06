/* TIKBOZ Backend Entry */
require('dotenv').config();
const http = require('http');
const app = require('./app');
const { attachSockets } = require('./sockets/io');
const env = require('./config/env');
const { healSchema } = require('./scripts/self-heal-schema');
const { seedCoreData, isStrongSecret } = require('./scripts/seed');
const { initMailer, verifyEmailProvider } = require('./services/mailer.service');

function assertProductionConfig() {
  if (env.NODE_ENV !== 'production') return;

  const errors = [];
  if (!env.DATABASE_URL) errors.push('DATABASE_URL is required in production');
  if (!env.JWT_ACCESS_SECRET || env.JWT_ACCESS_SECRET === 'dev_access_secret') {
    errors.push('JWT_ACCESS_SECRET must be replaced in production');
  }
  if (!env.JWT_REFRESH_SECRET || env.JWT_REFRESH_SECRET === 'dev_refresh_secret') {
    errors.push('JWT_REFRESH_SECRET must be replaced in production');
  }
  // A weak / publicly known SEED_ADMIN_PASSWORD must not take the whole API down: the seed refuses to create or change
  // an admin with it and disables any admin still using a published default password (see scripts/seed.js).
  if (!isStrongSecret(env.SEED_ADMIN_PASSWORD)) {
    console.error('[security] SEED_ADMIN_PASSWORD is weak or a publicly known default: no admin is created/changed with it and admins still on a published default password are disabled at boot. Set a private SEED_ADMIN_PASSWORD (12+ characters) in the hosting dashboard.');
  }
  if (env.ENABLE_LEGACY_PASSWORD_RESET) {
    errors.push('ENABLE_LEGACY_PASSWORD_RESET must stay disabled in production');
  }

  if (errors.length) {
    throw new Error(`Unsafe production configuration:\n- ${errors.join('\n- ')}`);
  }
}

assertProductionConfig();

const server = http.createServer(app);
attachSockets(server);

initMailer()
  .then(() => verifyEmailProvider())
  .then((info) => console.log(`[boot] email provider verified: provider=${info.provider} status=${info.status}`))
  .catch((err) => console.error(`[boot] email provider verification failed: ${err.code || ''} ${err.message}`))
  .then(() => healSchema())
  .catch((err) => console.error('[boot] self-heal error (continuing):', err.message))
  .then(() => require('./scripts/brand-migrate').migrateBrandSettings())
  .catch((err) => console.error('[boot] brand migration error (continuing):', err.message))
  .then(() => seedCoreData())
  .catch((err) => console.error('[boot] seed error (continuing):', err.message))
  .finally(() => {
    require('./services/scheduler.service').start();
    server.listen(env.PORT, () => {
      console.log(`🚀 TIKBOZ API listening on :${env.PORT}  (${env.NODE_ENV})`);
    });
  });

process.on('unhandledRejection', (err) => {
  console.error('unhandledRejection:', err);
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
