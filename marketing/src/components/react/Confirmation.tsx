import { motion } from 'framer-motion';
import { BRAND } from '../../lib/brand';
import type { ConfirmationData } from './types';

interface Props {
  data: ConfirmationData;
}

/**
 * Shown after a CDFI or municipal contact asks for a meeting -- the only forms
 * that still end here. They have asked for a conversation, not joined anything,
 * so this promises only that: no account, no invite code, no automatic email.
 */
export default function Confirmation({ data }: Props) {
  const who = data.role === 'MUNICIPAL' ? 'your community' : 'your organization';

  return (
    <section
      className="min-h-screen flex flex-col items-center justify-center px-6 py-20"
      style={{ background: `linear-gradient(rgba(0,0,0,0.35), rgba(0,0,0,0.35)), linear-gradient(135deg, ${BRAND.purple} 0%, ${BRAND.lavender} 60%, ${BRAND.gold} 100%)` }}
    >
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="max-w-lg w-full text-center"
        role="status"
      >
        <img src="/logos/logo-white-md.png" alt="Good Circles" className="mx-auto mb-10" style={{ height: 48, width: 'auto' }} />
        <h1 className="text-4xl sm:text-5xl font-black text-white mb-5" style={{ letterSpacing: '-0.02em', lineHeight: 1.1 }}>
          {data.alreadyRequested ? 'We already have your request.' : 'Thank you. We have your request.'}
        </h1>
        <p className="text-white/85 text-lg leading-relaxed mb-8" style={{ fontFamily: "'Fira Sans', sans-serif" }}>
          We will write to <strong className="text-white">{data.email}</strong> to arrange a time to
          talk, in person or by video, about what Good Circles could do for {who}.
        </p>
        <p className="text-white/75 text-base leading-relaxed" style={{ fontFamily: "'Fira Sans', sans-serif" }}>
          Need to reach us sooner?{' '}
          <a href="mailto:hello@goodcircles.org" className="text-white font-bold underline">hello@goodcircles.org</a>
        </p>
      </motion.div>
    </section>
  );
}
