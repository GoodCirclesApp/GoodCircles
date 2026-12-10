import { verifyEntityIntegrity } from './geminiService';

/**
 * One place that calls the entity screen and decides what its answer means.
 *
 * Why this exists: two onboarding flows called verifyEntityIntegrity directly
 * and each interpreted the result differently, which is how the same bug came
 * to live in both. The underlying prompt asks the model for `confidence` on a
 * 0-1 scale, but SignupFlow compared it against 60 — so a perfect 1.0 failed
 * and nonprofit registration could never succeed — while MerchantOnboarding
 * compared it against 80, leaving its indicator permanently amber. Neither
 * call site was wrong about the scale on purpose; there was simply nowhere for
 * the scale to be written down once.
 *
 * So the raw helper should not be called from UI again. This returns a result
 * that is already normalized and already interpreted, and `shouldBlock` is the
 * only thing a caller needs to make a gate decision.
 */

export interface EntityScreen {
  /** False when the screening service could not be reached at all. */
  available: boolean;
  /** The service's verdict. Meaningless when `available` is false. */
  verified: boolean;
  /** Always 0-1, whichever scale the service answered on. */
  confidence: number;
  note: string;
  riskFactors: string[];
  /**
   * Whether this result justifies refusing the signup.
   *
   * Only a CONFIDENT NEGATIVE from a working service blocks. An unreachable
   * service never blocks: the screen is advisory, and the authoritative checks
   * live downstream where they control money — the EIN is matched against the
   * IRS Exempt Organizations file, an admin can verify by hand, and
   * transactionService refuses to credit an unverified nonprofit. Blocking on
   * unavailability turned a missing optional API key into a total registration
   * outage once already.
   */
  shouldBlock: boolean;
}

const BLOCK_CONFIDENCE = 0.6;

export async function screenEntity(
  name: string,
  taxId: string,
  role: string,
  website?: string
): Promise<EntityScreen> {
  let raw: any = null;
  try {
    raw = await verifyEntityIntegrity(name, taxId, role, website);
  } catch {
    raw = null;
  }

  const riskFactors: string[] = Array.isArray(raw?.riskFactors) ? raw.riskFactors : [];
  const note = String(raw?.note ?? 'Screening service unavailable.');

  // The helper returns { verified: false, note: '...unavailable' } when it
  // cannot reach the model, which is indistinguishable from a real negative
  // unless you look at these markers.
  const available =
    !!raw && !riskFactors.includes('Service Timeout') && !/unavailable/i.test(note);

  const rawConfidence = Number(raw?.confidence ?? 0);
  const confidence = Number.isFinite(rawConfidence)
    ? rawConfidence > 1
      ? Math.min(rawConfidence / 100, 1)
      : Math.max(rawConfidence, 0)
    : 0;

  const verified = raw?.verified === true;

  return {
    available,
    verified,
    confidence,
    note,
    riskFactors,
    shouldBlock: available && !verified && confidence >= BLOCK_CONFIDENCE,
  };
}
