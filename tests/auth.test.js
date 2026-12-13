import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { createAppServer } from '../src/routes.js';
import { loadDemoData } from '../src/seed.js';

let db;
let server;
let baseUrl;

async function callApi(path, { cookie = '', ...options } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(cookie ? { Cookie: cookie } : {}),
    ...(options.headers || {})
  };
  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const setCookie = res.headers.get('set-cookie');
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  return { status: res.status, data, setCookie };
}

before(async () => {
  db = openDatabase(':memory:');
  loadDemoData(db, '2026-12-13');
  server = createAppServer(db);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

describe('Authentication & Session Protection', () => {
  let activeCookie = '';

  it('blocks unauthenticated API calls with 401 and reports needs_setup=true', async () => {
    const statusRes = await callApi('/api/auth/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.authenticated, false);
    assert.equal(statusRes.data.needs_setup, true);

    for (const path of ['/api/dashboard', '/api/items', '/api/ious', '/api/backup/export']) {
      const res = await callApi(path);
      assert.equal(res.status, 401);
      assert.equal(res.data.needs_setup, true);
    }

    const health = await callApi('/api/health');
    assert.equal(health.status, 200);
  });

  it('creates owner account once via setup and rejects duplicate setup with 403', async () => {
    const setupRes = await callApi('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username: 'Yash', password: 'Password123!' })
    });
    assert.equal(setupRes.status, 201);
    assert.equal(setupRes.data.authenticated, true);
    assert.equal(setupRes.data.username, 'Yash');
    assert.ok(setupRes.setCookie && setupRes.setCookie.includes('HttpOnly'));
    activeCookie = setupRes.setCookie.split(';')[0];

    const secondSetup = await callApi('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username: 'other', password: 'Password123!' })
    });
    assert.equal(secondSetup.status, 403);
  });

  it('allows authenticated API requests with valid session cookie', async () => {
    const dash = await callApi('/api/dashboard?horizon=30&today=2026-12-13', { cookie: activeCookie });
    assert.equal(dash.status, 200);
    assert.equal(dash.data.kpis.current_balance_cents, 185000);
  });

  it('rejects wrong password and logs in with valid credentials', async () => {
    const bad = await callApi('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'yash', password: 'wrong-password' })
    });
    assert.equal(bad.status, 401);

    const good = await callApi('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'yash', password: 'Password123!' })
    });
    assert.equal(good.status, 200);
    assert.equal(good.data.authenticated, true);
    assert.ok(good.setCookie);
    activeCookie = good.setCookie.split(';')[0];
  });

  it('changes password, rejects old password, and keeps user across data reset', async () => {
    const cpRes = await callApi('/api/auth/change-password', {
      method: 'POST',
      cookie: activeCookie,
      body: JSON.stringify({
        current_password: 'Password123!',
        new_password: 'NewPassword456!'
      })
    });
    assert.equal(cpRes.status, 200);
    assert.ok(cpRes.setCookie);
    activeCookie = cpRes.setCookie.split(';')[0];

    const oldLogin = await callApi('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'yash', password: 'Password123!' })
    });
    assert.equal(oldLogin.status, 401);

    const clearRes = await callApi('/api/backup/reset', {
      method: 'POST',
      cookie: activeCookie,
      body: JSON.stringify({ mode: 'clear' })
    });
    assert.equal(clearRes.status, 200);

    const statusAfterClear = await callApi('/api/auth/status', { cookie: activeCookie });
    assert.equal(statusAfterClear.data.authenticated, true);
    assert.equal(statusAfterClear.data.needs_setup, false);
  });

  it('logs out and invalidates the session cookie', async () => {
    const logoutRes = await callApi('/api/auth/logout', {
      method: 'POST',
      cookie: activeCookie
    });
    assert.equal(logoutRes.status, 200);
    assert.equal(logoutRes.data.authenticated, false);

    const afterLogout = await callApi('/api/dashboard', { cookie: activeCookie });
    assert.equal(afterLogout.status, 401);
  });
});
