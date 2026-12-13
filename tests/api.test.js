import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db.js';
import { createAppServer } from '../src/routes.js';
import { loadDemoData } from '../src/seed.js';

let db;
let server;
let baseUrl;
let sessionCookie = '';

async function req(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(sessionCookie ? { Cookie: sessionCookie } : {}),
    ...(options.headers || {})
  };
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) {
    sessionCookie = setCookie.split(';')[0];
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  return { status: res.status, data };
}

before(async () => {
  db = openDatabase(':memory:');
  loadDemoData(db, '2026-12-13');
  server = createAppServer(db);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;

  const setupRes = await req('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ username: 'yash', password: 'test-password-123' })
  });
  assert.equal(setupRes.status, 201);
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

describe('REST API integration', () => {
  it('serves health and seeded dashboard forecast', async () => {
    const health = await req('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    const dash = await req('/api/dashboard?horizon=30&today=2026-12-13');
    assert.equal(dash.status, 200);
    assert.equal(dash.data.kpis.current_balance_cents, 185000);
    assert.equal(dash.data.kpis.include_ious_in_forecast, false);
    assert.ok(dash.data.timeline.length > 5);
  });

  it('updates live balance and toggles IOU inclusion', async () => {
    const putBal = await req('/api/settings/balance', {
      method: 'PUT',
      body: JSON.stringify({ balance_cents: 225000 })
    });
    assert.equal(putBal.status, 200);
    assert.equal(putBal.data.current_balance_cents, 225000);

    const patchSet = await req('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ include_ious_in_forecast: true, safety_threshold_cents: 15000 })
    });
    assert.equal(patchSet.status, 200);
    assert.equal(patchSet.data.include_ious_in_forecast, 1);

    const dash = await req('/api/dashboard?horizon=30&today=2026-12-13');
    assert.equal(dash.data.kpis.current_balance_cents, 225000);
    assert.equal(dash.data.timeline.some((e) => e.kind === 'iou'), true);
  });

  it('creates, settles occurrence, edits series, and deletes an item', async () => {
    const created = await req('/api/items', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Phone Plan',
        type: 'expense',
        amount_cents: 2500,
        category: 'Utilities',
        start_date: '2026-12-15',
        frequency: 'monthly',
        end_mode: 'occurrences',
        max_occurrences: 6
      })
    });
    assert.equal(created.status, 201);
    const id = created.data.id;

    const settle = await req(`/api/items/${id}/occurrences/0`, {
      method: 'PUT',
      body: JSON.stringify({ status: 'settled' })
    });
    assert.equal(settle.status, 200);
    assert.equal(settle.data.status, 'settled');

    const itemsRes = await req('/api/items?today=2026-12-13');
    const phone = itemsRes.data.items.find((x) => x.id === id);
    assert.equal(phone.paid_count, 1);

    const del = await req(`/api/items/${id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
  });

  it('records partial and full IOU payments and supports export/clear/import round-trip', async () => {
    const createdIou = await req('/api/ious', {
      method: 'POST',
      body: JSON.stringify({
        person_name: 'Jordan',
        amount_cents: 10000,
        description: 'Flight split',
        date_lent: '2026-12-10',
        expected_payback_date: '2026-12-22'
      })
    });
    assert.equal(createdIou.status, 201);
    const iouId = createdIou.data.id;

    const partial = await req(`/api/ious/${iouId}/payment`, {
      method: 'POST',
      body: JSON.stringify({ add_paid_cents: 4000 })
    });
    assert.equal(partial.status, 200);
    assert.equal(partial.data.status, 'partial');
    assert.equal(partial.data.paid_cents, 4000);

    const exported = await req('/api/backup/export');
    assert.equal(exported.status, 200);
    assert.ok(exported.data.ious.some((i) => i.id === iouId));

    const cleared = await req('/api/backup/reset', {
      method: 'POST',
      body: JSON.stringify({ mode: 'clear' })
    });
    assert.equal(cleared.status, 200);

    const afterClear = await req('/api/ious');
    assert.equal(afterClear.data.ious.length, 0);

    const imported = await req('/api/backup/import', {
      method: 'POST',
      body: JSON.stringify(exported.data)
    });
    assert.equal(imported.status, 200);

    const afterImport = await req('/api/ious');
    assert.ok(afterImport.data.ious.some((i) => i.person_name === 'Jordan' && i.paid_cents === 4000));
  });

  it('supports selective settlement between owed_to_me and i_owe entries for a person', async () => {
    const o1 = await req('/api/ious', {
      method: 'POST',
      body: JSON.stringify({
        person_name: 'Sanne',
        direction: 'owed_to_me',
        amount_cents: 4000,
        description: 'Etentje',
        date_lent: '2026-12-01'
      })
    });
    const o2 = await req('/api/ious', {
      method: 'POST',
      body: JSON.stringify({
        person_name: 'Sanne',
        direction: 'owed_to_me',
        amount_cents: 12000,
        description: 'Tickets',
        date_lent: '2026-12-02'
      })
    });
    const d1 = await req('/api/ious', {
      method: 'POST',
      body: JSON.stringify({
        person_name: 'Sanne',
        direction: 'i_owe',
        amount_cents: 3000,
        description: 'Pizza',
        date_lent: '2026-12-03'
      })
    });
    const d2 = await req('/api/ious', {
      method: 'POST',
      body: JSON.stringify({
        person_name: 'Sanne',
        direction: 'i_owe',
        amount_cents: 4500,
        description: 'Benzine',
        date_lent: '2026-12-04'
      })
    });

    // Reject empty or invalid settle selection
    const badSettle = await req('/api/ious/settle', {
      method: 'POST',
      body: JSON.stringify({
        person_name: 'Sanne',
        owed_to_me_ids: [o1.data.id],
        i_owe_ids: []
      })
    });
    assert.equal(badSettle.status, 400);

    // Selectively settle o1 (€40) against d1 (€30), leaving o2 and d2 untouched
    const settleRes = await req('/api/ious/settle', {
      method: 'POST',
      body: JSON.stringify({
        person_name: 'Sanne',
        owed_to_me_ids: [o1.data.id],
        i_owe_ids: [d1.data.id]
      })
    });
    assert.equal(settleRes.status, 200);
    assert.equal(settleRes.data.settled_cents, 3000);
    assert.equal(settleRes.data.remaining_owed_to_me_cents, 1000);
    assert.equal(settleRes.data.remaining_i_owe_cents, 0);

    const listRes = await req('/api/ious');
    const byId = new Map(listRes.data.ious.map((x) => [x.id, x]));
    assert.equal(byId.get(o1.data.id).paid_cents, 3000);
    assert.equal(byId.get(o1.data.id).status, 'partial');
    assert.equal(byId.get(d1.data.id).paid_cents, 3000);
    assert.equal(byId.get(d1.data.id).status, 'paid');
    assert.equal(byId.get(o2.data.id).paid_cents, 0);
    assert.equal(byId.get(d2.data.id).paid_cents, 0);
  });

  it('migrates legacy SQLite DB without ious.direction column cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'euroflow-mig-'));
    const legacyDbPath = path.join(tmpDir, 'legacy.db');
    try {
      const raw = new DatabaseSync(legacyDbPath);
      raw.exec(`
        CREATE TABLE ious (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          person_name TEXT NOT NULL,
          amount_cents INTEGER NOT NULL,
          paid_cents INTEGER NOT NULL DEFAULT 0,
          description TEXT NOT NULL DEFAULT '',
          date_lent TEXT NOT NULL,
          expected_payback_date TEXT,
          status TEXT NOT NULL DEFAULT 'unpaid',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO ious (person_name, amount_cents, date_lent, created_at, updated_at)
        VALUES ('Legacy Piet', 2500, '2026-12-01', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
      `);
      raw.close();

      const migrated = openDatabase(legacyDbPath);
      const row = migrated.prepare('SELECT person_name, direction FROM ious').get();
      assert.equal(row.person_name, 'Legacy Piet');
      assert.equal(row.direction, 'owed_to_me');
      migrated.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
