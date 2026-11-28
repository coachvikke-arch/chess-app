/*
 * Concurrent-device sessions (no cap).
 *
 * Exercises the real controller + middleware + database:
 *   · sign-ins on many different devices all succeed and stay active
 *   · re-login on the SAME device reuses its session (no extra row)
 *   · revoking a session makes its token 401 SESSION_REVOKED
 *   · logout / logout-all / password change revoke deliberately
 *
 * Run: node --test scripts/test-user-sessions.js   (npm run test:user-sessions)
 */
require('dotenv').config();
const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const db = require('../src/config/database');
const authController = require('../src/controllers/authController');
const authMiddleware = require('../src/middleware/authMiddleware');
const sessionService = require('../src/services/sessionService');

const USERNAME = `sess_test_${Date.now()}`;
const EMAIL = `${USERNAME}@example.invalid`;
const PASSWORD = 'Passw0rd!123';

let userId = null;
const state = {}; // tokens/refresh tokens shared across subtests

function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    setHeader(k, v) { this.headers[k] = v; },
  };
}

function fakeReq({ body = {}, token = null } = {}) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  return { body, headers, app: { get: () => null } };
}

async function login(deviceId, deviceName = 'Test device', platform = 'web') {
  const res = mockRes();
  await authController.login(
    fakeReq({ body: { username: USERNAME, password: PASSWORD, device_id: deviceId, device_name: deviceName, platform } }),
    res
  );
  return res;
}

async function callProtected(token) {
  const res = mockRes();
  let nextCalled = false;
  const req = fakeReq({ token });
  await authMiddleware(req, res, () => { nextCalled = true; });
  return { res, nextCalled };
}

async function activeSessions() {
  const { rows } = await db.query(
    `SELECT id, device_id, revoked_at FROM user_sessions
      WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at ASC`,
    [userId]
  );
  return rows;
}

async function allSessions() {
  const { rows } = await db.query(
    `SELECT id, device_id, revoked_at FROM user_sessions
      WHERE user_id = $1 ORDER BY created_at ASC`,
    [userId]
  );
  return rows;
}

