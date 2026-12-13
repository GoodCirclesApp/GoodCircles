import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { fireCriticalAlert } from './criticalAlertService';
import { FROM_ADDRESSES } from './emailLayoutService';

/**
 * pipelineHealthService — notice when a pipeline stops.
 *
 * Written after a real failure. On 25 November a Railway deployment was
 * suspended over billing; every Resend webhook POST returned 404; Resend
 * retried, then auto-disabled both endpoints. The deployment came back, but a
 * disabled endpoint stays disabled and does not backfill, so inbound mail was
 * silently dropped for three weeks. Nothing in the platform noticed, because
 * nothing was watching for silence.
 *
 * Absence of events is the hardest failure to see: every dashboard looks calm,
 * every request succeeds, and the only symptom is that nothing arrives. So this
 * checks for silence specifically, and treats it as a condition worth waking
 * someone for.
 */

const DEFAULT_SILENCE_HOURS = 72;

function silenceWindowMs(): number {
  const hours = Number(process.env.INBOUND_SILENCE_ALERT_HOURS) || DEFAULT_SILENCE_HOURS;
  return hours * 60 * 60 * 1000;
}

/**
 * Pull the domain out of either a bare address or a "Name <addr>" header.
 *
 * The first version of this took everything after the last '@', which on
 * FROM_ADDRESSES.transactional ('Good Circles <notifications@goodcircles.org>')
 * yielded 'goodcircles.org>' — trailing bracket and all. It therefore never
 * matched, and the check below silently did nothing: the same defect it exists
 * to catch, in the code meant to catch it.
 */
function domainOf(address: string | undefined): string | null {
  if (!address) return null;
  const angled = address.match(/<([^>]+)>/);
  const bare = (angled ? angled[1] : address).trim();
  const at = bare.lastIndexOf('@');
  if (at === -1) return null;
  return bare.slice(at + 1).replace(/[>\s]+$/, '').toLowerCase() || null;
}

/**
 * Warn if alerts about inbound mail are addressed to the domain that receives
 * inbound mail.
 *
 * This is the trap that hid the outage: Resend's own failure notices went to a
 * goodcircles.org address, which was exactly the mail that had stopped. An
 * alarm wired through the thing it monitors reports nothing when it matters.
 */
export function auditAlertRecipient(): void {
  const recipient =
    process.env.CRITICAL_ALERT_TO || process.env.ELECTION_DIGEST_TO || 'founder@goodcircles.org';
  const platformDomain = domainOf(FROM_ADDRESSES.transactional);
  const recipientDomain = domainOf(recipient);

  if (platformDomain && recipientDomain === platformDomain) {
    logger.warn(
      '[pipelineHealth] Alerts are addressed to the same domain the platform receives mail for. ' +
        'If that mail stops, so do these alerts. Point CRITICAL_ALERT_TO at an address on a ' +
        'different provider.',
      { recipient, platformDomain },
    );
  }
}

/**
 * Fire an alert when no inbound email has arrived for the configured window.
 *
 * Never throws: a health check that breaks the process it monitors is worse
 * than no health check.
 */
export async function checkInboundSilence(): Promise<void> {
  try {
    const newest = await prisma.inboundEmail.findFirst({
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });

    // Nothing has ever arrived. That is the state of a new install, not a
    // regression, so say so at info and leave it alone.
    if (!newest) {
      logger.info('[pipelineHealth] No inbound email on record yet — nothing to compare against.');
      return;
    }

    // The column is createdAt; the API surfaces it as receivedAt.
    const silentFor = Date.now() - newest.createdAt.getTime();
    const window = silenceWindowMs();
    if (silentFor < window) return;

    const hours = Math.floor(silentFor / 3_600_000);
    fireCriticalAlert({
      kind: 'PIPELINE_SILENT',
      message: `No inbound email for ${hours} hours (last was ${newest.createdAt.toISOString()}).`,
      source: 'pipelineHealthService',
      detail: {
        lastReceivedAt: newest.createdAt.toISOString(),
        silentHours: hours,
        windowHours: window / 3_600_000,
        checkFirst: 'Resend > Webhooks — an auto-disabled endpoint does not re-enable itself.',
        recover: 'POST /api/admin/email/backfill-inbound recovers what was missed.',
      },
    });
  } catch (err: any) {
    logger.error('[pipelineHealth] inbound silence check failed', { message: err?.message });
  }
}
