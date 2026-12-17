const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { loginLimiter } = require('../src/middleware/authRateLimit');

// The limiter counts only failed sign-ins (per email + IP): a correct password is never blocked by
// earlier typos of another account, and password guessing stops after LOGIN_FAILED_LIMIT (10) failures.
test('login limiter blocks the 11th failed attempt for the same e-mail, not other e-mails', async () => {
  const app = express();
  app.use(express.json());
  app.post('/login', loginLimiter, (req, res) => {
    if (req.body.password === 'right') return res.json({ ok: true });
    return res.status(401).json({ ok: false });
  });
  const server = app.listen(0);
  const url = `http://127.0.0.1:${server.address().port}/login`;
  const post = (email, password) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  try {
    for (let i = 0; i < 10; i += 1) assert.equal((await post('victim@example.com', 'wrong')).status, 401);
    const blocked = await post('victim@example.com', 'wrong');
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).code, 'RATE_LIMIT_LOGIN');
    assert.equal((await post('VICTIM@example.com ', 'right')).status, 429, 'same e-mail, normalised');
    assert.equal((await post('other@example.com', 'right')).status, 200, 'other e-mails are not affected');
  } finally {
    server.close();
  }
});
