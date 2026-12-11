import crypto from 'node:crypto';

// --- PIN: hashovani (scrypt) -------------------------------------------------
// PIN se nikdy neuklada v otevrene podobe. Format ulozene hodnoty:
//   scrypt$N$r$p$<salt base64>$<hash base64>
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;

function scryptAsync(password, salt, keylen, options) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export async function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(pin, salt, KEY_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return ['scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('base64'), derived.toString('base64')].join('$');
}

export async function verifyPin(pin, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const salt = Buffer.from(saltB64, 'base64');
  const expected = Buffer.from(hashB64, 'base64');
  const derived = await scryptAsync(pin, salt, expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

// --- Relace (session) -------------------------------------------------------
export function createSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// --- Identifikatory --------------------------------------------------------
export function generateCustomerNo() {
  const year = new Date().getFullYear();
  const random = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
  return `${year}-${random}`;
}

export function generateAccountNumber() {
  // Format ceskeho uctu: 000000-1234567890/0100 (jen ilustrativni, interni identifikator)
  const prefix = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
  const account = crypto.randomInt(0, 10_000_000_000).toString().padStart(10, '0');
  return `${prefix}-${account}/0100`;
}

export function normalizeAccountNumber(value) {
  return String(value ?? '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

// --- Validace --------------------------------------------------------------
export const PIN_PATTERN = /^\d{4,6}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/;

export function validateRegistration({ fullName, email, pin }) {
  const errors = [];
  const name = String(fullName ?? '').trim();
  const mail = String(email ?? '').trim().toLowerCase();

  if (name.length < 3 || name.length > 80) {
    errors.push('Jméno a příjmení musí mít 3 až 80 znaků.');
  }
  if (!EMAIL_PATTERN.test(mail)) {
    errors.push('Zadejte platnou e-mailovou adresu.');
  }
  if (!PIN_PATTERN.test(String(pin ?? ''))) {
    errors.push('PIN musí mít 4 až 6 číslic.');
  }
  return { errors, fullName: name, email: mail, pin: String(pin ?? '') };
}

/**
 * Prevod castky na cela cisla (halere) bez plovouci desetinne carky.
 * Prijima "1234", "1234,5", "1234.50".
 */
export function parseAmountToCents(value) {
  const raw = String(value ?? '').trim().replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents <= 0) return null;
  return cents;
}

export function formatCents(cents) {
  const value = Number(cents);
  return (value / 100).toLocaleString('cs-CZ', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
