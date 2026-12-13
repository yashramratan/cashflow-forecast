import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_DB_PATH = './data/cashflow.db';

/**
 * Opens the SQLite database, ensures schema exists, and returns repository helpers.
 */
export function openDatabase(dbPath = process.env.DB_PATH || DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      current_balance_cents INTEGER NOT NULL DEFAULT 0,
      balance_updated_at TEXT NOT NULL,
      safety_threshold_cents INTEGER NOT NULL DEFAULT 0,
      include_ious_in_forecast INTEGER NOT NULL DEFAULT 0,
      default_horizon_days INTEGER NOT NULL DEFAULT 30,
      seeded INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('expense', 'income')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      category TEXT NOT NULL DEFAULT 'General',
      start_date TEXT NOT NULL,
      frequency TEXT NOT NULL CHECK (frequency IN ('once', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly')),
      end_mode TEXT NOT NULL DEFAULT 'indefinite' CHECK (end_mode IN ('indefinite', 'until_date', 'occurrences')),
      end_date TEXT,
      max_occurrences INTEGER,
      is_paused INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS item_occurrences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      occurrence_index INTEGER NOT NULL,
      scheduled_date TEXT NOT NULL,
      override_date TEXT,
      override_amount_cents INTEGER,
      override_name TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'settled', 'paused', 'deleted')),
      settled_at TEXT,
      UNIQUE(item_id, occurrence_index)
    );

    CREATE TABLE IF NOT EXISTS ious (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      person_name TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT 'owed_to_me' CHECK (direction IN ('owed_to_me', 'i_owe')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
      description TEXT NOT NULL DEFAULT '',
      date_lent TEXT NOT NULL,
      expected_payback_date TEXT,
      status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'partial', 'paid')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
  `);

  const iouColumns = db.prepare('PRAGMA table_info(ious)').all();
  if (!iouColumns.some((col) => col.name === 'direction')) {
    db.exec(`
      ALTER TABLE ious
      ADD COLUMN direction TEXT NOT NULL DEFAULT 'owed_to_me' CHECK (direction IN ('owed_to_me', 'i_owe'));
    `);
  }

  const nowIso = new Date().toISOString();
  db.prepare(`
    INSERT OR IGNORE INTO settings (
      id, current_balance_cents, balance_updated_at,
      safety_threshold_cents, include_ious_in_forecast, default_horizon_days, seeded
    ) VALUES (1, 0, ?, 0, 0, 30, 0)
  `).run(nowIso);

  return db;
}

export function getSettings(db) {
  return db.prepare('SELECT * FROM settings WHERE id = 1').get();
}

export function updateBalance(db, balanceCents) {
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE settings
    SET current_balance_cents = ?, balance_updated_at = ?
    WHERE id = 1
  `).run(balanceCents, now);
  return getSettings(db);
}

export function updateSettings(db, patch) {
  const current = getSettings(db);
  const safetyThreshold = patch.safety_threshold_cents !== undefined
    ? patch.safety_threshold_cents
    : current.safety_threshold_cents;
  const includeIous = patch.include_ious_in_forecast !== undefined
    ? (patch.include_ious_in_forecast ? 1 : 0)
    : current.include_ious_in_forecast;
  const defaultHorizon = patch.default_horizon_days !== undefined
    ? patch.default_horizon_days
    : current.default_horizon_days;

  db.prepare(`
    UPDATE settings
    SET safety_threshold_cents = ?,
        include_ious_in_forecast = ?,
        default_horizon_days = ?
    WHERE id = 1
  `).run(safetyThreshold, includeIous, defaultHorizon);

  return getSettings(db);
}

export function listItems(db) {
  return db.prepare('SELECT * FROM items ORDER BY start_date ASC, id ASC').all();
}

export function getItemById(db, id) {
  return db.prepare('SELECT * FROM items WHERE id = ?').get(id);
}

