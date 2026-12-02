const crypto = require('crypto');

const TOKEN_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/**
 * Generates an HMAC-SHA256 signed session token bound to the current password_hash.
 * Supports simultaneous logins across multiple devices/tabs without invalidating others,
 * and automatically invalidates all tokens whenever the admin changes their password.
 */
function createSessionToken(passwordHash) {
  const issuedAt = Date.now().toString(36);
  const nonce = crypto.randomBytes(16).toString('hex');
  const payload = `${issuedAt}.${nonce}`;
  const sig = crypto.createHmac('sha256', String(passwordHash)).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

/**
 * Verifies a session token against the admin_auth row.
 * Supports both HMAC multi-session tokens and legacy single-session tokens.
 */
function verifySessionToken(token, authRow) {
  if (!token || !authRow || !authRow.password_hash) return false;
  const tokenStr = String(token).trim();

  // Legacy token compatibility
  if (authRow.session_token && authRow.session_token === tokenStr) {
    return true;
  }

  const parts = tokenStr.split('.');
  if (parts.length !== 3) return false;

  const [issuedAtHex, nonce, sig] = parts;
  if (!issuedAtHex || !nonce || !sig) return false;

  const issuedAtMs = parseInt(issuedAtHex, 36);
  if (!Number.isFinite(issuedAtMs) || Date.now() - issuedAtMs > TOKEN_MAX_AGE_MS) {
    return false;
  }

  const expectedSig = crypto
    .createHmac('sha256', String(authRow.password_hash))
    .update(`${issuedAtHex}.${nonce}`)
    .digest('hex');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return false;

  return crypto.timingSafeEqual(sigBuf, expectedBuf);
}

module.exports = { createSessionToken, verifySessionToken };
