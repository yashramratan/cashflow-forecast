import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  advanceRecurrence,
  compareDates,
  isValidIsoDate,
  todayIso
} from './dates.js';
import {
  clearAllData,
  countUsers,
  createIou,
  createItem,
  createSession,
  createUser,
  deleteIou,
  deleteItem,
  deleteSession,
  deleteUserSessions,
  exportAllData,
  getIouById,
  getItemById,
  getSessionWithUser,
  getSettings,
  getUserById,
  getUserByUsername,
  importAllData,
  listIous,
  listItems,
  listOccurrences,
  pruneExpiredSessions,
  recordIouPayment,
  setItemPaused,
  settlePersonIous,
  updateBalance,
  updateIou,
  updateItem,
  updateSettings,
  updateUserPassword,
  upsertOccurrence
} from './db.js';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  checkLoginRateLimit,
  clearLoginFailures,
  generateSessionToken,
  getClientIp,
  hashPassword,
  hashToken,
  isSecureRequest,
  parseCookies,
  recordLoginFailure,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  SHORT_SESSION_TTL_MS,
  verifyPassword
} from './auth.js';
import {
  buildForecast,
  enrichItemsWithProgress,
  groupIousByPerson
} from './engine.js';
import { loadDemoData } from './seed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const VENDOR_POLYFILL_PATH = path.join(
  ROOT_DIR,
  'node_modules',
  'temporal-polyfill',
  'global.min.js'
);

const VALID_FREQUENCIES = new Set(['once', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly']);
const VALID_END_MODES = new Set(['indefinite', 'until_date', 'occurrences']);
const VALID_OCC_STATUSES = new Set(['pending', 'settled', 'paused', 'deleted']);
const VALID_HORIZONS = new Set([30, 60, 90]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let totalLength = 0;
  const maxBytes = 2 * 1024 * 1024;

  for await (const chunk of req) {
    totalLength += chunk.length;
    if (totalLength > maxBytes) {
      throw new HttpError(413, 'Request payload too large');
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Invalid JSON payload');
  }
}

function parsePositiveIntId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, 'Invalid numeric ID');
  }
  return id;
}

function parseNonNegativeInt(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new HttpError(400, 'Invalid occurrence index');
  }
  return n;
}

