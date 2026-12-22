import { Request, Response } from 'express';
import { BenefitService } from '../services/benefitService';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/authMiddleware';

/**
 * These routes used to take merchantId from the request body or the URL with
 * only authenticateToken in front, so any signed-in member could enrol any
 * merchant in a benefit plan, or read any merchant's enrollments. The merchant
 * is now resolved from the token instead. merchantController.enrollInBenefit
 * already did it this way; these were the ones that did not.
 */
async function callerMerchantId(req: AuthRequest, res: Response): Promise<string | null> {
  const own = await prisma.merchant.findUnique({ where: { userId: req.user!.id }, select: { id: true } });
  if (!own) {
    res.status(403).json({ error: 'This account is not a merchant.' });
    return null;
  }
  return own.id;
}

export const getPrograms = async (req: Request, res: Response) => {
  try {
    const programs = await BenefitService.getPrograms();
    res.json(programs);
  } catch (err: any) {
    res.status(403).json({ error: err.message });
  }
};

export const enroll = async (req: AuthRequest, res: Response) => {
  const { id } = req.params as { id: string };
  const merchantId = await callerMerchantId(req, res);
  if (!merchantId) return;
  try {
    const enrollment = await BenefitService.enroll(merchantId, id);
    res.json(enrollment);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
};

export const getMerchantBenefits = async (req: AuthRequest, res: Response) => {
  const requested = (req.params as { merchantId: string }).merchantId;
  const isStaff = req.user?.role === 'PLATFORM' || req.user?.role === 'PLATFORM_VIEWER';
  const merchantId = isStaff ? requested : await callerMerchantId(req, res);
  if (!merchantId) return;
  try {
    const benefits = await BenefitService.getMerchantEnrollments(merchantId);
    res.json(benefits);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getAdminStats = async (req: Request, res: Response) => {
  try {
    const stats = await BenefitService.getAdminStats();
    res.json(stats);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const getEligibility = async (req: Request, res: Response) => {
  try {
    const eligibility = await BenefitService.checkActivationStatus();
    res.json(eligibility);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};
