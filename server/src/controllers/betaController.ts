import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { z } from 'zod';
import { generateTokens } from '../utils/tokenUtils';
import { AuthRequest } from '../middleware/authMiddleware';
import { FeatureFlagService } from '../services/featureFlagService';
import { decideNonprofitVerification } from '../services/nonprofitVerificationService';

// ─── Beta Registration: REMOVED ──────────────────────────────────────
// This handler used to auto-verify merchants and nonprofits and credit every
// new account with a $5,000 wallet balance. The signup UI posted here, so the
// IRS verification the product claims was never applied to real signups, and
// anyone who registered received $5,000 of spendable balance.
//
// Registration now goes through authController.register for every role, which
// checks nonprofits against the IRS Exempt Organizations file via
// decideNonprofitVerification, leaves merchants unverified until an admin
// approves them, and creates no balance. Wallets are created on demand at zero
// by walletService.
//
// Do not reintroduce a parallel registration path. Two handlers with different
// rules is what caused this.

// ─── Admin: Reset Beta Transactions ──────────────────────────────────
// Clears all transactions, zeroes wallets, clears netting history.
// Does NOT delete user accounts, listings, or nonprofits.
export const resetBetaTransactions = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Admin access required' });
  }

  try {
    const counts = await prisma.$transaction(async (tx) => {
      // 1. Clear credit ledger
      const credits = await tx.creditLedger.deleteMany();
      // 2. Clear credit transfers
      const transfers = await tx.creditTransfer.deleteMany();
      // 3. Clear ledger entries
      const ledger = await tx.ledgerEntry.deleteMany();
      // 4. Clear merchant obligations
      const obligations = await tx.merchantObligation.deleteMany();
      // 5. Clear netting batches
      const batches = await tx.nettingBatch.deleteMany();
      // 6. Clear netting activation records
      const activations = await tx.nettingActivation.deleteMany();
      // 7. Clear fund contributions and returns
      const fundReturns = await tx.fundReturn.deleteMany();
      const fundRepayments = await tx.fundRepayment.deleteMany();
      const fundDeployments = await tx.fundDeployment.deleteMany();
      const fundContributions = await tx.fundContribution.deleteMany();
      // 8. Clear referral payouts (keep referral links)
      const payouts = await tx.referralBonusPayout.deleteMany();
      // 9. Clear bookings and reminders
      const reminders = await tx.bookingReminder.deleteMany();
      const bookings = await tx.booking.deleteMany();
      // 10. Clear transactions
      const transactions = await tx.transaction.deleteMany();

      // Steps 11 and 12 used to zero every custodial wallet and write DEBIT
      // ledger entries so the ledger reconciled against the balances it
      // described. Custodial wallets were removed on 22 December 2026: there
      // are no balances to zero. Legacy ledger rows are still cleared above
      // along with the rest of the test data.

      // 13. Reset community initiative funding
      await tx.communityInitiative.updateMany({
        data: { currentFunding: 0 },
      });

      // 14. Reset community fund capital
      await tx.communityFund.updateMany({
        data: { totalCapital: 0, deployedCapital: 0 },
      });

      return {
        transactionsCleared: transactions.count,
        bookingsCleared: bookings.count,
        ledgerEntriesCleared: ledger.count,
        creditsCleared: credits.count,
        nettingBatchesCleared: batches.count,
        obligationsCleared: obligations.count,
      };
    });

    res.json({
      message: 'Test data reset complete. Accounts and listings preserved.',
      ...counts,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

// ─── Feature Flags Endpoints ──────────────────────────────────────────
export const getFeatureFlags = async (req: Request, res: Response) => {
  res.json(FeatureFlagService.getAll());
};

export const updateFeatureFlag = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  const { flag, value } = req.body;
  if (typeof flag !== 'string' || typeof value !== 'boolean') {
    return res.status(400).json({ error: 'flag (string) and value (boolean) required' });
  }
  FeatureFlagService.setFlag(flag as any, value);
  res.json({ message: `Flag "${flag}" set to ${value}`, flags: FeatureFlagService.getAll() });
};

export const activatePhase3 = async (req: AuthRequest, res: Response) => {
  if (!req.user || req.user.role !== 'PLATFORM') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  FeatureFlagService.activatePhase3();
  res.json({ message: 'Phase 3 features activated', flags: FeatureFlagService.getAll() });
};
