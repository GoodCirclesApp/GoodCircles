import { prisma } from '../lib/prisma';
import { createHmac, randomBytes } from 'crypto';
import { requireSecret } from '../utils/secrets';
import { CASH_PAYMENTS_LOCKED, CASH_LOCKED_MESSAGE } from '../../../constants';

// Falls back to JWT_SECRET when QR_HMAC_SECRET is unset, so only JWT_SECRET must be
// confirmed in the production host. requireSecret fails fast in production if neither
// is set.
const QR_SECRET = process.env.QR_HMAC_SECRET
  ? requireSecret('QR_HMAC_SECRET', 'gc-qr-dev-secret')
  : requireSecret('JWT_SECRET', 'gc-qr-dev-secret');
const TOKEN_TTL_MS = 5 * 60 * 1000; // 5 minutes

function signPayload(userId: string, expiresAt: number): string {
  return createHmac('sha256', QR_SECRET)
    .update(`${userId}:${expiresAt}`)
    .digest('hex');
}

/** The code is kept whole, but issues and accepts nothing while cash is locked. */
function assertCashUnlocked(): void {
  if (!CASH_PAYMENTS_LOCKED) return;
  const err: any = new Error(CASH_LOCKED_MESSAGE);
  err.statusCode = 503;
  err.code = 'CASH_LOCKED';
  throw err;
}

export class QrCheckoutService {
  // Generate a short-lived QR token for the consumer.
  // Returns the raw token string (encode as QR on the frontend).
  static async generateToken(userId: string): Promise<{ token: string; expiresAt: Date }> {
    assertCashUnlocked();
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);
    const nonce = randomBytes(8).toString('hex');
    const sig = signPayload(userId, expiresAt.getTime());
    const tokenHash = `${nonce}.${sig}`;

    await prisma.qrCheckoutToken.create({
      data: { userId, tokenHash, expiresAt },
    });

    // Token format: base64(userId:nonce:sig) — easy to decode on merchant scanner
    const raw = Buffer.from(`${userId}:${nonce}:${sig}`).toString('base64url');
    return { token: raw, expiresAt };
  }

  // Validate and consume a QR token. Returns the userId on success.
  static async consumeToken(rawToken: string): Promise<string> {
    assertCashUnlocked();
    let decoded: string;
    try {
      decoded = Buffer.from(rawToken, 'base64url').toString('utf8');
    } catch {
      throw new Error('Invalid QR token format');
    }

    const parts = decoded.split(':');
    if (parts.length !== 3) throw new Error('Invalid QR token format');
    const [userId, nonce, sig] = parts;

    const record = await prisma.qrCheckoutToken.findUnique({
      where: { tokenHash: `${nonce}.${sig}` },
    });

    if (!record) throw new Error('QR token not found or already used');
    if (record.usedAt) throw new Error('QR token has already been used');
    if (new Date() > record.expiresAt) throw new Error('QR token has expired');
    if (record.userId !== userId) throw new Error('QR token user mismatch');

    await prisma.qrCheckoutToken.update({
      where: { id: record.id },
      data: { usedAt: new Date() },
    });

    return userId;
  }
}
