import React, { useState, useEffect } from 'react';
import { authService } from '../services/authService';

/**
 * A standing prompt for members whose address is not yet confirmed.
 *
 * This exists because the gate without it is a trap. Publishing, buying and
 * selling now refuse an unconfirmed member, and the confirmation link expires
 * after 24 hours — so without somewhere to ask for a new one, anyone who missed
 * the first email hits a wall with no way through it except emailing support,
 * which is the escalation this whole piece of work set out to remove.
 *
 * Renders nothing at all once the address is confirmed, and nothing while the
 * check is still in flight, so it never flashes at a member who does not need
 * it. A failed check also renders nothing: the gate itself will say what is
 * wrong if they try something, and a banner that appears because of a network
 * blip would be worse than silence.
 */
export const EmailConfirmationBanner: React.FC = () => {
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const status = await authService.verificationStatus();
        if (!cancelled) setNeedsConfirmation(!status.verified);
      } catch {
        // Silent on purpose — see the note above.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!needsConfirmation) return null;

  const resend = async () => {
    setSending(true);
    setNote(null);
    try {
      const result = await authService.resendVerification();
      if (result.alreadyVerified) {
        setNeedsConfirmation(false);
        return;
      }
      setNote(result.message || 'A new confirmation link is on its way.');
    } catch (err: any) {
      setNote(err.message || 'Could not send a new link. Please try again shortly.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="sticky top-0 z-[109] bg-[#7851A9] text-white px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-black uppercase tracking-widest"
      role="status"
      aria-live="polite"
    >
      <span className="normal-case tracking-normal font-bold">
        Confirm your email address to publish listings, buy or sell. Check your inbox for the link.
      </span>
      <div className="flex items-center gap-3">
        {note && <span className="normal-case tracking-normal font-medium opacity-90">{note}</span>}
        <button
          onClick={resend}
          disabled={sending}
          className="px-3 py-1 bg-white text-[#7851A9] rounded-lg hover:bg-purple-50 transition-colors disabled:opacity-50"
        >
          {sending ? 'Sending…' : 'Send a new link'}
        </button>
      </div>
    </div>
  );
};
