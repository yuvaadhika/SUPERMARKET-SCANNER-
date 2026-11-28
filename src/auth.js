const crypto = require('node:crypto');
const fs = require('node:fs');
const config = require('./config');
const { getDb, verifyPassword, hashPassword, getLocalDateTime } = require('./db');

let cachedSecret = null;

function getSessionSecret() {
  if (cachedSecret) return cachedSecret;
  if (fs.existsSync(config.SECRET_PATH)) {
    cachedSecret = fs.readFileSync(config.SECRET_PATH, 'utf8').trim();
    if (cachedSecret.length >= 32) return cachedSecret;
  }
  cachedSecret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(config.SECRET_PATH, cachedSecret, 'utf8');
  return cachedSecret;
}

function signPayload(payloadObj) {
  const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    result[key] = decodeURIComponent(val);
  }
  return result;
}

function getAuthenticatedOwner(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[config.SESSION_COOKIE_NAME];
  const payload = verifyToken(token);
  if (!payload || !payload.ownerId) return null;

  const db = getDb();
  const owner = db
    .prepare(
      'SELECT id, username, full_name, must_change_password FROM owners WHERE id = ?'
    )
    .get(payload.ownerId);
  return owner || null;
}

function requireOwner(req, res, next) {
  const owner = getAuthenticatedOwner(req);
  if (!owner) {
    return res.status(401).json({ error: 'Owner authentication required.' });
  }
  req.owner = owner;
  return next();
}

function setSessionCookie(res, owner) {
  const token = signPayload({
    ownerId: owner.id,
    username: owner.username,
    exp: Date.now() + config.SESSION_TTL_MS,
  });
  const maxAgeSec = Math.floor(config.SESSION_TTL_MS / 1000);
  res.setHeader(
    'Set-Cookie',
    `${config.SESSION_COOKIE_NAME}=${encodeURIComponent(
      token
    )}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`
  );
}

function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${config.SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  );
}

function authenticateOwner(username, password) {
  const db = getDb();
  const owner = db
    .prepare('SELECT * FROM owners WHERE username = ?')
    .get(String(username || '').trim());
  if (!owner) return null;
  if (!verifyPassword(password, owner.password_hash)) return null;
  return {
    id: owner.id,
    username: owner.username,
    full_name: owner.full_name,
    must_change_password: owner.must_change_password,
  };
}

function updateOwnerCredentials(ownerId, { currentPassword, newUsername, newPassword, fullName }) {
  const db = getDb();
  const owner = db.prepare('SELECT * FROM owners WHERE id = ?').get(ownerId);
  if (!owner) throw new Error('Owner account not found.');
  if (!verifyPassword(currentPassword, owner.password_hash)) {
    throw new Error('Current password is incorrect.');
  }
  const cleanUser = String(newUsername || owner.username).trim();
  if (cleanUser.length < 3) {
    throw new Error('Username must be at least 3 characters.');
  }
  const cleanName = String(fullName || owner.full_name).trim();
  let newHash = owner.password_hash;
  let mustChange = owner.must_change_password;

  if (newPassword && String(newPassword).trim().length > 0) {
    if (String(newPassword).trim().length < 6) {
      throw new Error('New password must be at least 6 characters.');
    }
    newHash = hashPassword(String(newPassword).trim());
    mustChange = 0;
  }

  const now = getLocalDateTime();
  db.prepare(
    `UPDATE owners
     SET username = ?, password_hash = ?, full_name = ?, must_change_password = ?, updated_at = ?
     WHERE id = ?`
  ).run(cleanUser, newHash, cleanName, mustChange, now, ownerId);

  return db
    .prepare('SELECT id, username, full_name, must_change_password FROM owners WHERE id = ?')
    .get(ownerId);
}

module.exports = {
  getAuthenticatedOwner,
  requireOwner,
  setSessionCookie,
  clearSessionCookie,
  authenticateOwner,
  updateOwnerCredentials,
};
