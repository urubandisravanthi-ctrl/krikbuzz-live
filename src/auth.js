// Password hashing (scrypt) and signed bearer tokens (HMAC-SHA256).
const crypto = require('node:crypto');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(password, salt, 32).toString('hex')}`;
}

function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  return crypto.timingSafeEqual(crypto.scryptSync(password, salt, 32), Buffer.from(hash, 'hex'));
}

const sign = (body, secret) => crypto.createHmac('sha256', secret).update(body).digest('base64url');

function makeToken(userId, secret) {
  const body = Buffer.from(JSON.stringify({ id: userId, exp: Date.now() + 7 * 864e5 })).toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

// Returns the user id, or null if the token is forged, damaged or expired.
function readToken(token, secret) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const expected = Buffer.from(sign(body, secret));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  const { id, exp } = JSON.parse(Buffer.from(body, 'base64url').toString());
  return exp > Date.now() ? id : null;
}

module.exports = { hashPassword, checkPassword, makeToken, readToken };
