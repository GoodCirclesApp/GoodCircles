import { logger } from '../utils/logger';
import { transport, withLogo } from './emailTransport';
import { wrap, heading, paragraph, callout, FROM_ADDRESSES } from './emailLayoutService';

/**
 * criticalAlertService — push notification for the handful of conditions that
 * must not sit unnoticed.
 *
 * The ErrorLog table and its Admin Portal monitor are PULL: nobody learns of a
 * failure unless they go and look. That is fine for ordinary 500s and useless
 * for the money path, where a silently failing webhook means payments stop
 * being confirmed and a conservation violation means a split did not balance.
 * This is the push half.
 *
 * Deliberately narrow. Alerting on everything is the same as alerting on
 * nothing, so only callers that mark an error `critical` reach here.
 *
 * Never throws and never blocks the caller: an alert that breaks the request it
 * was reporting on would be worse than no alert.
 */

export type CriticalKind =
  | 'CONSERVATION_VIOLATION'
  | 'WEBHOOK_FAILURE'
  | 'TRANSFER_FAILURE'
  | 'PIPELINE_SILENT'
  | 'OTHER';

export interface CriticalAlert {
  kind: CriticalKind;
  message: string;
  detail?: Record<string, unknown>;
  requestId?: string;
  source?: string;
}

/** Suppression window. A storm sends one email, then a summary. */
const WINDOW_MS = 15 * 60 * 1000;

interface WindowState {
  firstSentAt: number;
  suppressed: number;
}
const windows = new Map<CriticalKind, WindowState>();

function recipient(): string {
  return (
    process.env.CRITICAL_ALERT_TO ||
    process.env.ELECTION_DIGEST_TO ||
    'founder@goodcircles.org'
  );
}

const SUBJECTS: Record<CriticalKind, string> = {
  CONSERVATION_VIOLATION: 'A transaction split did not balance',
  WEBHOOK_FAILURE: 'A payment webhook failed to process',
  TRANSFER_FAILURE: 'A payout transfer failed',
  PIPELINE_SILENT: 'Inbound email has gone quiet',
  OTHER: 'Critical platform alert',
};

const EXPLANATIONS: Record<CriticalKind, string> = {
  CONSERVATION_VIOLATION:
    'A transaction was refused because its merchant, nonprofit and platform shares did not sum to the amount owed. No funds moved and nothing was persisted. This should be impossible — the invariant is covered by tests — so treat it as a real defect rather than a transient fault.',
  WEBHOOK_FAILURE:
    'A Stripe webhook threw while processing. The event was deliberately not marked processed, so Stripe will retry it. If this repeats, payments are not being confirmed: transactions stay PENDING, merchants and nonprofits are not credited, and the figures on the platform will quietly fall behind reality.',
  TRANSFER_FAILURE:
    'A transfer to a connected account failed. The money is still in the platform balance and the recipient has not been paid.',
  PIPELINE_SILENT:
    'No inbound email has been received for longer than the configured window. Either nobody has written, or the pipeline is broken and mail is being dropped. This alert exists because exactly that happened once and went unnoticed for three weeks: a disabled Resend webhook endpoint stopped delivering, nothing reported it, and the warning Resend sent was addressed into the very inbox that had stopped working. Check Resend > Webhooks first: an endpoint that has been auto-disabled after repeated failures does not re-enable itself and does not backfill.',
  OTHER: 'A condition marked critical by the application was reported.',
};

/**
 * Report a critical condition. Fire-and-forget by design.
 */
export function fireCriticalAlert(alert: CriticalAlert): void {
  // Always log, whatever happens to the email.
  logger.error(`[CRITICAL:${alert.kind}] ${alert.message}`, {
    kind: alert.kind,
    requestId: alert.requestId,
    source: alert.source,
    ...(alert.detail ?? {}),
  });

  const now = Date.now();
  const w = windows.get(alert.kind);
  if (w && now - w.firstSentAt < WINDOW_MS) {
    w.suppressed += 1;
    return; // already told them about this kind recently
  }
  const suppressedSinceLast = w ? w.suppressed : 0;
  windows.set(alert.kind, { firstSentAt: now, suppressed: 0 });

  void sendAlertEmail(alert, suppressedSinceLast).catch((err) => {
    logger.error('[CRITICAL] alert email failed to send', {
      kind: alert.kind,
      detail: String(err?.message ?? err),
    });
  });
}

async function sendAlertEmail(alert: CriticalAlert, suppressedSinceLast: number): Promise<void> {
  const rows = Object.entries(alert.detail ?? {})
    .map(
      ([k, v]) =>
        `<tr><td style="padding:4px 12px 4px 0;font-size:13px;color:#6b7280;white-space:nowrap;">${escapeHtml(k)}</td>` +
        `<td style="padding:4px 0;font-size:13px;color:#111827;font-family:ui-monospace,Menlo,Consolas,monospace;">${escapeHtml(String(v))}</td></tr>`,
    )
    .join('');

  const body = [
    heading(SUBJECTS[alert.kind]),
    paragraph(EXPLANATIONS[alert.kind]),
    callout('What happened', escapeHtml(alert.message)),
    rows
      ? `<table cellpadding="0" cellspacing="0" style="margin:0 0 20px;width:100%;">${rows}</table>`
      : '',
    alert.requestId
      ? paragraph(
          `Request id <strong>${escapeHtml(alert.requestId)}</strong> — search it in Admin Portal → Error Monitor to see the full trace.`,
        )
      : paragraph('Open Admin Portal → Error Monitor for the full trace.'),
    suppressedSinceLast > 0
      ? paragraph(
          `<strong>${suppressedSinceLast}</strong> further alert${suppressedSinceLast === 1 ? '' : 's'} of this kind ${suppressedSinceLast === 1 ? 'was' : 'were'} suppressed since the last email, to avoid a storm. If that number is large, this is happening continuously.`,
        )
      : '',
    paragraph(
      `<span style="font-size:13px;color:#6b7280;">Sent because the condition was marked critical. Quiet period is ${WINDOW_MS / 60000} minutes per alert kind.</span>`,
    ),
  ]
    .filter(Boolean)
    .join('');

  const result = await transport(
    FROM_ADDRESSES.transactional,
    {
      to: recipient(),
      subject: `[Good Circles] ${SUBJECTS[alert.kind]}`,
      html: wrap({ body }),
    },
    withLogo(),
  );

  if (!result.ok) {
    logger.error('[CRITICAL] alert email rejected by transport', {
      kind: alert.kind,
      detail: result.error,
    });
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Test seam: clear the suppression windows. */
export function __resetCriticalAlertWindows(): void {
  windows.clear();
}