function assertInteger(value, field, { min = -Infinity, max = Infinity } = {}) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, `${field} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function validateItemPayload(body, isPartial = false) {
  const out = {};

  if (!isPartial || body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 120) {
      throw new HttpError(400, 'name is required (1-120 characters)');
    }
    out.name = name;
  }

  if (!isPartial || body.type !== undefined) {
    if (body.type !== 'expense' && body.type !== 'income') {
      throw new HttpError(400, 'type must be "expense" or "income"');
    }
    out.type = body.type;
  }

  if (!isPartial || body.amount_cents !== undefined) {
    out.amount_cents = assertInteger(body.amount_cents, 'amount_cents', { min: 1, max: 1_000_000_000 });
  }

  if (!isPartial || body.category !== undefined) {
    const cat = typeof body.category === 'string' ? body.category.trim() : 'General';
    out.category = (cat || 'General').slice(0, 48);
  }

  if (!isPartial || body.start_date !== undefined) {
    if (!isValidIsoDate(body.start_date)) {
      throw new HttpError(400, 'start_date must be a valid YYYY-MM-DD date');
    }
    out.start_date = body.start_date;
  }

  if (!isPartial || body.frequency !== undefined) {
    if (!VALID_FREQUENCIES.has(body.frequency)) {
      throw new HttpError(400, 'Invalid frequency');
    }
    out.frequency = body.frequency;
  }

  if (!isPartial || body.end_mode !== undefined) {
    const endMode = body.end_mode || 'indefinite';
    if (!VALID_END_MODES.has(endMode)) {
      throw new HttpError(400, 'Invalid end_mode');
    }
    out.end_mode = endMode;
  }

  if (!isPartial || body.end_date !== undefined) {
    if (body.end_date !== null && body.end_date !== undefined && body.end_date !== '') {
      if (!isValidIsoDate(body.end_date)) {
        throw new HttpError(400, 'end_date must be a valid YYYY-MM-DD date');
      }
      out.end_date = body.end_date;
    } else {
      out.end_date = null;
    }
  }

  if (!isPartial || body.max_occurrences !== undefined) {
    if (body.max_occurrences !== null && body.max_occurrences !== undefined && body.max_occurrences !== '') {
      out.max_occurrences = assertInteger(Number(body.max_occurrences), 'max_occurrences', { min: 1, max: 1200 });
    } else {
      out.max_occurrences = null;
    }
  }

  if (body.is_paused !== undefined) {
    out.is_paused = Boolean(body.is_paused);
  }

  if (body.notes !== undefined) {
    out.notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';
  }

  if (out.frequency === 'once') {
    out.end_mode = 'indefinite';
    out.end_date = null;
    out.max_occurrences = null;
  } else {
    if (out.end_mode === 'until_date' && !out.end_date) {
      throw new HttpError(400, 'end_date is required when end_mode is "until_date"');
    }
    if (out.end_mode === 'until_date' && out.start_date && out.end_date && compareDates(out.end_date, out.start_date) < 0) {
      throw new HttpError(400, 'end_date cannot be before start_date');
    }
    if (out.end_mode === 'occurrences' && !out.max_occurrences) {
      throw new HttpError(400, 'max_occurrences is required when end_mode is "occurrences"');
    }
    if (out.end_mode === 'indefinite') {
      out.end_date = null;
      out.max_occurrences = null;
    }
  }

  return out;
}

function validateIouPayload(body, isPartial = false) {
  const out = {};

  if (!isPartial || body.person_name !== undefined) {
    const person = typeof body.person_name === 'string' ? body.person_name.trim() : '';
    if (!person || person.length > 80) {
      throw new HttpError(400, 'person_name is required (1-80 characters)');
    }
    out.person_name = person;
  }

  if (body.direction !== undefined) {
    if (body.direction !== 'owed_to_me' && body.direction !== 'i_owe') {
      throw new HttpError(400, 'direction must be "owed_to_me" or "i_owe"');
    }
    out.direction = body.direction;
  } else if (!isPartial) {
    out.direction = 'owed_to_me';
  }

  if (!isPartial || body.amount_cents !== undefined) {
    out.amount_cents = assertInteger(body.amount_cents, 'amount_cents', { min: 1, max: 1_000_000_000 });
  }

  if (body.paid_cents !== undefined) {
    out.paid_cents = assertInteger(body.paid_cents, 'paid_cents', { min: 0, max: 1_000_000_000 });
  }

  if (!isPartial || body.description !== undefined) {
    out.description = typeof body.description === 'string' ? body.description.trim().slice(0, 200) : '';
  }

  if (!isPartial || body.date_lent !== undefined) {
    if (!isValidIsoDate(body.date_lent)) {
      throw new HttpError(400, 'date_lent must be a valid YYYY-MM-DD date');
    }
    out.date_lent = body.date_lent;
  }

  if (!isPartial || body.expected_payback_date !== undefined) {
    if (body.expected_payback_date) {
      if (!isValidIsoDate(body.expected_payback_date)) {
        throw new HttpError(400, 'expected_payback_date must be a valid YYYY-MM-DD date');
      }
      out.expected_payback_date = body.expected_payback_date;
    } else {
      out.expected_payback_date = null;
    }
  }

  return out;
}

function serveStaticFile(res, filePath, cacheControl = 'no-cache') {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl
    });
    res.end(content);
  });
}

function resolveTodayParam(rawToday) {
  if (!rawToday) return todayIso();
  if (!isValidIsoDate(rawToday)) {
    throw new HttpError(400, 'today must be a valid YYYY-MM-DD date');
  }
  return rawToday;
}

function resolveAuthSession(db, req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return null;

  const tokenHash = hashToken(token);
  const session = getSessionWithUser(db, tokenHash);
  if (!session) return null;

  if (session.expires_at <= new Date().toISOString()) {
    deleteSession(db, tokenHash);
    return null;
  }
  return session;
}

function validateUsername(raw) {
  const username = typeof raw === 'string' ? raw.trim() : '';
  if (username.length < 2 || username.length > 48) {
    throw new HttpError(400, 'Gebruikersnaam moet tussen 2 en 48 tekens lang zijn');
  }
  return username;
}

function validatePassword(raw, label = 'Wachtwoord') {
  if (typeof raw !== 'string' || raw.length < 8 || raw.length > 128) {
    throw new HttpError(400, `${label} moet tussen 8 en 128 tekens lang zijn`);
  }
  return raw;
}

function issueSessionForUser(db, req, user, remember = true) {
  pruneExpiredSessions(db);
  const token = generateSessionToken();
  const tokenHash = hashToken(token);
  const ttl = remember ? SESSION_TTL_MS : SHORT_SESSION_TTL_MS;
  const expiresAt = new Date(Date.now() + ttl).toISOString();
  createSession(db, tokenHash, user.id, expiresAt);
  return buildSessionCookie(token, {
    remember,
    secure: isSecureRequest(req)
  });
}

/**
 * Creates the HTTP server wired to the supplied SQLite database instance.
 */
export function createAppServer(db) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(url.pathname);
      const method = req.method || 'GET';

      // Health check (always public for Docker HEALTHCHECK)
      if (method === 'GET' && pathname === '/api/health') {
        db.prepare('SELECT 1 AS ok').get();
        return sendJson(res, 200, { ok: true });
      }

      // Auth endpoints
      if (method === 'GET' && pathname === '/api/auth/status') {
        const session = resolveAuthSession(db, req);
        return sendJson(res, 200, {
          authenticated: Boolean(session),
          needs_setup: countUsers(db) === 0,
          username: session ? session.username : null
        });
      }

      if (method === 'POST' && pathname === '/api/auth/setup') {
        if (countUsers(db) > 0) {
          throw new HttpError(403, 'Eigenaarsaccount is al ingesteld');
        }
        const body = await readJsonBody(req);
        const username = validateUsername(body.username);
        const password = validatePassword(body.password, 'Wachtwoord');
        const remember = body.remember !== false;

        const user = createUser(db, username, hashPassword(password));
        const cookie = issueSessionForUser(db, req, user, remember);
        return sendJson(
          res,
          201,
          { authenticated: true, username: user.username },
          { 'Set-Cookie': cookie }
        );
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const ip = getClientIp(req);
        if (!checkLoginRateLimit(ip)) {
          throw new HttpError(429, 'Te veel mislukte inlogpogingen. Probeer het over 15 minuten opnieuw.');
        }

        const body = await readJsonBody(req);
        const username = typeof body.username === 'string' ? body.username.trim() : '';
        const password = typeof body.password === 'string' ? body.password : '';
        const remember = body.remember !== false;

        const user = username ? getUserByUsername(db, username) : null;
        if (!user || !verifyPassword(password, user.password_hash)) {
          recordLoginFailure(ip);
          throw new HttpError(401, 'Ongeldige gebruikersnaam of wachtwoord');
        }

        clearLoginFailures(ip);
        const cookie = issueSessionForUser(db, req, user, remember);
        return sendJson(
          res,
          200,
          { authenticated: true, username: user.username },
          { 'Set-Cookie': cookie }
        );
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const cookies = parseCookies(req.headers.cookie);
        const token = cookies[SESSION_COOKIE_NAME];
        if (token) {
          deleteSession(db, hashToken(token));
        }
        return sendJson(
          res,
          200,
          { authenticated: false },
          { 'Set-Cookie': buildClearSessionCookie({ secure: isSecureRequest(req) }) }
        );
      }

      if (method === 'POST' && pathname === '/api/auth/change-password') {
        const session = resolveAuthSession(db, req);
        if (!session) {
          return sendJson(res, 401, {
            error: 'Inloggen vereist',
            needs_setup: countUsers(db) === 0
          });
        }
        const body = await readJsonBody(req);
        const currentPassword = typeof body.current_password === 'string' ? body.current_password : '';
        const newPassword = validatePassword(body.new_password, 'Nieuw wachtwoord');

        const user = getUserById(db, session.user_id);
        if (!user || !verifyPassword(currentPassword, user.password_hash)) {
          throw new HttpError(401, 'Huidig wachtwoord is onjuist');
        }

        updateUserPassword(db, user.id, hashPassword(newPassword));
        deleteUserSessions(db, user.id);
        const cookie = issueSessionForUser(db, req, user, true);
        return sendJson(
          res,
          200,
          { updated: true },
          { 'Set-Cookie': cookie }
        );
      }

      // Require authenticated session for all remaining /api/* routes
      if (pathname.startsWith('/api/')) {
        const session = resolveAuthSession(db, req);
        if (!session) {
          return sendJson(res, 401, {
            error: 'Inloggen vereist',
            needs_setup: countUsers(db) === 0
          });
        }
      }

      // Dashboard forecast
      if (method === 'GET' && pathname === '/api/dashboard') {
        const settings = getSettings(db);
        const rawHorizon = url.searchParams.get('horizon');
        const horizonDays = rawHorizon ? Number(rawHorizon) : settings.default_horizon_days;
        if (!VALID_HORIZONS.has(horizonDays)) {
          throw new HttpError(400, 'horizon must be 30, 60, or 90');
        }
        const today = resolveTodayParam(url.searchParams.get('today'));
        const items = listItems(db);
        const occurrences = listOccurrences(db);
        const ious = listIous(db);

        const forecast = buildForecast({
          settings,
          items,
          occurrences,
          ious,
          today,
          horizonDays
        });
        return sendJson(res, 200, forecast);
      }

      // Settings: update manual balance checkpoint
      if (method === 'PUT' && pathname === '/api/settings/balance') {
        const body = await readJsonBody(req);
        const balanceCents = assertInteger(body.balance_cents, 'balance_cents', {
          min: -1_000_000_000,
          max: 1_000_000_000
        });
        const updated = updateBalance(db, balanceCents);
        return sendJson(res, 200, updated);
      }

      // Settings: patch preferences
      if (method === 'PATCH' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const patch = {};
        if (body.safety_threshold_cents !== undefined) {
          patch.safety_threshold_cents = assertInteger(
            body.safety_threshold_cents,
            'safety_threshold_cents',
            { min: -1_000_000_000, max: 1_000_000_000 }
          );
        }
        if (body.include_ious_in_forecast !== undefined) {
          patch.include_ious_in_forecast = Boolean(body.include_ious_in_forecast);
        }
        if (body.default_horizon_days !== undefined) {
          const h = Number(body.default_horizon_days);
          if (!VALID_HORIZONS.has(h)) {
            throw new HttpError(400, 'default_horizon_days must be 30, 60, or 90');
          }
          patch.default_horizon_days = h;
        }
        const updated = updateSettings(db, patch);
        return sendJson(res, 200, updated);
      }

      // Items collection
      if (method === 'GET' && pathname === '/api/items') {
        const today = resolveTodayParam(url.searchParams.get('today'));
        const items = listItems(db);
        const occurrences = listOccurrences(db);
        return sendJson(res, 200, { items: enrichItemsWithProgress(items, occurrences, today) });
      }

      if (method === 'POST' && pathname === '/api/items') {
        const body = await readJsonBody(req);
        const data = validateItemPayload(body, false);
        const created = createItem(db, data);

        // Optionally mark occurrences strictly before today as settled (useful for active installment series)
        if (body.mark_past_settled && data.frequency !== 'once') {
          const today = resolveTodayParam(body.today);
          const maxIter = data.end_mode === 'occurrences' && data.max_occurrences
            ? data.max_occurrences
            : 240;
          for (let k = 0; k < maxIter; k++) {
            const occDate = advanceRecurrence(data.start_date, data.frequency, k);
            if (!occDate) break;
            if (data.end_mode === 'until_date' && data.end_date && compareDates(occDate, data.end_date) > 0) {
              break;
            }
            if (compareDates(occDate, today) >= 0) break;
            upsertOccurrence(db, created.id, k, {
              scheduled_date: occDate,
              status: 'settled'
            });
          }
        }

        return sendJson(res, 201, created);
      }

      // Item by ID
      const itemMatch = pathname.match(/^\/api\/items\/(\d+)$/);
      if (itemMatch) {
        const itemId = parsePositiveIntId(itemMatch[1]);
        if (method === 'PUT') {
          const existing = getItemById(db, itemId);
          if (!existing) throw new HttpError(404, 'Item not found');
          const body = await readJsonBody(req);
          const merged = {
            ...existing,
            ...body
          };
          const validated = validateItemPayload(merged, false);
          const updated = updateItem(db, itemId, validated);
          return sendJson(res, 200, updated);
        }
        if (method === 'DELETE') {
          const removed = deleteItem(db, itemId);
          if (!removed) throw new HttpError(404, 'Item not found');
          return sendJson(res, 200, { deleted: true, id: itemId });
        }
      }

      // Pause/resume entire item series
      const itemPauseMatch = pathname.match(/^\/api\/items\/(\d+)\/pause$/);
      if (method === 'PATCH' && itemPauseMatch) {
        const itemId = parsePositiveIntId(itemPauseMatch[1]);
        const existing = getItemById(db, itemId);
        if (!existing) throw new HttpError(404, 'Item not found');
        const body = await readJsonBody(req);
        const nextPaused = body.is_paused !== undefined ? Boolean(body.is_paused) : !existing.is_paused;
        const updated = setItemPaused(db, itemId, nextPaused);
        return sendJson(res, 200, updated);
      }

      // Single occurrence override / settle / pause / delete
      const occMatch = pathname.match(/^\/api\/items\/(\d+)\/occurrences\/(\d+)$/);
      if (method === 'PUT' && occMatch) {
        const itemId = parsePositiveIntId(occMatch[1]);
        const occIndex = parseNonNegativeInt(occMatch[2]);
        const item = getItemById(db, itemId);
        if (!item) throw new HttpError(404, 'Item not found');

        const scheduledDate = advanceRecurrence(item.start_date, item.frequency, occIndex);
        if (!scheduledDate) {
          throw new HttpError(400, 'Occurrence index out of bounds for frequency');
        }
        if (item.end_mode === 'occurrences' && item.max_occurrences && occIndex >= item.max_occurrences) {
          throw new HttpError(400, 'Occurrence index exceeds max_occurrences');
        }
        if (item.end_mode === 'until_date' && item.end_date && compareDates(scheduledDate, item.end_date) > 0) {
          throw new HttpError(400, 'Occurrence exceeds series end_date');
        }

        const body = await readJsonBody(req);
        const patch = { scheduled_date: scheduledDate };

        if (body.status !== undefined) {
          if (!VALID_OCC_STATUSES.has(body.status)) {
            throw new HttpError(400, 'Invalid occurrence status');
          }
          patch.status = body.status;
        }
        if (body.override_date !== undefined) {
          if (body.override_date === null || body.override_date === '') {
            patch.override_date = null;
          } else {
            if (!isValidIsoDate(body.override_date)) {
              throw new HttpError(400, 'override_date must be a valid YYYY-MM-DD date');
            }
            patch.override_date = body.override_date;
          }
        }
        if (body.override_amount_cents !== undefined) {
          if (body.override_amount_cents === null || body.override_amount_cents === '') {
            patch.override_amount_cents = null;
          } else {
            patch.override_amount_cents = assertInteger(
              body.override_amount_cents,
              'override_amount_cents',
              { min: 1, max: 1_000_000_000 }
            );
          }
        }
        if (body.override_name !== undefined) {
          if (body.override_name === null || body.override_name === '') {
            patch.override_name = null;
          } else {
            patch.override_name = String(body.override_name).trim().slice(0, 120);
          }
        }

        const updated = upsertOccurrence(db, itemId, occIndex, patch);
        return sendJson(res, 200, updated);
      }

      // IOUs collection
      if (method === 'GET' && pathname === '/api/ious') {
        const ious = listIous(db);
        return sendJson(res, 200, {
          ious,
          grouped: groupIousByPerson(ious)
        });
      }

      if (method === 'POST' && pathname === '/api/ious') {
        const body = await readJsonBody(req);
        const data = validateIouPayload(body, false);
        const created = createIou(db, data);
        return sendJson(res, 201, created);
      }

      if (method === 'POST' && pathname === '/api/ious/settle') {
        const body = await readJsonBody(req);
        const personName = typeof body.person_name === 'string' ? body.person_name.trim() : '';
        if (!personName) {
          throw new HttpError(400, 'Persoonsnaam is verplicht om te verrekenen');
        }
        const owedIds = Array.isArray(body.owed_to_me_ids) ? body.owed_to_me_ids.map(Number) : [];
        const iOweIds = Array.isArray(body.i_owe_ids) ? body.i_owe_ids.map(Number) : [];
        if (
          owedIds.length === 0 ||
          iOweIds.length === 0 ||
          owedIds.some((id) => !Number.isInteger(id) || id <= 0) ||
          iOweIds.some((id) => !Number.isInteger(id) || id <= 0)
        ) {
          throw new HttpError(400, 'Selecteer minimaal één tegoed en één schuld om te verrekenen');
        }
        try {
          const result = settlePersonIous(db, {
            personName,
            owedToMeIds: owedIds,
            iOweIds: iOweIds
          });
          return sendJson(res, 200, result);
        } catch (err) {
          throw new HttpError(400, err.message);
        }
      }

      const iouMatch = pathname.match(/^\/api\/ious\/(\d+)$/);
      if (iouMatch) {
        const iouId = parsePositiveIntId(iouMatch[1]);
        if (method === 'PUT') {
          const existing = getIouById(db, iouId);
          if (!existing) throw new HttpError(404, 'IOU not found');
          const body = await readJsonBody(req);
          const validated = validateIouPayload({ ...existing, ...body }, false);
          const updated = updateIou(db, iouId, validated);
          return sendJson(res, 200, updated);
        }
        if (method === 'DELETE') {
          const removed = deleteIou(db, iouId);
          if (!removed) throw new HttpError(404, 'IOU not found');
          return sendJson(res, 200, { deleted: true, id: iouId });
        }
      }

      const iouPayMatch = pathname.match(/^\/api\/ious\/(\d+)\/payment$/);
      if (method === 'POST' && iouPayMatch) {
        const iouId = parsePositiveIntId(iouPayMatch[1]);
        const existing = getIouById(db, iouId);
        if (!existing) throw new HttpError(404, 'IOU not found');
        const body = await readJsonBody(req);
        const markPaid = Boolean(body.mark_paid);
        let addPaidCents = 0;
        if (!markPaid) {
          addPaidCents = assertInteger(body.add_paid_cents, 'add_paid_cents', {
            min: 1,
            max: 1_000_000_000
          });
        }
        const updated = recordIouPayment(db, iouId, { addPaidCents, markPaid });
        return sendJson(res, 200, updated);
      }

      // Backup export / import / reset
      if (method === 'GET' && pathname === '/api/backup/export') {
        const data = exportAllData(db);
        const dateTag = todayIso();
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="cashflow-backup-${dateTag}.json"`,
          'Cache-Control': 'no-store'
        });
        res.end(JSON.stringify(data, null, 2));
        return;
      }

      if (method === 'POST' && pathname === '/api/backup/import') {
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || !Array.isArray(body.items) || !Array.isArray(body.ious)) {
          throw new HttpError(400, 'Backup JSON must include items and ious arrays');
        }
        importAllData(db, body);
        return sendJson(res, 200, { imported: true });
      }

      if (method === 'POST' && pathname === '/api/backup/reset') {
        const body = await readJsonBody(req);
        const mode = body.mode === 'clear' ? 'clear' : 'demo';
        if (mode === 'clear') {
          clearAllData(db);
        } else {
          const today = resolveTodayParam(body.today);
          loadDemoData(db, today);
        }
        return sendJson(res, 200, { reset: true, mode });
      }

      // Vendor Temporal polyfill (classic script for browsers missing native Temporal)
      if (method === 'GET' && pathname === '/vendor/temporal-polyfill.js') {
        return serveStaticFile(res, VENDOR_POLYFILL_PATH, 'public, max-age=86400');
      }

      // Static frontend files
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const resolved = path.resolve(PUBLIC_DIR, relPath);
        if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== path.join(PUBLIC_DIR, 'index.html')) {
          throw new HttpError(403, 'Forbidden');
        }
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          return serveStaticFile(res, resolved);
        }
        return serveStaticFile(res, path.join(PUBLIC_DIR, 'index.html'));
      }

      throw new HttpError(404, 'Endpoint not found');
    } catch (err) {
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { error: err.message });
      }
      console.error('Unhandled request error:', err);
      return sendJson(res, 500, { error: 'Internal server error' });
    }
  });
}
