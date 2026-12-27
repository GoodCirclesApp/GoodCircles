import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import {
  encryptField, encryptFieldIfNeeded, decryptFieldCompat, isEncrypted,
} from '../utils/fieldEncryption';
import { backfillTaxIdEncryption } from '../services/encryptionBackfillService';

/**
 * Merchant tax identifiers at rest.
 *
 * `Merchant.taxId` is an EIN for an incorporated business and, for a sole
 * proprietor, their Social Security number. It was stored in the clear until
 * 26 December while the AES-256-GCM utility next to it was used for one
 * unrelated field.
 *
 * Two things have to hold at once, and the second is the one that bites: new
 * rows must be encrypted, AND rows written before the backfill must still read
 * correctly — otherwise the first tax export after deploy puts ciphertext in a
 * CSV that goes to the IRS.
 */

let userIds: string[] = [];
let merchantIds: string[] = [];

beforeAll(() => {
  process.env.FIELD_ENCRYPTION_KEY = 'b'.repeat(64);
});

async function makeMerchant(taxIdValue: string | null, suffix: string) {
  const user = await prisma.user.create({
    data: {
      email: `taxid-${suffix}-${Date.now()}@example.test`,
      passwordHash: await bcrypt.hash('x', 10),
      firstName: 'Tax', lastName: 'Probe', role: 'MERCHANT', isActive: true,
    },
  });
  const merchant = await prisma.merchant.create({
    data: {
      userId: user.id,
      businessName: `Probe ${suffix}`,
      businessType: 'SOLE_PROPRIETOR',
      taxId: taxIdValue,
    },
  });
  userIds.push(user.id); merchantIds.push(merchant.id);
  return merchant;
}

afterAll(async () => {
  await prisma.merchant.deleteMany({ where: { id: { in: merchantIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe('the envelope', () => {
  it('encrypts, and the ciphertext does not contain the number', () => {
    const env = encryptField('123-45-6789');
    expect(env.startsWith('v1:')).toBe(true);
    expect(env).not.toContain('123-45-6789');
    expect(env).not.toContain('123456789');
    expect(decryptFieldCompat(env)).toBe('123-45-6789');
  });

  it('is idempotent, so a re-run never double-wraps', () => {
    const once = encryptFieldIfNeeded('12-3456789')!;
    const twice = encryptFieldIfNeeded(once)!;
    expect(twice).toBe(once);
    expect(decryptFieldCompat(twice)).toBe('12-3456789');
  });

  it('two encryptions of the same number differ, so ciphertext cannot be matched', () => {
    expect(encryptField('12-3456789')).not.toBe(encryptField('12-3456789'));
  });

  it('treats null and empty as nothing to store', () => {
    expect(encryptFieldIfNeeded(null)).toBeNull();
    expect(encryptFieldIfNeeded('')).toBeNull();
    expect(decryptFieldCompat(null)).toBeNull();
  });

  it('reads a legacy plaintext value straight through', () => {
    // This is the compatibility that stops the first post-deploy tax export
    // emitting ciphertext for merchants who signed up before the backfill.
    expect(isEncrypted('12-3456789')).toBe(false);
    expect(decryptFieldCompat('12-3456789')).toBe('12-3456789');
  });

  it('returns null rather than throwing on a corrupt envelope', () => {
    // A tax export missing one identifier beats the whole export failing.
    expect(decryptFieldCompat('v1:bad:bad:bad')).toBeNull();
  });
});

describe('the backfill', () => {
  it('encrypts a plaintext row and leaves the value readable', async () => {
    const m = await makeMerchant('98-7654321', 'legacy');

    const before = await prisma.merchant.findUnique({ where: { id: m.id } });
    expect(before!.taxId).toBe('98-7654321'); // stored in the clear, as it was

    const result = await backfillTaxIdEncryption();
    expect(result.encrypted).toBeGreaterThanOrEqual(1);

    const after = await prisma.merchant.findUnique({ where: { id: m.id } });
    expect(isEncrypted(after!.taxId!)).toBe(true);
    expect(after!.taxId).not.toContain('98-7654321');
    expect(decryptFieldCompat(after!.taxId)).toBe('98-7654321');
  });

  it('is safe to run twice — the second pass changes nothing', async () => {
    const first = await prisma.merchant.findMany({
      where: { id: { in: merchantIds } }, select: { id: true, taxId: true },
    });
    const result = await backfillTaxIdEncryption();
    expect(result.encrypted).toBe(0);

    const second = await prisma.merchant.findMany({
      where: { id: { in: merchantIds } }, select: { id: true, taxId: true },
    });
    expect(second).toEqual(first);
  });

  it('leaves a merchant with no tax identifier alone', async () => {
    const m = await makeMerchant(null, 'none');
    await backfillTaxIdEncryption();
    const after = await prisma.merchant.findUnique({ where: { id: m.id } });
    expect(after!.taxId).toBeNull();
  });
});

describe('what the database holds after a normal signup path', () => {
  it('stores the envelope, not the number', async () => {
    const m = await makeMerchant(encryptFieldIfNeeded('11-2233445'), 'new');
    const row = await prisma.merchant.findUnique({ where: { id: m.id } });

    expect(row!.taxId).not.toBe('11-2233445');
    expect(isEncrypted(row!.taxId!)).toBe(true);
    // And an export can still read it.
    expect(decryptFieldCompat(row!.taxId)).toBe('11-2233445');
  });

  it('a raw database read reveals nothing', async () => {
    const rows: any[] = await prisma.$queryRaw`SELECT "taxId" FROM "Merchant" WHERE "id" = ANY(${merchantIds})`;
    for (const r of rows) {
      if (!r.taxId) continue;
      expect(r.taxId).toMatch(/^v1:/);
      for (const probe of ['98-7654321', '987654321', '11-2233445', '112233445']) {
        expect(r.taxId).not.toContain(probe);
      }
    }
  });
});
