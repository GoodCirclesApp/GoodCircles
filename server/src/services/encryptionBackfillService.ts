import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { encryptField, isEncrypted, isEncryptionConfigured } from '../utils/fieldEncryption';

/**
 * One-off: encrypt tax identifiers that were written before 26 December 2026.
 *
 * `Merchant.taxId` was stored in the clear from the beginning. For an
 * incorporated business that is an EIN; for a sole proprietor it is usually
 * their Social Security number, and a good share of the Meridian merchants are
 * sole proprietors. The encryption utility existed the whole time and was
 * wired to exactly one field.
 *
 * Runs at boot rather than as a SQL migration because the encryption happens in
 * Node, not in Postgres. Idempotent — rows already in the v1 envelope are
 * skipped, so re-running after a redeploy costs one query and changes nothing.
 *
 * Deliberately NOT fatal. A boot that fails because a backfill failed is an
 * outage; a backfill that skips and logs is a line in the log to come back to.
 */
export async function backfillTaxIdEncryption(): Promise<{ scanned: number; encrypted: number; skipped: number }> {
  const result = { scanned: 0, encrypted: 0, skipped: 0 };

  if (!isEncryptionConfigured()) {
    logger.warn('[backfill] FIELD_ENCRYPTION_KEY not configured — tax identifiers left as they are');
    return result;
  }

  try {
    const rows = await prisma.merchant.findMany({
      where: { taxId: { not: null } },
      select: { id: true, taxId: true },
    });
    result.scanned = rows.length;

    for (const row of rows) {
      if (!row.taxId || isEncrypted(row.taxId)) { result.skipped++; continue; }
      try {
        await prisma.merchant.update({
          where: { id: row.id },
          data: { taxId: encryptField(row.taxId) },
        });
        result.encrypted++;
      } catch (err: any) {
        // Never log the value itself — that would put the thing we are
        // protecting into the log we are protecting it from.
        result.skipped++;
        logger.error('[backfill] could not encrypt a tax identifier', {
          merchantId: row.id, detail: String(err?.message ?? err),
        });
      }
    }

    if (result.encrypted > 0) {
      logger.warn('[backfill] encrypted tax identifiers that were stored in plaintext', result);
    } else {
      logger.info('[backfill] tax identifiers: nothing to do', result);
    }
  } catch (err: any) {
    logger.error('[backfill] tax identifier backfill failed; boot continues', {
      detail: String(err?.message ?? err),
    });
  }

  return result;
}
