// Time based codes for authenticator apps (RFC 6238: SHA-1, 6 digits, 30 seconds).
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = ((value << 8) | byte) & 0xfffff;
    bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return bits ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

function unbase32(text) {
  let bits = 0, value = 0;
  const out = [];
  for (const ch of text.toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    value = ((value << 5) | ALPHABET.indexOf(ch)) & 0xfffff;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', unbase32(secret)).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1000000).padStart(6, '0');
}

const stepOf = (time) => Math.floor(time / 30000);

// The step a code belongs to, or null. Steps at or before `after` were already used.
function verify(secret, code, { time = Date.now(), after = 0 } = {}) {
  const given = Buffer.from(String(code).replace(/\s/g, ''));
  if (given.length !== 6) return null;
  const now = stepOf(time);
  for (const step of [now, now - 1, now + 1]) {
    if (step > after && crypto.timingSafeEqual(given, Buffer.from(codeAt(secret, step)))) return step;
  }
  return null;
}

const newSecret = () => base32(crypto.randomBytes(20));
const uri = (secret, account) => `otpauth://totp/${encodeURIComponent(`Portal Remote:${account}`)}?secret=${secret}&issuer=Portal%20Remote`;

module.exports = { base32, unbase32, codeAt, stepOf, verify, newSecret, uri };