export function createItem(db, data) {
  const now = new Date().toISOString();
  const result = db.prepare(`
    INSERT INTO items (
      name, type, amount_cents, category, start_date, frequency,
      end_mode, end_date, max_occurrences, is_paused, notes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    data.name,
    data.type,
    data.amount_cents,
    data.category || 'General',
    data.start_date,
    data.frequency,
    data.end_mode || 'indefinite',
    data.end_date ?? null,
    data.max_occurrences ?? null,
    data.is_paused ? 1 : 0,
    data.notes || '',
    now,
    now
  );
  return getItemById(db, Number(result.lastInsertRowid));
}

export function updateItem(db, id, data) {
  const existing = getItemById(db, id);
  if (!existing) return null;

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE items
    SET name = ?,
        type = ?,
        amount_cents = ?,
        category = ?,
        start_date = ?,
        frequency = ?,
        end_mode = ?,
        end_date = ?,
        max_occurrences = ?,
        is_paused = ?,
        notes = ?,
        updated_at = ?
    WHERE id = ?
  `).run(
    data.name ?? existing.name,
    data.type ?? existing.type,
    data.amount_cents ?? existing.amount_cents,
    data.category ?? existing.category,
    data.start_date ?? existing.start_date,
    data.frequency ?? existing.frequency,
    data.end_mode ?? existing.end_mode,
    data.end_date !== undefined ? data.end_date : existing.end_date,
    data.max_occurrences !== undefined ? data.max_occurrences : existing.max_occurrences,
    data.is_paused !== undefined ? (data.is_paused ? 1 : 0) : existing.is_paused,
    data.notes !== undefined ? data.notes : existing.notes,
    now,
    id
  );
  return getItemById(db, id);
}

export function setItemPaused(db, id, isPaused) {
  const existing = getItemById(db, id);
  if (!existing) return null;
  const now = new Date().toISOString();
  db.prepare('UPDATE items SET is_paused = ?, updated_at = ? WHERE id = ?')
    .run(isPaused ? 1 : 0, now, id);
  return getItemById(db, id);
}

export function deleteItem(db, id) {
  const res = db.prepare('DELETE FROM items WHERE id = ?').run(id);
  return res.changes > 0;
}

export function listOccurrences(db) {
  return db.prepare('SELECT * FROM item_occurrences ORDER BY item_id ASC, occurrence_index ASC').all();
}

export function getOccurrence(db, itemId, occurrenceIndex) {
  return db.prepare(`
    SELECT * FROM item_occurrences
    WHERE item_id = ? AND occurrence_index = ?
  `).get(itemId, occurrenceIndex);
}

export function upsertOccurrence(db, itemId, occurrenceIndex, patch) {
  const existing = getOccurrence(db, itemId, occurrenceIndex);
  const scheduledDate = patch.scheduled_date ?? existing?.scheduled_date;
  if (!scheduledDate) {
    throw new Error('scheduled_date is required when creating an occurrence override');
  }

  const overrideDate = patch.override_date !== undefined
    ? patch.override_date
    : (existing?.override_date ?? null);
  const overrideAmount = patch.override_amount_cents !== undefined
    ? patch.override_amount_cents
    : (existing?.override_amount_cents ?? null);
  const overrideName = patch.override_name !== undefined
    ? patch.override_name
    : (existing?.override_name ?? null);
  const status = patch.status ?? existing?.status ?? 'pending';
  const settledAt = status === 'settled'
    ? (existing?.settled_at || new Date().toISOString())
    : null;

  db.prepare(`
    INSERT INTO item_occurrences (
      item_id, occurrence_index, scheduled_date, override_date,
      override_amount_cents, override_name, status, settled_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(item_id, occurrence_index) DO UPDATE SET
      scheduled_date = excluded.scheduled_date,
      override_date = excluded.override_date,
      override_amount_cents = excluded.override_amount_cents,
      override_name = excluded.override_name,
      status = excluded.status,
      settled_at = excluded.settled_at
  `).run(
    itemId,
    occurrenceIndex,
    scheduledDate,
    overrideDate,
    overrideAmount,
    overrideName,
    status,
    settledAt
  );

  return getOccurrence(db, itemId, occurrenceIndex);
}

