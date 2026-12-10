import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { ChevronLeft, ChevronRight, Store, MapPin, Package, Heart, Loader2 } from 'lucide-react';
import { marketplaceService, type FeaturedMerchant } from '../services/marketplaceService';

/**
 * The neighbor-facing merchants roster.
 *
 * This file previously held MERCHANT_STORIES: a hardcoded array of invented
 * merchants with invented owner names, invented quotes, specific dollar claims
 * ("$4,200+ contributed to Community Food Bank") and stock photographs of real
 * people presented as business owners. It survived the mock-data sweep and was
 * rendering to real users.
 *
 * On a platform whose entire proposition is that the money goes where it says
 * it goes, fabricated testimonials carrying fabricated impact figures are not
 * placeholder copy to be tidied later. So the stories are gone rather than
 * rewritten, and nothing here is invented: every field is either a fact the
 * merchant gave at onboarding or a figure computed from settled transactions.
 *
 * There are no quotes because the Merchant model has no field for one. If
 * merchants are later invited to write something about themselves, that is a
 * schema field and their own words -- not copy written on their behalf.
 */

const money = (n: number) =>
  '$' + (n ?? 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });

/** Initials, so a merchant without a logo still gets a distinct mark. */
const monogram = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');

/** Deterministic accent per merchant, so the row looks composed, not random. */
const ACCENTS = ['#7851A9', '#0f766e', '#C2A76F', '#A20021', '#1d4ed8', '#b45309'];
const accentFor = (id: string) => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 997;
  return ACCENTS[h % ACCENTS.length];
};

const prettyType = (t: string) =>
  (t || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

export const MerchantStoriesSection: React.FC = () => {
  const [merchants, setMerchants] = useState<FeaturedMerchant[]>([]);
  const [loading, setLoading] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    marketplaceService
      .getFeaturedMerchants(8)
      .then((r) => { if (alive) setMerchants(r.merchants ?? []); })
      .catch(() => { if (alive) setMerchants([]); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const scroll = (dir: 'left' | 'right') => {
    scrollRef.current?.scrollBy({ left: dir === 'right' ? 320 : -320, behavior: 'smooth' });
  };

  // Nothing to show is the honest state early on, and saying so plainly beats
  // filling the space with invented merchants.
  if (!loading && merchants.length === 0) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-4">
          <Store size={16} className="text-[#7851A9]" />
          <div>
            <h3 className="text-xs font-black uppercase tracking-[0.2em] text-black">Meet Our Merchants</h3>
            <p className="text-[10px] text-slate-400 font-medium mt-0.5">
              The local businesses behind every listing
            </p>
          </div>
        </div>
        <div className="bg-white rounded-[2rem] border border-slate-100 p-10 text-center">
          <div className="w-12 h-12 rounded-2xl bg-slate-50 flex items-center justify-center mx-auto mb-4">
            <Store size={18} className="text-slate-300" />
          </div>
          <p className="text-sm font-semibold text-slate-600 mb-1">No merchants yet</p>
          <p className="text-xs text-slate-400 font-medium max-w-sm mx-auto leading-relaxed">
            As local businesses join Good Circles, they will appear here — with what they
            actually sell and what they have actually contributed.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          <Store size={16} className="text-[#7851A9]" />
          <div>
            <h3 className="text-xs font-black uppercase tracking-[0.2em] text-black">Meet Our Merchants</h3>
            <p className="text-[10px] text-slate-400 font-medium mt-0.5">
              The local businesses behind every listing
            </p>
          </div>
        </div>
        {merchants.length > 2 && (
          <div className="flex gap-2">
            <button
              onClick={() => scroll('left')}
              aria-label="Scroll merchants left"
              className="w-9 h-9 rounded-xl border border-slate-100 flex items-center justify-center hover:border-[#7851A9]/30 hover:bg-[#7851A9]/5 transition-all"
            >
              <ChevronLeft size={16} className="text-slate-400" />
            </button>
            <button
              onClick={() => scroll('right')}
              aria-label="Scroll merchants right"
              className="w-9 h-9 rounded-xl border border-slate-100 flex items-center justify-center hover:border-[#7851A9]/30 hover:bg-[#7851A9]/5 transition-all"
            >
              <ChevronRight size={16} className="text-slate-400" />
            </button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="bg-white rounded-[2rem] border border-slate-100 p-10 flex items-center justify-center gap-3">
          <Loader2 size={16} className="animate-spin text-slate-300" />
          <span className="text-xs font-medium text-slate-400">Loading merchants…</span>
        </div>
      ) : (
        <div
          ref={scrollRef}
          className="flex gap-4 overflow-x-auto pb-2 scroll-smooth"
          style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
        >
          {merchants.map((m) => {
            const accent = accentFor(m.id);
            const place = [m.city, m.state].filter(Boolean).join(', ');
            return (
              <motion.div
                key={m.id}
                whileHover={{ scale: 1.02, y: -2 }}
                transition={{ type: 'spring', stiffness: 400, damping: 25 }}
                className="flex-shrink-0 w-72 bg-white rounded-[2rem] border border-[#CA9CE1]/20 p-6 hover:shadow-xl transition-shadow duration-200"
              >
                <div className="flex items-start gap-4 mb-5">
                  <div
                    className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 text-sm font-black tracking-tight text-white"
                    style={{ backgroundColor: accent }}
                    aria-hidden="true"
                  >
                    {monogram(m.businessName)}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-black tracking-tight text-black truncate">
                      {m.businessName}
                    </p>
                    <p className="text-[10px] font-black uppercase tracking-widest mt-0.5" style={{ color: accent }}>
                      {prettyType(m.businessType)}
                    </p>
                  </div>
                </div>

                <div className="space-y-2.5">
                  {place && (
                    <div className="flex items-center gap-2 text-[11px] text-slate-500 font-medium">
                      <MapPin size={11} className="text-slate-300 shrink-0" />
                      <span className="truncate">{place}</span>
                    </div>
                  )}
                  <div className="flex items-center gap-2 text-[11px] text-slate-500 font-medium">
                    <Package size={11} className="text-slate-300 shrink-0" />
                    <span>
                      {m.listingCount} {m.listingCount === 1 ? 'listing' : 'listings'}
                    </span>
                  </div>
                  {/* Shown only once it is non-zero: "$0 contributed" on a brand
                      new merchant reads as a failure rather than a beginning. */}
                  {m.contributedToNonprofits > 0 && (
                    <div className="flex items-center gap-2 text-[11px] font-semibold" style={{ color: accent }}>
                      <Heart size={11} className="shrink-0" />
                      <span>{money(m.contributedToNonprofits)} to local nonprofits</span>
                    </div>
                  )}
                </div>
              </motion.div>
            );
          })}
        </div>
      )}
    </div>
  );
};
