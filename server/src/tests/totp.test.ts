import { describe, it, expect } from 'vitest';
import {
  base32Encode,
  base32Decode,
  generateTotpSecret,
  totpCode,
  verifyTotp,
  otpauthUri,
  generateRecoveryCodes,
  normalizeRecoveryCode,
} from '../utils/totp';

/**
 * This is hand-rolled crypto, so the thing worth proving is not that it returns
 * six digits — it is that it returns the SAME six digits as every authenticator
 * app. The vectors below are RFC 6238 Appendix B (SHA-1), truncated to six
 * digits. If these pass, a code from Google Authenticator will be accepted; if
 * they fail, enrolment silently never works for anybody.
 */

// RFC 6238's test key: the ASCII string "12345678901234567890", base32-encoded.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890', 'ascii'));

describe('base32', () => {
  it('encodes the RFC test key to the documented value', () => {
    expect(RFC_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });

  it('round-trips arbitrary bytes', () => {
    for (const n of [1, 2, 3, 4, 5, 7, 10, 20, 32]) {
      const buf = Buffer.alloc(n, 0xa5);
      expect(base32Decode(base32Encode(buf))).toEqual(buf);
    }
  });

  it('tolerates what a person retypes: spaces, lower case, padding', () => {
    const want = base32Decode('GEZDGNBVGY3TQOJQ');
    expect(base32Decode('gezd gnbv gy3t qojq')).toEqual(want);
    expect(base32Decode('GEZDGNBVGY3TQOJQ====')).toEqual(want);
  });

  it('rejects characters that are not in the alphabet', () => {
    // 0, 1 and 8 are excluded precisely because they are misread as O, I and B.
    expect(() => base32Decode('GEZD0NBV')).toThrow();
  });
});

describe('totpCode — RFC 6238 Appendix B, SHA-1, truncated to 6 digits', () => {
  const vectors: Array<[number, string]> = [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ];

  for (const [unixSeconds, expected] of vectors) {
    it(`T=${unixSeconds} → ${expected}`, () => {
      expect(totpCode(RFC_SECRET, unixSeconds * 1000)).toBe(expected);
    });
  }
});

describe('verifyTotp', () => {
  const at = 1234567890 * 1000;

  it('accepts the current code', () => {
    const r = verifyTotp(RFC_SECRET, '005924', { atMs: at });
    expect(r.valid).toBe(true);
    expect(typeof r.counter).toBe('number');
  });

  it('accepts one step either side, for a clock a few seconds out', () => {
    const prev = totpCode(RFC_SECRET, at - 30_000);
    const next = totpCode(RFC_SECRET, at + 30_000);
    expect(verifyTotp(RFC_SECRET, prev, { atMs: at }).valid).toBe(true);
    expect(verifyTotp(RFC_SECRET, next, { atMs: at }).valid).toBe(true);
  });

  it('rejects two steps away', () => {
    const old = totpCode(RFC_SECRET, at - 90_000);
    expect(verifyTotp(RFC_SECRET, old, { atMs: at }).valid).toBe(false);
  });

  it('rejects anything that is not six digits', () => {
    for (const bad of ['', '12345', '1234567', 'abcdef', '00592a', '005924 extra']) {
      expect(verifyTotp(RFC_SECRET, bad, { atMs: at }).valid).toBe(false);
    }
  });

  it('ignores spaces inside a code, which apps and people both add', () => {
    expect(verifyTotp(RFC_SECRET, '005 924', { atMs: at }).valid).toBe(true);
  });

  it('a code from one secret does not open another', () => {
    const other = generateTotpSecret();
    expect(verifyTotp(other, '005924', { atMs: at }).valid).toBe(false);
  });

  it('reports which counter matched, so a replay can be refused', () => {
    const r = verifyTotp(RFC_SECRET, '005924', { atMs: at });
    expect(r.counter).toBe(Math.floor(1234567890 / 30));
  });
});

describe('secrets and recovery codes', () => {
  it('mints a 160-bit secret, as RFC 4226 recommends', () => {
    const s = generateTotpSecret();
    expect(base32Decode(s).length).toBe(20);
  });

  it('mints distinct secrets', () => {
    const seen = new Set(Array.from({ length: 50 }, () => generateTotpSecret()));
    expect(seen.size).toBe(50);
  });

  it('builds an otpauth URI an authenticator can read', () => {
    const uri = otpauthUri('GEZDGNBVGY3TQOJQ', 'admin@goodcircles.org');
    expect(uri.startsWith('otpauth://totp/')).toBe(true);
    expect(uri).toContain('secret=GEZDGNBVGY3TQOJQ');
    expect(uri).toContain('issuer=Good+Circles');
    expect(uri).toContain('digits=6');
    expect(uri).toContain('period=30');
  });

  it('issues ten distinct recovery codes', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
  });

  it('normalises a recovery code the way someone would type it back', () => {
    expect(normalizeRecoveryCode('abcde-fghij')).toBe('ABCDEFGHIJ');
    expect(normalizeRecoveryCode(' ABCDE FGHIJ ')).toBe('ABCDEFGHIJ');
  });
});