export function listIous(db) {
  return db.prepare('SELECT * FROM ious ORDER BY date_lent DESC, id DESC').all();
}

export function getIouById(db, id) {
  return db.prepare('SELECT * FROM ious WHERE id = ?').get(id);
}

export function computeIouStatus(amountCents, paidCents) {
  if (paidCents >= amountCents) return 'paid';
  if (paidCents > 0) return 'partial';
  return 'unpaid';
}

export function createIou(db, data) {
  const now = new Date().toISOString();
  const direction = data.direction === 'i_owe' ? 'i_owe' : 'owed_to_me';
  const paidCents = Math.min(data.amount_cents, Math.max(0, data.paid_cents ?? 0));
  const status = computeIouStatus(data.amount_cents, paidCents);
  const result = db.prepare(`
    INSERT INTO ious (
      person_name, direction, amount_cents, paid_cents, description,
      date_lent, expected_payback_date, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    data.person_name.trim(),
    direction,
    data.amount_cents,
    paidCents,
    data.description || '',
    data.date_lent,
    data.expected_payback_date ?? null,
    status,
    now,
    now
  );
  return getIouById(db, Number(result.lastInsertRowid));
}

export function updateIou(db, id, data) {
  const existing = getIouById(db, id);
  if (!existing) return null;

  const direction = data.direction !== undefined
    ? (data.direction === 'i_owe' ? 'i_owe' : 'owed_to_me')
    : (existing.direction || 'owed_to_me');
  const amountCents = data.amount_cents ?? existing.amount_cents;
  let paidCents = data.paid_cents !== undefined ? data.paid_cents : existing.paid_cents;
  paidCents = Math.min(amountCents, Math.max(0, paidCents));
  const status = computeIouStatus(amountCents, paidCents);
  const now = new Date().toISOString();

  db.prepare(`
    UPDATE ious
    SET person_name = ?,
        direction = ?,
        amount_cents = ?,
        paid_cents = ?,
        description = ?,
        date_lent = ?,
        expected_payback_date = ?,
        status = ?,
        updated_at = ?
    WHERE id = ?
  `).run(
    (data.person_name ?? existing.person_name).trim(),
    direction,
    amountCents,
    paidCents,
    data.description !== undefined ? data.description : existing.description,
    data.date_lent ?? existing.date_lent,
    data.expected_payback_date !== undefined ? data.expected_payback_date : existing.expected_payback_date,
    status,
    now,
    id
  );
  return getIouById(db, id);
}

export function settlePersonIous(db, { personName, owedToMeIds, iOweIds }) {
  const targetKey = String(personName || '').trim().toLowerCase();
  const uniqueOwedIds = Array.from(new Set(owedToMeIds));
  const uniqueIOweIds = Array.from(new Set(iOweIds));

  if (!targetKey || uniqueOwedIds.length === 0 || uniqueIOweIds.length === 0) {
    throw new Error('Selecteer minimaal één post aan beide kanten om te verrekenen');
  }

  const loadSide = (ids, expectedDirection) => {
    const rows = [];
    for (const id of ids) {
      const row = getIouById(db, id);
      if (!row) {
        throw new Error(`Tegoed #${id} niet gevonden`);
      }
      const rowKey = String(row.person_name || '').trim().toLowerCase();
      if (rowKey !== targetKey) {
        throw new Error(`Post #${id} hoort niet bij ${personName}`);
      }
      const dir = row.direction || 'owed_to_me';
      if (dir !== expectedDirection) {
        throw new Error(`Post #${id} heeft een ongeldige richting voor verrekening`);
      }
      const remaining = Math.max(0, row.amount_cents - row.paid_cents);
      if (remaining <= 0 || row.status === 'paid') {
        throw new Error(`Post #${id} is al volledig betaald`);
      }
      rows.push({ ...row, remaining_cents: remaining });
    }
    rows.sort((a, b) => a.date_lent.localeCompare(b.date_lent) || a.id - b.id);
    return rows;
  };

  const owedRows = loadSide(uniqueOwedIds, 'owed_to_me');
  const iOweRows = loadSide(uniqueIOweIds, 'i_owe');

  const sumOwed = owedRows.reduce((acc, r) => acc + r.remaining_cents, 0);
  const sumIOwe = iOweRows.reduce((acc, r) => acc + r.remaining_cents, 0);
  const settleCents = Math.min(sumOwed, sumIOwe);

  if (settleCents <= 0) {
    throw new Error('Er valt geen bedrag te verrekenen tussen de geselecteerde posten');
  }

  const now = new Date().toISOString();
  const updatedIds = [];

  db.exec('BEGIN');
  try {
    const applySettlement = (rows) => {
      let leftToApply = settleCents;
      const stmt = db.prepare(`
        UPDATE ious SET paid_cents = ?, status = ?, updated_at = ? WHERE id = ?
      `);
      for (const row of rows) {
        if (leftToApply <= 0) break;
        const delta = Math.min(row.remaining_cents, leftToApply);
        const nextPaid = row.paid_cents + delta;
        const nextStatus = computeIouStatus(row.amount_cents, nextPaid);
        stmt.run(nextPaid, nextStatus, now, row.id);
        updatedIds.push(row.id);
        leftToApply -= delta;
      }
    };

    applySettlement(owedRows);
    applySettlement(iOweRows);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    settled_cents: settleCents,
    remaining_owed_to_me_cents: sumOwed - settleCents,
    remaining_i_owe_cents: sumIOwe - settleCents,
    updated_ids: updatedIds
  };
}

