import { Prisma } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

/**
 * The platform's own money, and nobody else's.
 *
 * This used to live in WalletService, beside the custodial member wallets.
 * Those are gone -- holding a member balance and letting them cash it out is
 * stored value, which is what money-transmitter licensing exists to govern, and
 * Good Circles is not going to need that licence to run a marketplace. The
 * platform treasury is a different thing entirely: it is the platform's own 1%,
 * recorded against the platform's own account, with no member balance anywhere
 * in it. So it stays, on its own, with its own name.
 *
 * PlatformAccount and PlatformLedgerEntry are the only tables involved. Wallet,
 * LedgerEntry and WalletTopUp are no longer written by anything.
 */
const PLATFORM_TREASURY_ID = 'gc-platform-treasury';

export class TreasuryService {
  /** Credits the platform treasury singleton and records a ledger entry. */
  static async creditPlatformTreasury(
    amount: Decimal,
    entryType: 'PLATFORM_FEE' | 'CONVERSION_FEE',
    description: string,
    transactionId: string | null,
    client: Prisma.TransactionClient
  ) {
    const account = await client.platformAccount.upsert({
      where: { id: PLATFORM_TREASURY_ID },
      create: { id: PLATFORM_TREASURY_ID, balance: amount, totalRevenue: amount },
      update: {
        balance: { increment: amount },
        totalRevenue: { increment: amount },
      },
    });
    // account.balance IS the post-upsert value (Prisma returns the updated row).
    // Do NOT add amount again -- that would double-count.
    const balanceAfter = account.balance;
    await client.platformLedgerEntry.create({
      data: {
        accountId: PLATFORM_TREASURY_ID,
        entryType,
        amount,
        balanceAfter,
        transactionId: transactionId ?? undefined,
        description,
      },
    });
    return account;
  }
}