test('unlimited concurrent-device sessions', async (t) => {
  const hashed = await bcrypt.hash(PASSWORD, 10);
  const ins = await db.query(
    `INSERT INTO users (name, email, password, username, role)
     VALUES ($1, $2, $3, $4, 'student') RETURNING id`,
    ['Session Tester', EMAIL, hashed, USERNAME]
  );
  userId = ins.rows[0].id;

  try {
    await t.test('several logins create one active session each', async () => {
      for (const [device, name] of [['device-A', 'Laptop'], ['device-B', 'Phone'], ['device-C', 'Tablet']]) {
        const r = await login(device, name);
        assert.equal(r.statusCode, 200, `login ${device} failed: ${r.body && r.body.message}`);
        assert.ok(r.body.token, `${device} got a token`);
        const key = device.replace(/-/g, '_');
        state[`token_${key}`] = r.body.token;
        state[`refresh_${key}`] = r.body.refresh_token;
      }

      const active = await activeSessions();
      assert.equal(active.length, 3, 'three devices are all signed in');
      assert.deepEqual(active.map((s) => s.device_id), ['device-A', 'device-B', 'device-C']);

      // The JWT is bound to the session row.
      const claims = jwt.verify(state.token_device_A, process.env.JWT_SECRET);
      assert.ok(claims.session_id, 'token carries session_id');
    });

    await t.test('a fourth and fifth device are also allowed', async () => {
      for (const [device, name] of [['device-D', 'Desktop'], ['device-E', 'Phone 2']]) {
        const r = await login(device, name);
        assert.equal(r.statusCode, 200, `login ${device} failed: ${r.body && r.body.message}`);
        assert.ok(r.body.token, `${device} got a token`);
        const key = device.replace(/-/g, '_');
        state[`token_${key}`] = r.body.token;
        state[`refresh_${key}`] = r.body.refresh_token;
      }

      const active = await activeSessions();
      assert.equal(active.length, 5, 'five devices are all signed in');
      assert.deepEqual(active.map((s) => s.device_id), [
        'device-A', 'device-B', 'device-C', 'device-D', 'device-E',
      ]);

      const all = await allSessions();
      assert.equal(all.length, 5, 'one row per device');
      assert.ok(all.every((s) => !s.revoked_at), 'no device was signed out');
    });

    await t.test('same-device re-login does NOT add a session', async () => {
      const before = await allSessions();
      const again = await login('device-B', 'Phone');
      assert.equal(again.statusCode, 200);
      const after = await allSessions();

      assert.equal(after.length, before.length, 'no new session row');
      assert.equal((await activeSessions()).length, 5, 'still five active');
      assert.equal(again.body.session.reused, true, 'session was reused');
      state.token_device_B = again.body.token;
      state.refresh_device_B = again.body.refresh_token;
    });

    await t.test('active token passes the middleware', async () => {
      const { res, nextCalled } = await callProtected(state.token_device_B);
      assert.equal(nextCalled, true, 'active session must pass');
      assert.equal(res.statusCode, 200);
    });

    await t.test('refresh token issues a new access token for the same session', async () => {
      const res = mockRes();
      await authController.refresh(fakeReq({ body: { refresh_token: state.refresh_device_B } }), res);
      assert.equal(res.statusCode, 200);
      const claims = jwt.verify(res.body.token, process.env.JWT_SECRET);
      assert.ok(claims.session_id, 'refreshed token still session-bound');
      state.token_device_B = res.body.token;
    });

    await t.test('revoking one session does not affect the others', async () => {
      const active = await activeSessions();
      const a = active.find((s) => s.device_id === 'device-A');
      assert.ok(a, 'device-A session exists');
      assert.equal(await sessionService.revokeSession(a.id), 1);

      const { res, nextCalled } = await callProtected(state.token_device_A);
      assert.equal(nextCalled, false, 'middleware must not continue');
      assert.equal(res.statusCode, 401);
      assert.equal(res.body.code, 'SESSION_REVOKED');
      assert.match(res.body.message, /used on another device/i);

      const remaining = await activeSessions();
      assert.equal(remaining.length, 4, 'four other devices stay signed in');
      assert.deepEqual(remaining.map((s) => s.device_id), ['device-B', 'device-C', 'device-D', 'device-E']);
      const b = await callProtected(state.token_device_B);
      assert.equal(b.nextCalled, true, 'device-B still works');
    });

    await t.test('logout revokes only the current session', async () => {
      const req = fakeReq({ token: state.token_device_B });
      const res = mockRes();
      await authMiddleware(req, res, () => {});
      await authController.logout(req, res);
      assert.equal(res.statusCode, 200);

      const active = await activeSessions();
      assert.equal(active.length, 3, 'three devices remain');
      assert.deepEqual(active.map((s) => s.device_id), ['device-C', 'device-D', 'device-E']);

      const after = await callProtected(state.token_device_B);
      assert.equal(after.res.statusCode, 401);
      assert.equal(after.res.body.code, 'SESSION_REVOKED');
    });

    await t.test('logout-all revokes every remaining session', async () => {
      const req = fakeReq({ token: state.token_device_C });
      const res = mockRes();
      await authMiddleware(req, res, () => {});
      await authController.logoutAll(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal((await activeSessions()).length, 0, 'no active sessions left');
      const after = await callProtected(state.token_device_C);
      assert.equal(after.res.statusCode, 401);
    });

    await t.test('password change revokes all sessions', async () => {
      await login('device-F', 'Laptop 2');
      await login('device-G', 'Phone 3');
      assert.equal((await activeSessions()).length, 2);

      const revoked = await sessionService.revokeAllSessions(userId);
      assert.equal(revoked.length, 2);
      assert.equal((await activeSessions()).length, 0);
    });
  } finally {
    await db.query('DELETE FROM notifications WHERE user_id = $1', [userId]).catch(() => {});
    await db.query('DELETE FROM user_sessions WHERE user_id = $1', [userId]).catch(() => {});
    await db.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    await db.pool.end();
  }
});
