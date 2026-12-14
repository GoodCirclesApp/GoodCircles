import { Request, Response } from 'express';
import { logger } from '../utils/logger';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { z } from 'zod';
import { generateTokens, verifyRefreshToken } from '../utils/tokenUtils';
import { AuthRequest } from '../middleware/authMiddleware';
import { IrsVerificationService } from '../services/irsVerificationService';
import { decideNonprofitVerification } from '../services/nonprofitVerificationService';
import { sendMerchantWelcomeEmail, sendNonprofitWelcomeEmail } from '../services/emailService';

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  role: z.enum(['NEIGHBOR', 'MERCHANT', 'NONPROFIT', 'CDFI', 'MUNICIPAL']),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  // Merchant specific
  businessName: z.string().optional(),
  businessType: z.enum(['GOODS', 'SERVICES', 'BOTH']).optional(),
  taxId: z.string().optional(),
  // Nonprofit specific
  orgName: z.string().optional(),
  ein: z.string().optional(),
  missionStatement: z.string().optional(),
  referralCode: z.string().optional(),
  // Religious entities: self-elected, because no registry can confirm them.
  isReligiousOrganization: z.boolean().optional(),
  groupExemptionNumber: z.string().trim().max(32).optional(),
  parentOrganizationEin: z.string().trim().max(32).optional(),
  // CDFI specific
  cdfiOrgName: z.string().optional(),
  cdfiCertificationNumber: z.string().optional(),
  lendingRegions: z.array(z.string()).optional(),
  // Waitlist invite code — bypasses launch gates. It grants nothing on its own:
  // it is validated, must be unredeemed, and is marked redeemed.
  inviteCode: z.string().optional(),
  // Neighbor specific
  electedNonprofitId: z.string().optional(),
  // Terms/Privacy acceptance recorded at signup (consent record).
  acceptedTermsVersion: z.string().optional(),
});

export const register = async (req: Request, res: Response) => {
  try {
    const data = registerSchema.parse(req.body);
    const passwordHash = await bcrypt.hash(data.password, 12);

    // Validate invite code if provided
    let waitlistEntry: { id: string; role: string; redeemedAt: Date | null } | null = null;
    if (data.inviteCode) {
      waitlistEntry = await prisma.waitlistEntry.findUnique({
        where: { inviteCode: data.inviteCode },
        select: { id: true, role: true, redeemedAt: true },
      });
      if (!waitlistEntry) {
        return res.status(400).json({ error: 'Invalid invite code.' });
      }
      if (waitlistEntry.redeemedAt) {
        return res.status(400).json({ error: 'This invite code has already been used.' });
      }
    }

    // ── Verification gate for nonprofit registrations ──────────────────────
    //
    // Non-religious organizations are unchanged: found in the IRS Exempt
    // Organizations file and not revoked means verified immediately; revoked is
    // rejected; absent means an admin override is needed.
    //
    // Religious entities cannot be held to that standard, because the registries
    // are structurally blind to them. A church is automatically tax exempt under
    // IRC 508(c)(1)(A) and need not file Form 1023, so most never appear in the
    // EO file at all; Mississippi exempts bona fide religious organizations from
    // Secretary of State charity registration, so they are missing from the state
    // register too. Neither absence says anything bad about the organization.
    //
    // Two further consequences handled below. The IRS notes that some genuine
    // churches appear on the Auto-Revocation list because IRS records classify
    // them as a non-church type that DID have a filing requirement — so a flat
    // rejection would turn away a legitimate congregation on a filing-code
    // artefact. And a denomination's group exemption gives us a fast path,
    // because the PARENT body generally is in the EO file.
    // One decision function, shared with every other registration path, so the
    // IRS check cannot silently differ between handlers again.
    const isReligious = data.role === 'NONPROFIT' && data.isReligiousOrganization === true;
    let irsVerified = false;
    let irsNote: string | undefined;

    if (data.role === 'NONPROFIT') {
      const decision = await decideNonprofitVerification({
        ein: data.ein,
        orgName: data.orgName,
        isReligiousOrganization: data.isReligiousOrganization,
        groupExemptionNumber: data.groupExemptionNumber,
      });
      if (decision.refused) {
        return res.status(400).json({ error: decision.refusalMessage });
      }
      irsVerified = decision.verified;
      irsNote = decision.note;
    }

    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: data.email,
          passwordHash,
          role: data.role,
          firstName: data.firstName,
          lastName: data.lastName,
          ...(data.acceptedTermsVersion
            ? { acceptedTermsVersion: data.acceptedTermsVersion, termsAcceptedAt: new Date() }
            : {}),
          ...(data.role === 'NEIGHBOR' && data.electedNonprofitId
            ? { electedNonprofitId: data.electedNonprofitId }
            : {}),
        },
      });

      if (data.role === 'MERCHANT') {
        if (!data.businessName || !data.businessType) {
          throw new Error('Business name and type are required for merchants');
        }
        const merchant = await tx.merchant.create({
          data: {
            userId: user.id,
            businessName: data.businessName,
            businessType: data.businessType,
            taxId: data.taxId,
          },
        });

        if (data.referralCode) {
          const nonprofit = await tx.nonprofit.findUnique({
            where: { referralCode: data.referralCode }
          });

          if (nonprofit) {
            await tx.merchantReferral.create({
              data: {
                referringNonprofitId: nonprofit.id,
                merchantId: merchant.id,
                referralCodeUsed: data.referralCode
              }
            });
          }
        }
      } else if (data.role === 'NONPROFIT') {
        if (!data.orgName || !data.ein) {
          throw new Error('Organization name and EIN are required for nonprofits');
        }
        await tx.nonprofit.create({
          data: {
            userId: user.id,
            orgName: data.orgName,
            ein: data.ein,
            missionStatement: data.missionStatement,
            isVerified: irsVerified,
            verifiedAt: irsVerified ? new Date() : null,
            isReligiousOrganization: isReligious,
            groupExemptionNumber: data.groupExemptionNumber?.trim() || null,
            parentOrganizationEin: data.parentOrganizationEin?.trim() || null,
          },
        });
      } else if (data.role === 'CDFI') {
        if (!data.cdfiOrgName || !data.cdfiCertificationNumber) {
          throw new Error('CDFI organization name and certification number are required');
        }
        await tx.cDFIPartner.create({
          data: {
            userId: user.id,
            orgName: data.cdfiOrgName,
            cdfiCertificationNumber: data.cdfiCertificationNumber,
            lendingRegions: JSON.stringify(data.lendingRegions || []),
            partnershipStatus: 'applied',
          },
        });
      }

      // Mark waitlist invite code as redeemed
      if (waitlistEntry) {
        await tx.waitlistEntry.update({
          where: { id: waitlistEntry.id },
          data:  { redeemedAt: new Date(), redeemedUserId: user.id },
        });
      }

      return user;
    });

    // Send welcome email based on role
    if (data.role === 'MERCHANT' && data.businessName) {
      sendMerchantWelcomeEmail({
        merchantEmail: result.email,
        businessName: data.businessName
      }).catch(err => {
        console.error('[Auth] Failed to send merchant welcome email:', err);
        // Don't throw - email failure shouldn't block signup
      });
    } else if (data.role === 'NONPROFIT' && data.orgName) {
      sendNonprofitWelcomeEmail({
        nonprofitEmail: result.email,
        orgName: data.orgName
      }).catch(err => {
        console.error('[Auth] Failed to send nonprofit welcome email:', err);
        // Don't throw - email failure shouldn't block signup
      });
    }

    const tokens = generateTokens(result);
    const response: Record<string, any> = {
      user: { id: result.id, email: result.email, role: result.role },
      token: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
    if (data.role === 'NONPROFIT') {
      response.irsVerified = irsVerified;
      response.irsNote = irsVerified
        ? irsNote
        : 'Your EIN could not be automatically verified against IRS records. Your account is pending admin review before your organization appears in the platform. Contact admin@goodcircles.org to expedite.';
    }
    res.json(response);
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      return res.status(400).json({ error: err.issues });
    }
    if (err.code === 'P2002') {
      return res.status(400).json({ error: 'Email already exists' });
    }
    res.status(500).json({ error: err.message });
  }
};

