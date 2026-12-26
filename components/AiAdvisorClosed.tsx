import React from 'react';
import { X } from 'lucide-react';
import { FeatureComingSoon } from './FeatureComingSoon';

/**
 * What the three AI assistants show while the feature is closed.
 *
 * The assistants instantiate the Anthropic SDK in the browser from
 * `process.env.ANTHROPIC_API_KEY`, which Vite compiles to `{}` — so the client is
 * always null and every answer was the string "AI advisor is not yet configured".
 * A key could not fix that and must never be shipped to a browser anyway; the
 * assistants need a server-side route, which does not exist yet.
 *
 * This replaces the chat body rather than hiding the buttons that open it. Hiding
 * them would mean finding every entry point — the merchant portal's floating
 * button, the dashboard's suggestion chips, the nonprofit portal, the shopper —
 * and missing one leaves a button that opens a chat which cannot answer. Gating
 * here means every route in lands on the same honest explanation, and the feature
 * stays visible, which is the point of showing what opens as the circle grows.
 */
export const AiAdvisorClosed: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
    <div
      className="absolute inset-0 bg-black/80 backdrop-blur-xl"
      onClick={onClose}
      aria-hidden="true"
    />
    <div className="relative z-10 w-full max-w-2xl">
      <button
        onClick={onClose}
        aria-label="Close"
        className="absolute -top-2 right-2 z-20 p-3 rounded-full bg-white/90 text-slate-500 hover:text-black shadow-lg transition-colors"
      >
        <X size={16} />
      </button>
      <FeatureComingSoon feature="AI_ASSISTANTS" />
    </div>
  </div>
);
