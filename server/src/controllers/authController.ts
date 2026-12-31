import { sendReviewNeededEmail } from '../services/emailService';
import { Request, Response } from 'express';
import { logger } from '../utils/logger';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { z } from 'zod';
import { generateTokens, verifyRefreshToken, isPlatformRole, SessionExpired } from '../utils/tokenUtils';
import { setRefreshCookie, clearRefreshCookie, readRefreshCookie } from '../utils/refreshCookie';
import { AuthRequest } from '../middleware/authMiddleware';
import { IrsVerificationService } from '../services/irsVerificationService';
import { ReferralService } from '../services/referralService';
import { decideNonprofitVerification } from '../services/nonprofitVerificationService';
import { sendMerchantWelcomeEmail, sendNonprofitWelcomeEmail } from '../services/emailService';
import { sendVerification } from '../services/emailVerificationService';
import { sendWelcomeEmail } from '../services/waitlistEmailService';
import { recordAuthEvent } from '../services/authEventService';
import { encryptFieldIfNeeded } from '../utils/fieldEncryption';
import { consumeSecondFactor } from '../services/totpService';

/**
 * A bcrypt hash of a value nobody can present. The user-miss path compares
 * against it so a login for an address with no account spends the same work as
 * one with a wrong password. Without it the miss returns measurably sooner,
 * which is an enumeration oracle that identical response text does not close.
 */
const NO_SUCH_USER_HASH = bcrypt.hashSync('no-account-can-ever-match-this-value', 12);

/** Per-account throttle, on top of the per-IP limiter in server.ts. */
const MAX_FAILED_ATTEMPTS = 10;
const LOCK_DURATION_MS = 15 * 60 * 1000;

/** Addresses are stored and looked up lowercased; see the 20261216010000 migration. */
function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** A refusal the applicant can act on. */
const refuse = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