export const login = async (req: Request, res: Response) => {
  const { email, password } = req.body;

  try {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const tokens = generateTokens(user);
    res.json({ user: { id: user.id, email: user.email, role: user.role }, token: tokens.accessToken, refreshToken: tokens.refreshToken });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

export const refresh = async (req: Request, res: Response) => {
  const { refreshToken } = req.body;

  if (!refreshToken) {
    return res.status(401).json({ error: 'Refresh token required' });
  }

  try {
    const decoded = verifyRefreshToken(refreshToken) as any;
    const user = await prisma.user.findUnique({ where: { id: decoded.sub } });

    if (!user) {
      return res.status(401).json({ error: 'User not found' });
    }

    // Reject a token minted before the password last changed.
    //
    // Refresh tokens are stateless and nothing revokes them, so without this a
    // session opened before a password change keeps working for the token's
    // full 7 days. That defeats the feature for the person most likely to use
    // it — someone who believes another person has access.
    //
    // `iat` is in seconds; a token issued in the same second as the change is
    // treated as valid, which is the user's own new session.
    if (user.passwordChangedAt && typeof decoded.iat === 'number') {
      const issuedAtMs = decoded.iat * 1000;
      if (issuedAtMs < user.passwordChangedAt.getTime() - 1000) {
        logger.info('[Auth] refresh refused — token predates the password change', {
          userId: user.id,
        });
        return res.status(401).json({
          error: 'Your password was changed. Please sign in again.',
        });
      }
    }

    const tokens = generateTokens(user);
    res.json(tokens);
  } catch (err) {
    res.status(403).json({ error: 'Invalid refresh token' });
  }
};

export const getProfile = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      include: {
        wallet: true,
        merchant: true,
        nonprofit: true,
        electedNonprofit: true,
        cdfiPartner: true,
      }
    });
    if (!user) return res.status(404).json({ error: 'User not found' });
    
    const { passwordHash, ...safeUser } = user;
    res.json(safeUser);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

const updateProfileSchema = z.object({
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
  discountMode: z.enum(['PRICE_REDUCTION', 'PLATFORM_CREDITS']).optional(),
});

export const updateProfile = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const data = updateProfileSchema.parse(req.body);
    const user = await prisma.user.update({
      where: { id: req.user.id },
      data,
      include: {
        wallet: true,
        merchant: true,
        nonprofit: true,
        electedNonprofit: true,
      }
    });

    const { passwordHash, ...safeUser } = user;
    res.json(safeUser);
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    res.status(500).json({ error: err.message });
  }
};
