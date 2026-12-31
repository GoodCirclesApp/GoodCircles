import { Prisma, Transaction } from '@prisma/client';
import { logger } from '../utils/logger';
import { LocalDollarGraphService } from './localDollarGraphService';
import { TaxReportingService } from './taxReportingService';
import { CdfiPackagingService } from './cdfiPackagingService';
import { DonationReceiptService } from './donationReceiptService';
import { DonorMilestoneService } from './donorMilestoneService';
import { CrmWebhookService } from './crmWebhookService';

/**
 * Everything that follows from a sale being PAID.
 *
 * These used to run when the shopper was sent to the payment page. Anyone who
 * changed their mind there still raised a community project's total, a merchant's
 * reported sales, and the local dollar record, for money nobody had paid.
 *
 * Call applySettlement once, inside the database transaction that marks the sale
 * COMPLETED, and only when that call is the one that marked it. A repeated
 * payment notice then changes nothing.
 */
export async function applySettlement(tx: Prisma.TransactionClient, sale: Transaction): Promise<void> {
  // The shopper gave up their 10% and paid full price: the project receives it.
  if (sale.discountWaived && sale.waivedToInitiativeId) {
    await tx.communityInitiative.update({
      where: { id: sale.waivedToInitiativeId },
      data: { currentFunding: { increment: sale.discountAmount } },
    });
  } else if (sale.discountWaived && sale.waivedToFundId) {
    await tx.fundContribution.create({
      data: { userId: sale.neighborId, fundId: sale.waivedToFundId, amount: sale.discountAmount, source: 'waived_discount' },
    });
    await tx.communityFund.update({
      where: { id: sale.waivedToFundId },
      data: { totalCapital: { increment: sale.discountAmount } },
    });
  }

  // One merchant buying from another used to be recorded here as a debt between
  // them. Every sale is paid by card before it reaches this point, so there is no
  // debt, and recording one told both sides money was owed that had been paid.
}

/** Record-keeping after the sale is committed. Never allowed to disturb the sale. */
export async function recordSettlement(sale: Pick<Transaction, 'id' | 'merchantId' | 'grossAmount' | 'neighborId' | 'nonprofitId' | 'nonprofitShare'>): Promise<void> {
  const attempt = async (what: string, work: () => Promise<unknown>) => {
    try { await work(); } catch (err: any) {
      logger.error(`[Settlement] ${what} failed`, { transactionId: sale.id, detail: err?.message ?? String(err) });
    }
  };
  await attempt('local dollar record', () => LocalDollarGraphService.writeEdges([sale.id], 'settlement'));
  await attempt('tax reporting total', () => TaxReportingService.trackTransaction(sale.merchantId, Number(sale.grossAmount)));
  await attempt('lending milestone check', () => CdfiPackagingService.evaluateMerchantForPackaging(sale.merchantId));
  // These three used to run only for wallet sales, which no longer exist, so a
  // card sale produced no receipt record, no milestone and no notice to the
  // nonprofit's own system.
  await attempt('donation receipt', () => DonationReceiptService.createForTransaction(sale.id));
  await attempt('donor milestone', () => DonorMilestoneService.checkAndFire(sale.neighborId, sale.nonprofitId));
  await attempt('nonprofit CRM notice', () => CrmWebhookService.fire(sale.nonprofitId, 'donation.received', {
    transactionId: sale.id, neighborId: sale.neighborId, donationAmount: Number(sale.nonprofitShare),
  }));
}
