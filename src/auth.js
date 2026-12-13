import crypto from 'node:crypto';
import { countUsers, createUser } from './db.js';

export const SESSION_COOKIE_NAME = 'euroflow_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const SHORT_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours when remember is off

const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_FAILURES_PER_WINDOW = 10;
const loginFailuresByIp = new Map();

/**
 * Hashes a plaintext password using scrypt with a random 16-byte salt.
 */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

/**
 * Verifies a plaintext password against a stored scrypt hash in constant time.
 */
export function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = crypto.scryptSync(password, salt, expectedBuf.length);
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function generateSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function parseCookies(cookieHeader) {
  const cookies = Object.create(null);
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;

  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function isSecureRequest(req) {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

export function buildSessionCookie(token, { remember = true, secure = false } = {}) {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (remember) {
    attrs.push(`Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`);
  }
  if (secure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

export function buildClearSessionCookie({ secure = false } = {}) {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0'
  ];
  if (secure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

/**
 * Optionally creates an initial user from AUTH_USERNAME + AUTH_PASSWORD env vars if no users exist yet.
 */
export function bootstrapEnvUser(db) {
  if (countUsers(db) > 0) return null;
  const username = (process.env.AUTH_USERNAME || '').trim();
  const password = process.env.AUTH_PASSWORD || '';
  if (username.length >= 2 && password.length >= 8) {
    return createUser(db, username, hashPassword(password));
  }
  return null;
}

export function getClientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket?.remoteAddress || 'unknown';
}

export function checkLoginRateLimit(ip) {
  const now = Date.now();
  const entry = loginFailuresByIp.get(ip);
  if (!entry) return true;
  if (now - entry.windowStart > RATE_WINDOW_MS) {
    loginFailuresByIp.delete(ip);
    return true;
  }
  return entry.count < MAX_FAILURES_PER_WINDOW;
}

export function recordLoginFailure(ip) {
  const now = Date.now();
  const entry = loginFailuresByIp.get(ip);
  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    loginFailuresByIp.set(ip, { count: 1, windowStart: now });
  } else {
    entry.count += 1;
  }
}

export function clearLoginFailures(ip) {
  loginFailuresByIp.delete(ip);
}
