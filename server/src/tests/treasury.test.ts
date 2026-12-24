import { describe, it, expect, beforeEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { TreasuryService } from '../services/treasuryService';

/**
 * The platform's own 1%, recorded in the platform's own ledger.
 *
 * creditPlatformTreasury had NO CALLERS between 22 and 24 December 2026:
 * removing the custodial wallet took out both of the paths that used to call
 * it, and it was lifted into its own file without being re-wired to card
 * settlement. PlatformAccount and PlatformLedgerEntry were therefore written by
 * nothing. It is now called when a transaction is promoted to COMPLETED, inside
 * that same database transaction, and these tests pin the arithmetic that a
 * ledger has to get right.
 */
const prisma = new PrismaClient();
const TREASURY_ID = 'gc-platform-treasury';

describe('TreasuryService.creditPlatformTreasury', () => {
  beforeEach(async () => {
    await prisma.platformLedgerEntry.deleteMany();
    await prisma.platformAccount.deleteMany();
  });

  it('creates the treasury on the first credit and records the entry', async () => {
    await TreasuryService.creditPlatformTreasury(
      new Decimal('7.50'), 'PLATFORM_FEE', 'first sale', null, prisma as any,
    );

    const account = await prisma.platformAccount.findUniqueOrThrow({ where: { id: TREASURY_ID } });
    expect(account.balance.toString()).toBe('7.5');
    expect(account.totalRevenue.toString()).toBe('7.5');

    const entries = await prisma.platformLedgerEntry.findMany();
    expect(entries).toHaveLength(1);
    expect(entries[0].amount.toString()).toBe('7.5');
    expect(entries[0].entryType).toBe('PLATFORM_FEE');
  });

  /**
   * The balance written on each entry must be the balance AFTER that credit.
   * The service reads it from the upsert's return value; adding the amount to
   * that again would double-count, which is the mistake its comment warns about.
   */
  it('stamps each entry with the running balance, without double-counting', async () => {
    await TreasuryService.creditPlatformTreasury(
      new Decimal('7.50'), 'PLATFORM_FEE', 'sale one', null, prisma as any,
    );
    await TreasuryService.creditPlatformTreasury(
      new Decimal('2.50'), 'PLATFORM_FEE', 'sale two', null, prisma as any,
    );

    const account = await prisma.platformAccount.findUniqueOrThrow({ where: { id: TREASURY_ID } });
    expect(account.balance.toString()).toBe('10');

    const entries = await prisma.platformLedgerEntry.findMany({ orderBy: { createdAt: 'asc' } });
    expect(entries.map(e => e.balanceAfter.toString())).toEqual(['7.5', '10']);
  });

  it('accumulates rather than replacing, across many credits', async () => {
    for (let i = 0; i < 5; i++) {
      await TreasuryService.creditPlatformTreasury(
        new Decimal('1.11'), 'PLATFORM_FEE', `sale ${i}`, null, prisma as any,
      );
    }

    const account = await prisma.platformAccount.findUniqueOrThrow({ where: { id: TREASURY_ID } });
    expect(account.balance.toString()).toBe('5.55');
    expect(await prisma.platformLedgerEntry.count()).toBe(5);
  });

  it('keeps the two entry types apart on one account', async () => {
    await TreasuryService.creditPlatformTreasury(
      new Decimal('5'), 'PLATFORM_FEE', 'fee', null, prisma as any,
    );
    await TreasuryService.creditPlatformTreasury(
      new Decimal('3'), 'CONVERSION_FEE', 'conversion', null, prisma as any,
    );

    const account = await prisma.platformAccount.findUniqueOrThrow({ where: { id: TREASURY_ID } });
    expect(account.balance.toString()).toBe('8');
    const types = (await prisma.platformLedgerEntry.findMany()).map(e => e.entryType).sort();
    expect(types).toEqual(['CONVERSION_FEE', 'PLATFORM_FEE']);
  });
});