const registerSchema = z.object({
  email: z.string().trim().email(),
  // Registration accepted 8 while password reset demanded 10, so a member who
  // signed up with 8 or 9 characters was refused their own password when
  // resetting it. Raised rather than lowered: the reset rule is the stricter
  // one and only four accounts exist.
  password: z.string().min(10),
  role: z.enum(['NEIGHBOR', 'MERCHANT', 'NONPROFIT', 'CDFI', 'MUNICIPAL']),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  // Merchant specific
  businessName: z.string().optional(),
  businessType: z.enum(['GOODS', 'SERVICES', 'BOTH']).optional(),
  taxId: z.string().optional(),
  // Merchant onboarding REQUIRES all of these to advance past its step 2, and
  // until now none of them were accepted here or written anywhere: the EIN went
  // blank into every 1099-K row, FFIEC census-tract geocoding bails without a
  // physical address, the Communities leaderboard filters on physicalCity so it
  // stayed permanently empty, and the agreement the merchant is told is
  // "legally binding and timestamped" was recorded nowhere at all.
  physicalAddress: z.string().trim().max(200).optional(),
  // Required for merchants: Mississippi sources sales tax to the seller's
  // location, and Jackson and Tupelo charge above the state rate. A merchant
  // without a city cannot be taxed correctly, and the shortfall is the
  // platform's to pay. Optional for every other role.
  physicalCity: z.string().trim().min(1).max(100).optional(),
  physicalState: z.string().trim().max(50).optional(),
  physicalZip: z.string().trim().max(20).optional(),
  agreementVersion: z.string().trim().max(32).optional(),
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
          email: normaliseEmail(data.email),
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
          throw refuse('Business name and type are required for merchants');
        }
        const merchant = await tx.merchant.create({
          data: {
            userId: user.id,
            businessName: data.businessName,
            businessType: data.businessType,
            // A merchant's tax identifier is an EIN for an incorporated
            // business and, for a sole proprietor, their Social Security
            // number. Encrypted at rest with AES-256-GCM; read back only by
            // the tax and CDFI exports that genuinely need the cleartext.
            taxId: encryptFieldIfNeeded(data.taxId),
            physicalAddress: data.physicalAddress,
            physicalCity: data.physicalCity,
            physicalState: data.physicalState,
            physicalZip: data.physicalZip,
            // Stamped from the server clock rather than the client's, since the
            // whole point of the acceptance record is that it is trustworthy.
            ...(data.agreementVersion
              ? { agreementVersion: data.agreementVersion, agreementAcceptedAt: new Date() }
              : {}),
          },
        });

        if (data.referralCode) {
          /**
           * This was `if (nonprofit) { create }` with no else. A code that
           * matched nothing -- a typo, or the database id the share link used
           * to hand out -- was discarded without a word: the merchant's signup
           * succeeded, the nonprofit who recruited them was credited nothing,
           * and neither party was ever told. Nothing can attach a referral
           * after the fact (linkMerchant is not routed), so the credit was
           * gone for good.
           *
           * Now an unmatched code fails the registration with a message naming
           * the field, which is recoverable in the moment: the merchant fixes
           * the typo, or clears the field and signs up without one.
           */
          const referralCode = ReferralService.normalizeCode(data.referralCode);
          const nonprofit = await tx.nonprofit.findUnique({
            where: { referralCode }
          });

          if (!nonprofit) {
            throw refuse(
              'That referral code was not recognized. Check it with the organization that gave it to you, or clear the field to continue without one.'
            );
          }

          await tx.merchantReferral.create({
            data: {
              referringNonprofitId: nonprofit.id,
              merchantId: merchant.id,
              referralCodeUsed: referralCode
            }
          });
        }
      } else if (data.role === 'NONPROFIT') {
        if (!data.orgName || !data.ein) {
          throw refuse('Organization name and EIN are required for nonprofits');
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
          throw refuse('CDFI organization name and certification number are required');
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

    // Confirmation link. Fire-and-forget on purpose: a mail failure must not
    // fail the registration, and the member is already signed in by the response
    // below. Nothing is gated on confirmation yet, so an unsent link costs the
    // member nothing today beyond an unconfirmed flag.
    // The welcome email. Fire-and-forget beside the confirmation for the same
    // reason: a mail failure must not fail a registration that has succeeded.
    if (process.env.APP_URL) {
      sendWelcomeEmail({
        email: data.email,
        role: data.role,
        firstName: data.firstName,
        appUrl: process.env.APP_URL,
      }).catch((err) => {
        logger.error('[Auth] failed to send the welcome email', {
          requestId: (req as any).id,
          userId: result.id,
          detail: err?.stack ?? String(err?.message ?? err),
        });
      });
    }

    sendVerification(result.id).catch((err) => {
      logger.error('[Auth] failed to send the confirmation email', {
        userId: result.id,
        detail: String(err?.message ?? err),
      });
    });

    // Someone has to approve them, and should not have to keep looking.
    if (data.role === 'MERCHANT' || (data.role === 'NONPROFIT' && !irsVerified)) {
      sendReviewNeededEmail(data.role === 'MERCHANT' ? 'merchant' : 'nonprofit', data.businessName ?? data.orgName ?? data.email, data.email)
        .catch((err) => logger.error('[Auth] review alert failed', { userId: result.id, detail: err?.message ?? String(err) }));
    }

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
    setRefreshCookie(res, tokens.refreshToken, tokens.refreshMaxAgeSeconds);
    const response: Record<string, any> = {
      user: (await fullUserForResponse(result.id)) ?? { id: result.id, email: result.email, role: result.role },
      token: tokens.accessToken,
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
      const what = String(err?.meta?.target ?? '');
      return res.status(400).json({
        error: /ein/i.test(what)
          ? 'An organization with this EIN is already registered. If it is yours, please sign in or email support@goodcircles.org.'
          : 'An account with this email already exists. Please sign in instead.',
      });
    }
    // Something the applicant can put right, so they are told what it is. It used
    // to fall through to "something went wrong", with no clue it was the code.
    if (err?.statusCode === 400) return res.status(400).json({ error: err.message });
    // Was res.json({ error: err.message }), which handed the client whatever the
    // database or an upstream threw.
    logger.error('[Auth] registration failed internally', {
      detail: String(err?.message ?? err),
    });
    res.status(500).json({ error: 'Something went wrong creating your account. Please try again.' });
  }
};