export function recordIouPayment(db, id, { addPaidCents, markPaid }) {
  const existing = getIouById(db, id);
  if (!existing) return null;
  const nextPaid = markPaid
    ? existing.amount_cents
    : Math.min(existing.amount_cents, existing.paid_cents + Math.max(0, addPaidCents || 0));
  return updateIou(db, id, { paid_cents: nextPaid });
}

export function deleteIou(db, id) {
  const res = db.prepare('DELETE FROM ious WHERE id = ?').run(id);
  return res.changes > 0;
}

export function exportAllData(db) {
  return {
    version: 1,
    exported_at: new Date().toISOString(),
    currency: 'EUR',
    settings: getSettings(db),
    items: listItems(db),
    item_occurrences: listOccurrences(db),
    ious: listIous(db)
  };
}

export function importAllData(db, payload) {
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM item_occurrences; DELETE FROM items; DELETE FROM ious;');

    const s = payload.settings || {};
    db.prepare(`
      UPDATE settings
      SET current_balance_cents = ?,
          balance_updated_at = ?,
          safety_threshold_cents = ?,
          include_ious_in_forecast = ?,
          default_horizon_days = ?,
          seeded = 1
      WHERE id = 1
    `).run(
      Number.isInteger(s.current_balance_cents) ? s.current_balance_cents : 0,
      typeof s.balance_updated_at === 'string' ? s.balance_updated_at : now,
      Number.isInteger(s.safety_threshold_cents) ? s.safety_threshold_cents : 0,
      s.include_ious_in_forecast ? 1 : 0,
      [30, 60, 90].includes(s.default_horizon_days) ? s.default_horizon_days : 30
    );

    const insertItem = db.prepare(`
      INSERT INTO items (
        id, name, type, amount_cents, category, start_date, frequency,
        end_mode, end_date, max_occurrences, is_paused, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const oldToNewItemId = new Map();
    for (const item of payload.items || []) {
      const hasId = Number.isInteger(item.id) && item.id > 0;
      if (hasId) {
        insertItem.run(
          item.id,
          item.name,
          item.type,
          item.amount_cents,
          item.category || 'General',
          item.start_date,
          item.frequency,
          item.end_mode || 'indefinite',
          item.end_date ?? null,
          item.max_occurrences ?? null,
          item.is_paused ? 1 : 0,
          item.notes || '',
          item.created_at || now,
          item.updated_at || now
        );
        oldToNewItemId.set(item.id, item.id);
      } else {
        const res = db.prepare(`
          INSERT INTO items (
            name, type, amount_cents, category, start_date, frequency,
            end_mode, end_date, max_occurrences, is_paused, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          item.name,
          item.type,
          item.amount_cents,
          item.category || 'General',
          item.start_date,
          item.frequency,
          item.end_mode || 'indefinite',
          item.end_date ?? null,
          item.max_occurrences ?? null,
          item.is_paused ? 1 : 0,
          item.notes || '',
          item.created_at || now,
          item.updated_at || now
        );
        if (item.id !== undefined) {
          oldToNewItemId.set(item.id, Number(res.lastInsertRowid));
        }
      }
    }

    const insertOcc = db.prepare(`
      INSERT INTO item_occurrences (
        item_id, occurrence_index, scheduled_date, override_date,
        override_amount_cents, override_name, status, settled_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const occ of payload.item_occurrences || []) {
      const mappedItemId = oldToNewItemId.get(occ.item_id) ?? occ.item_id;
      insertOcc.run(
        mappedItemId,
        occ.occurrence_index,
        occ.scheduled_date,
        occ.override_date ?? null,
        occ.override_amount_cents ?? null,
        occ.override_name ?? null,
        occ.status || 'pending',
        occ.settled_at ?? null
      );
    }

    const insertIou = db.prepare(`
      INSERT INTO ious (
        person_name, direction, amount_cents, paid_cents, description,
        date_lent, expected_payback_date, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const iou of payload.ious || []) {
      const direction = iou.direction === 'i_owe' ? 'i_owe' : 'owed_to_me';
      const paidCents = Math.min(iou.amount_cents, Math.max(0, iou.paid_cents ?? 0));
      const status = computeIouStatus(iou.amount_cents, paidCents);
      insertIou.run(
        String(iou.person_name).trim(),
        direction,
        iou.amount_cents,
        paidCents,
        iou.description || '',
        iou.date_lent,
        iou.expected_payback_date ?? null,
        status,
        iou.created_at || now,
        iou.updated_at || now
      );
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function clearAllData(db) {
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM item_occurrences; DELETE FROM items; DELETE FROM ious;');
    db.prepare(`
      UPDATE settings
      SET current_balance_cents = 0,
          balance_updated_at = ?,
          safety_threshold_cents = 0,
          include_ious_in_forecast = 0,
          default_horizon_days = 30,
          seeded = 1
      WHERE id = 1
    `).run(now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function countUsers(db) {
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
  return Number(row?.cnt || 0);
}

export function getUserByUsername(db, username) {
  return db.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)').get(String(username).trim());
}

export function getUserById(db, id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

export function createUser(db, username, passwordHash) {
  const now = new Date().toISOString();
  const res = db.prepare(`
    INSERT INTO users (username, password_hash, created_at, updated_at)
    VALUES (?, ?, ?, ?)
  `).run(String(username).trim(), passwordHash, now, now);
  return getUserById(db, Number(res.lastInsertRowid));
}

export function updateUserPassword(db, userId, passwordHash) {
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?
  `).run(passwordHash, now, userId);
  return getUserById(db, userId);
}

export function createSession(db, tokenHash, userId, expiresAt) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(tokenHash, userId, now, expiresAt);
}

export function getSessionWithUser(db, tokenHash) {
  return db.prepare(`
    SELECT s.token_hash, s.user_id, s.expires_at, u.username
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(tokenHash);
}

export function deleteSession(db, tokenHash) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function deleteUserSessions(db, userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

export function pruneExpiredSessions(db, nowIso = new Date().toISOString()) {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
}
