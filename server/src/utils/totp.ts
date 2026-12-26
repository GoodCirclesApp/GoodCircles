import crypto from 'crypto';

/**
 * Time-based one-time passwords, RFC 6238 over RFC 4226.
 *
 * Written here rather than pulled in as a dependency: the algorithm is thirty
 * lines of HMAC and the base32 alphabet, it is fully specified, and a library
 * for it would be another package with access to the secret that protects the
 * admin portal. The defaults below (SHA-1, 6 digits, 30-second step) are not a
 * preference — they are what Google Authenticator, 1Password, Authy and Aegis
 * implement. Changing them silently breaks enrolment in most apps.
 */

const STEP_SECONDS = 30;
const DIGITS = 6;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32, uppercase, unpadded — what authenticator apps expect. */
export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  // Tolerate what a person retypes: spaces, lower case, and '=' padding.
  const clean = input.replace(/[\s=]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error('not valid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A fresh 160-bit secret, the width RFC 4226 recommends for SHA-1. */
export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

/** The 6-digit code for one 30-second counter value. */
function hotp(secretB32: string, counter: number): string {
  const key = base32Decode(secretB32);
  const msg = Buffer.alloc(8);
  // Counter is a 64-bit big-endian integer. writeBigUInt64BE avoids the
  // precision loss of shifting a JS number past 32 bits.
  msg.writeBigUInt64BE(BigInt(counter));

  const mac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary =
    ((mac[offset] & 0x7f) << 24) |
    ((mac[offset + 1] & 0xff) << 16) |
    ((mac[offset + 2] & 0xff) << 8) |
    (mac[offset + 3] & 0xff);

  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

export function totpCode(secretB32: string, atMs: number = Date.now()): string {
  return hotp(secretB32, Math.floor(atMs / 1000 / STEP_SECONDS));
}

/**
 * Verify a submitted code.
 *
 * `window` is how many 30-second steps either side are accepted. One is the
 * usual choice: it forgives a clock a few seconds out and a person who starts
 * typing as the code rolls over, at the cost of a 90-second validity instead of
 * 30. Wider than that starts to matter.
 *
 * Returns the counter that matched so the caller can refuse a replay of the
 * same code, which is the attack a window opens up.
 */
export function verifyTotp(
  secretB32: string,
  submitted: string,
  opts: { atMs?: number; window?: number } = {},
): { valid: boolean; counter?: number } {
  const code = (submitted ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return { valid: false };

  const atMs = opts.atMs ?? Date.now();
  const window = opts.window ?? 1;
  const current = Math.floor(atMs / 1000 / STEP_SECONDS);

  for (let drift = -window; drift <= window; drift++) {
    const counter = current + drift;
    const expected = hotp(secretB32, counter);
    // Constant-time compare: a plain === leaks how many leading digits matched
    // through timing, which over many attempts narrows a 6-digit space.
    const a = Buffer.from(expected);
    const b = Buffer.from(code);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { valid: true, counter };
    }
  }
  return { valid: false };
}

/** The URI an authenticator app reads from a QR code. */
export function otpauthUri(secretB32: string, account: string, issuer = 'Good Circles'): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret: secretB32,
    issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/**
 * Recovery codes, for the phone that is lost or wiped.
 *
 * Without these, losing the authenticator means losing the only administrator
 * account on the platform. Ten codes, each usable once, stored only as hashes —
 * so a database read does not hand someone a way in.
 */
export function generateRecoveryCodes(count = 10): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    // 10 chars of base32 ≈ 50 bits. Grouped for legibility when written down.
    const raw = base32Encode(crypto.randomBytes(7)).slice(0, 10);
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(code: string): string {
  return (code ?? '').replace(/[\s-]/g, '').toUpperCase();
}
