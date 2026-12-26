import crypto from 'crypto';
import QRCode from 'qrcode';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { encryptField, decryptField, isEncryptionConfigured } from '../utils/fieldEncryption';
import {
  generateTotpSecret,
  verifyTotp,
  otpauthUri,
  generateRecoveryCodes,
  normalizeRecoveryCode,
} from '../utils/totp';

/**
 * Two-factor authentication for administrator accounts.
 *
 * The admin portal reads every member's record and can mark a referral payout
 * as paid. Until now a password was the only thing in front of it.
 *
 * Enrolment is deliberately two-stage. `begin` stores a secret but leaves
 * `totpEnabledAt` null, so nothing is enforced; `confirm` requires a live code
 * from the authenticator before setting it. An account therefore cannot end up
 * demanding codes from a secret that was never successfully scanned — which is
 * the way a 2FA rollout locks its only administrator out of production.
 */

/** Recovery codes are hashed, never stored in the clear. */
function hashRecoveryCode(code: string): string {
  return crypto.createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex');
}

export class TotpNotConfigured extends Error {
  constructor() {
    super('FIELD_ENCRYPTION_KEY is not set, so a TOTP secret cannot be stored safely.');
  }
}

export interface EnrolmentStart {
  secret: string;
  otpauthUri: string;
  qrDataUrl: string;
}

/**
 * Step one: mint a secret and hand back something to scan.
 *
 * Refuses when field encryption is unavailable rather than writing the secret in
 * the clear. A TOTP secret sitting in plaintext beside the password hash it is
 * meant to back up defeats the whole point of adding it.
 */
export async function beginEnrolment(userId: string, accountLabel: string): Promise<EnrolmentStart> {
  if (!isEncryptionConfigured()) throw new TotpNotConfigured();

  const secret = generateTotpSecret();
  await prisma.user.update({
    where: { id: userId },
    // enabledAt stays null: this is not in force until a code proves it works.
    data: { totpSecret: encryptField(secret), totpEnabledAt: null },
  });

  const uri = otpauthUri(secret, accountLabel);
  return { secret, otpauthUri: uri, qrDataUrl: await QRCode.toDataURL(uri) };
}

/**
 * Step two: prove the authenticator works, then switch it on.
 *
 * Returns the recovery codes, which are shown once and never again — they are
 * stored only as hashes, so there is nothing to show a second time.
 */
export async function confirmEnrolment(
  userId: string,
  code: string,
): Promise<{ ok: true; recoveryCodes: string[] } | { ok: false; reason: string }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { totpSecret: true, totpEnabledAt: true },
  });
  if (!user?.totpSecret) return { ok: false, reason: 'Start the setup again — there is no pending secret.' };
  if (user.totpEnabledAt) return { ok: false, reason: 'Two-factor authentication is already on for this account.' };

  let secret: string;
  try {
    secret = decryptField(user.totpSecret);
  } catch {
    return { ok: false, reason: 'The stored secret could not be read. Start the setup again.' };
  }

  if (!verifyTotp(secret, code).valid) {
    return { ok: false, reason: 'That code is not right. Check your authenticator and try the current code.' };
  }

  const codes = generateRecoveryCodes();
  await prisma.$transaction([
    // Any codes from an earlier attempt are retired, so an abandoned enrolment
    // never leaves a usable code behind.
    prisma.totpRecoveryCode.deleteMany({ where: { userId } }),
    prisma.totpRecoveryCode.createMany({
      data: codes.map(c => ({ userId, codeHash: hashRecoveryCode(c) })),
    }),
    prisma.user.update({ where: { id: userId }, data: { totpEnabledAt: new Date() } }),
  ]);

  return { ok: true, recoveryCodes: codes };
}

/** Turn it off, and retire every recovery code with it. */
export async function disableTotp(userId: string): Promise<void> {
  await prisma.$transaction([
    prisma.totpRecoveryCode.deleteMany({ where: { userId } }),
    prisma.user.update({ where: { id: userId }, data: { totpSecret: null, totpEnabledAt: null } }),
  ]);
}

/**
 * Check a submitted second factor at sign-in: either a TOTP code or a recovery
 * code. A recovery code is burned on use.
 *
 * Returns what was used, so the audit log can say "signed in with a recovery
 * code" — which is worth noticing, because it usually means a lost phone, and
 * occasionally means something worse.
 */
export async function consumeSecondFactor(
  userId: string,
  submitted: string,
): Promise<{ ok: boolean; usedRecoveryCode?: boolean; remainingRecoveryCodes?: number }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { totpSecret: true, totpEnabledAt: true },
  });
  if (!user?.totpEnabledAt || !user.totpSecret) return { ok: false };

  const raw = (submitted ?? '').trim();

  // A 6-digit string is a TOTP code; anything else is treated as a recovery code.
  if (/^\d{6}$/.test(raw.replace(/\s/g, ''))) {
    try {
      if (verifyTotp(decryptField(user.totpSecret), raw).valid) return { ok: true };
    } catch (err: any) {
      logger.error('[TOTP] stored secret could not be read at sign-in', {
        userId, detail: String(err?.message ?? err),
      });
      return { ok: false };
    }
    return { ok: false };
  }

  const hash = hashRecoveryCode(raw);
  if (!normalizeRecoveryCode(raw)) return { ok: false };

  // Conditional update, so two simultaneous uses of one code cannot both win.
  const burned = await prisma.totpRecoveryCode.updateMany({
    where: { userId, codeHash: hash, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (burned.count === 0) return { ok: false };

  const remaining = await prisma.totpRecoveryCode.count({ where: { userId, usedAt: null } });
  return { ok: true, usedRecoveryCode: true, remainingRecoveryCodes: remaining };
}

export async function totpStatus(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { totpEnabledAt: true, totpSecret: true },
  });
  const remaining = user?.totpEnabledAt
    ? await prisma.totpRecoveryCode.count({ where: { userId, usedAt: null } })
    : 0;
  return {
    enabled: !!user?.totpEnabledAt,
    enabledAt: user?.totpEnabledAt ?? null,
    pendingSetup: !!user?.totpSecret && !user?.totpEnabledAt,
    remainingRecoveryCodes: remaining,
    encryptionConfigured: isEncryptionConfigured(),
  };
}
