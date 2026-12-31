import { Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import { prisma } from '../lib/prisma';

export const getFeed = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const limit = Math.min(parseInt(req.query.limit as string) || 30, 100);

    const transactions = await prisma.transaction.findMany({
      where: { status: 'COMPLETED' },
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: {
        merchant: { select: { businessName: true, physicalCity: true, physicalState: true } },
        nonprofit: { select: { orgName: true } },
        productService: { select: { name: true, category: true } },
      },
    });

    const feed = transactions.map(tx => {
      // Never a name. Every signed-in member sees this feed, and the only consent
      // on file covers sharing a name with a nonprofit, not telling the town what
      // somebody bought and what they paid.
      const neighborLabel = 'A neighbor';
      const location = tx.merchant.physicalCity
        ? `${tx.merchant.physicalCity}${tx.merchant.physicalState ? ', ' + tx.merchant.physicalState : ''}`
        : null;

      return {
        id: tx.id,
        type: 'PURCHASE',
        neighborLabel,
        merchantName: tx.merchant.businessName,
        productName: tx.productService.name,
        category: tx.productService.category,
        grossAmount: Number(tx.grossAmount),
        nonprofitShare: Number(tx.nonprofitShare),
        nonprofitName: tx.nonprofit.orgName,
        location,
        createdAt: tx.createdAt,
      };
    });

    res.json(feed);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};
