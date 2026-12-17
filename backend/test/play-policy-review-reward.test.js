// Google Play "Ratings, Reviews and Installs" policy: a store rating must never be rewarded.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildDailyTaskStatus } = require('../src/services/gamification.service');

test('a review_app task stored in the settings is never listed (so it cannot be claimed)', () => {
  const settings = {
    notifications: { reviewPromptEnabled: true },
    dailyTasks: { items: [
      { key: 'share_app', type: 'manual_share', target: 1, rewardPoints: 15 },
      { key: 'review_app', type: 'review_app', target: 1, rewardPoints: 250 },
    ] },
  };
  const state = { dailyTaskClaims: {}, manualTaskProgress: {}, chest: {}, dailyLogin: {} };
  const items = buildDailyTaskStatus(settings, { rewardedAdsClaimed: 0 }, state, {});
  assert.deepEqual(items.map((i) => i.key), ['share_app']);
});

test('the default settings have no rewarded review task', () => {
  const src = require('fs').readFileSync(require.resolve('../src/services/appSettings.service.js'), 'utf8');
  assert.doesNotMatch(src, /type: 'review_app'/);
});
