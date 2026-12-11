import React from 'react';
import { ImageOff } from 'lucide-react';

/**
 * Shown where a listing has no photograph of its own.
 *
 * WHY THIS EXISTS: the marketplace used to fill empty image slots with stock
 * photography -- a table of 43 Unsplash URLs on the server, plus picsum and
 * Unsplash defaults and onError fallbacks on the client. A neighbour looking at
 * a listing saw a professional product shot and had every reason to think it was
 * a photograph of the thing being sold. On a platform whose proposition is that
 * what it tells you is true, borrowing someone else's photograph to stand in for
 * a merchant's product is not a neutral placeholder.
 *
 * An empty frame is honest. It also gives the merchant a reason to upload a real
 * photograph, which is the outcome we actually want.
 */

const ACCENTS = ['#7851A9', '#C2A76F', '#CA9CE1', '#A20021', '#1A1A1A'];

function accentFor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return ACCENTS[Math.abs(h) % ACCENTS.length];
}

function monogram(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

interface Props {
  /** The item's name — seeds the accent colour and the monogram. */
  label?: string;
  /** Tailwind classes for the frame, so each call site keeps its own aspect. */
  className?: string;
  /** Hide the "no photo" caption where space is tight. */
  compact?: boolean;
}

export const ImagePlaceholder: React.FC<Props> = ({ label = '', className = '', compact = false }) => {
  const accent = accentFor(label || 'good-circles');
  return (
    <div
      className={`flex flex-col items-center justify-center bg-slate-50 border border-slate-100 ${className}`}
      role="img"
      aria-label={label ? `No photograph provided for ${label}` : 'No photograph provided'}
    >
      <div
        className="flex items-center justify-center rounded-2xl mb-3"
        style={{ width: 56, height: 56, background: `${accent}14`, color: accent }}
      >
        <span className="text-lg font-black italic tracking-tighter">{monogram(label)}</span>
      </div>
      {!compact && (
        <div className="flex items-center gap-1.5 text-slate-300">
          <ImageOff size={11} />
          <span className="text-[9px] font-black uppercase tracking-widest">No photo provided</span>
        </div>
      )}
    </div>
  );
};