/**
 * Sign in.
 *
 * Every failure returns the same 401 and the same body. Three separate things
 * are deliberately indistinguishable from outside: no such address, a wrong
 * password, and a temporarily locked account. Saying "that account is locked"
 * would confirm the address is registered, and a member who really is locked
 * out still has the reset link, which clears the lock.
 *
 * Three defects this closes, beyond the lockout itself:
 *
 * - A miss used to skip bcrypt entirely, so an unknown address answered
 *   measurably faster than a known one with a wrong password. The response text
 *   was identical and the clock was not.
 * - isActive was never checked, here or in the middleware, so the admin portal's
 *   Deactivate button stopped nothing at all: the member kept signing in and
 *   kept refreshing indefinitely.
 * - An internal failure returned err.message to the client.
 */
export const login = async (req: Request, res: Response) => {
  const schema = z.object({
    // .trim() before .email(): the validator rejects a padded address outright,
    // so trimming afterwards is too late and "  me@x.com  " fails to sign in.
    email: z.string().trim().email(),
    password: z.string().min(1),
  });

  let email: string;
  let password: string;
  try {
    const parsed = schema.parse(req.body);
    email = normaliseEmail(parsed.email);
    password = parsed.password;
  } catch {
    // Same answer as a bad password: a malformed body must not be its own signal.
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  try {
    const user = await prisma.user.findUnique({ where: { email } });
    const locked = !!user?.lockedUntil && user.lockedUntil.getTime() > Date.now();

    // Always runs, against a hash nobody can present when there is no user, so
    // the work done is the same whether or not the address exists.
    const passwordMatches = await bcrypt.compare(password, user?.passwordHash ?? NO_SUCH_USER_HASH);

    if (!user || locked || !passwordMatches || !user.isActive) {
      // Only a real account with a genuinely wrong password counts toward the
      // lock. Attempts against a locked account do not extend it, so an attacker
      // cannot hold someone out indefinitely by continuing to guess.
      if (user && !locked && !passwordMatches) {
        const attempts = user.failedLoginAttempts + 1;
        const lockNow = attempts >= MAX_FAILED_ATTEMPTS;
        await prisma.user
          .update({
            where: { id: user.id },
            data: lockNow
              ? { failedLoginAttempts: 0, lockedUntil: new Date(Date.now() + LOCK_DURATION_MS) }
              : { failedLoginAttempts: attempts },
          })
          .catch(() => null);
        if (lockNow) {
          logger.warn('[Auth] account locked after repeated failed sign-ins', {
            userId: user.id,
            minutes: LOCK_DURATION_MS / 60000,
          });
          await recordAuthEvent({
            event: 'ACCOUNT_LOCKED', userId: user.id, email, succeeded: false,
            reason: `${MAX_FAILED_ATTEMPTS} consecutive failed sign-ins`, req,
          });
        }
      }
      if (user && !user.isActive) {
        logger.warn('[Auth] sign-in refused — account is deactivated', { userId: user.id });
      }

      // The caller is told nothing beyond "Invalid credentials" — the reason
      // must never leak which addresses exist. The audit log is internal, so it
      // records what actually happened, which is the point of having one.
      await recordAuthEvent({
        event: !user ? 'SIGN_IN_FAILED' : (locked || !user.isActive) ? 'SIGN_IN_REFUSED' : 'SIGN_IN_FAILED',
        userId: user?.id ?? null,
        email,
        succeeded: false,
        reason: !user ? 'no account for that address'
          : locked ? 'account is locked'
          : !user.isActive ? 'account is deactivated'
          : 'wrong password',
        req,
      });
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // ── Second factor, for accounts that have one ───────────────────────────
    //
    // Checked BEFORE the failed-attempt counter is reset, deliberately. Reset
    // first and a correct password would clear the counter on every attempt,
    // so a six-digit code could be guessed indefinitely without ever tripping
    // the lock. A wrong code has to count toward the same lock a wrong password
    // does, or the second factor is free to brute-force.
    if (user.totpEnabledAt) {
      const submitted = typeof (req.body as any)?.totpCode === 'string'
        ? (req.body as any).totpCode
        : '';

      if (!submitted.trim()) {
        await recordAuthEvent({
          event: 'SIGN_IN_REFUSED', userId: user.id, email, succeeded: false,
          reason: 'password accepted; second factor not supplied', req,
        });
        // Distinct from "Invalid credentials" on purpose: the password was
        // right, so there is nothing left to conceal, and the client needs to
        // know to ask for a code rather than claiming the password was wrong.
        return res.status(401).json({
          error: 'Two-factor code required',
          message: 'Two-factor code required',
          totpRequired: true,
        });
      }

      const factor = await consumeSecondFactor(user.id, submitted);
      if (!factor.ok) {
        const attempts = user.failedLoginAttempts + 1;
        const lockNow = attempts >= MAX_FAILED_ATTEMPTS;
        await prisma.user
          .update({
            where: { id: user.id },
            data: lockNow
              ? { failedLoginAttempts: 0, lockedUntil: new Date(Date.now() + LOCK_DURATION_MS) }
              : { failedLoginAttempts: attempts },
          })
          .catch(() => null);
        await recordAuthEvent({
          event: lockNow ? 'ACCOUNT_LOCKED' : 'SIGN_IN_FAILED',
          userId: user.id, email, succeeded: false,
          reason: lockNow
            ? `${MAX_FAILED_ATTEMPTS} consecutive failures, last one a wrong two-factor code`
            : 'wrong two-factor code',
          req,
        });
        return res.status(401).json({ error: 'Invalid credentials', totpRequired: true });
      }

      if (factor.usedRecoveryCode) {
        // Worth noticing: usually a lost phone, occasionally something worse.
        logger.warn('[Auth] signed in with a recovery code', {
          userId: user.id, remaining: factor.remainingRecoveryCodes,
        });
        await recordAuthEvent({
          event: 'SIGN_IN', userId: user.id, email, req,
          reason: `recovery code used; ${factor.remainingRecoveryCodes} left`,
        });
      }
    }

    if (user.failedLoginAttempts > 0 || user.lockedUntil) {
      await prisma.user
        .update({ where: { id: user.id }, data: { failedLoginAttempts: 0, lockedUntil: null } })
        .catch(() => null);
    }

    await recordAuthEvent({ event: 'SIGN_IN', userId: user.id, email, req });

    const tokens = generateTokens(user);
    setRefreshCookie(res, tokens.refreshToken, tokens.refreshMaxAgeSeconds);
    res.json({
      user: (await fullUserForResponse(user.id)) ?? { id: user.id, email: user.email, role: user.role },
      token: tokens.accessToken,
    });
  } catch (err: any) {
    logger.error('[Auth] login failed internally', { detail: String(err?.message ?? err) });
    res.status(500).json({ error: 'Something went wrong signing you in. Please try again.' });
  }
};

export const refresh = async (req: Request, res: Response) => {
  // Only ever from the cookie. Accepting one in the body as well would leave
  // the old, copyable route open.
  const refreshToken = readRefreshCookie(req);

  if (!refreshToken) {
    return res.status(401).json({ error: 'Refresh token required' });
  }

  try {
    const decoded = verifyRefreshToken(refreshToken) as any;
    const user = await prisma.user.findUnique({ where: { id: decoded.sub } });

    if (!user) {
      return res.status(401).json({ error: 'User not found' });
    }

    // Without this a deactivated member keeps minting fresh access tokens for
    // the refresh token's full 7 days, which is why Deactivate did nothing.
    // Checked here and at login rather than in authenticateToken, so an ordinary
    // request does not pay for a database round trip: the residual window is one
    // access token, 15 minutes.
    if (!user.isActive) {
      logger.warn('[Auth] refresh refused — account is deactivated', { userId: user.id });
      return res.status(401).json({ error: 'This account is no longer active.' });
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

    // An admin pass with no start time predates the four-hour limit.
    if (isPlatformRole(user.role) && typeof decoded.sst !== 'number') {
      throw new SessionExpired('Admin session has no start time');
    }

    const tokens = generateTokens(user, isPlatformRole(user.role) ? decoded.sst : undefined);
    setRefreshCookie(res, tokens.refreshToken, tokens.refreshMaxAgeSeconds);
    res.json({ accessToken: tokens.accessToken });
  } catch (err) {
    clearRefreshCookie(res);
    if (err instanceof SessionExpired) {
      return res.status(401).json({ error: 'Your admin session has ended. Please sign in again.' });
    }
    res.status(403).json({ error: 'Invalid refresh token' });
  }
};

/** Signing out has to happen here too: page code cannot clear the cookie itself. */
export const logout = (_req: Request, res: Response) => {
  clearRefreshCookie(res);
  res.json({ ok: true });
};

export const getProfile = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      include: {
        merchant: true,
        nonprofit: true,
        electedNonprofit: true,
        cdfiPartner: true,
      }
    });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { passwordHash, totpSecret, ...safeUser } = user;
    res.json(safeUser);
  } catch (err: any) {
    logger.error('[Auth] profile read failed internally', {
      detail: String(err?.message ?? err),
    });
    res.status(500).json({ error: 'Something went wrong loading your profile. Please try again.' });
  }
};

/**
 * The user as the client's User type expects it: relations included so the id
 * fields can be flattened, password hash never.
 *
 * login and register used to answer { id, email, role } alone, while nineteen
 * client call sites read currentUser.merchantId -- so after signing in, the
 * netting, supply-chain and tax screens rendered blank until the member
 * happened to reload the page, at which point initAuth called getProfile and
 * the gap closed. Both now return what getProfile returns.
 */
async function fullUserForResponse(userId: string) {
  const full = await prisma.user.findUnique({
    where: { id: userId },
    include: { merchant: true, nonprofit: true, electedNonprofit: true, cdfiPartner: true },
  });
  if (!full) return null;
  const { passwordHash, totpSecret, ...safeUser } = full;
  return safeUser;
}

const updateProfileSchema = z.object({
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  email: z.string().trim().email().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
  discountMode: z.enum(['PRICE_REDUCTION', 'PLATFORM_CREDITS']).optional(),
});

export const updateProfile = async (req: AuthRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const data = updateProfileSchema.parse(req.body);
    // Normalised on the way in, or a member could set MixedCase@x.com here and
    // then be unable to sign in, because login looks the address up lowercased.
    const user = await prisma.user.update({
      where: { id: req.user.id },
      data: data.email ? { ...data, email: normaliseEmail(data.email) } : data,
      include: {
        merchant: true,
        nonprofit: true,
        electedNonprofit: true,
      }
    });

    const { passwordHash, totpSecret, ...safeUser } = user;
    res.json(safeUser);
  } catch (err: any) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues });
    if (err?.code === 'P2002') {
      return res.status(400).json({ error: 'That email address is already in use.' });
    }
    logger.error('[Auth] profile update failed internally', {
      detail: String(err?.message ?? err),
    });
    res.status(500).json({ error: 'Something went wrong saving your profile. Please try again.' });
  }
};
