import React, { useEffect, useState } from 'react';
import { apiClient } from '../services/apiClient';

/**
 * Cost-of-goods review, for platform staff only.
 *
 * READ ONLY, deliberately. Cost of goods decides what a nonprofit receives --
 * the split is ten percent of (discounted price - cost) -- so staff must be
 * able to see it to keep the split honest. But staff EDITING a merchant's costs
 * would be staff deciding a merchant's margins, so no route exists to do it and
 * nothing here offers it.
 *
 * What this replaced: the same screen reading `cogsAuditStatus === 'SUSPICIOUS'`
 * off the marketplace feed, a field the server never sets, so the list was
 * always empty; and a "Freeze Asset" button that wrote a status into the
 * admin's own browser while announcing the listing was "frozen pending manual
 * review" and "removed from Neighbor views immediately". It was removed from
 * nothing -- no request left the page.
 */

interface CogsFlag {
  id: string;
  reason: string;
  raisedAt: string;
  benchmark: number | null;
  threshold: number;
  listing: {
    id: string;
    name: string;
    category: string;
    price: number;
    cogs: number;
    isActive: boolean;
    netProfit: number;
    nonprofitShare: number;
  };
  merchant: { id: string; businessName: string } | null;
  costHistory: { at: string; from: number; to: number; priceAtChange: number }[];
}

const REASON_COPY: Record<string, { label: string; meaning: string }> = {
  COGS_ZERO_ON_PRICED_GOOD: {
    label: 'Cost declared as zero',
    meaning: 'A priced, non-clearance listing with no cost at all. Net profit becomes the whole discounted price, which inflates the donation figure shown to shoppers.',
  },
  COGS_SHARE_ABOVE_CATEGORY: {
    label: 'Cost high for the category',
    meaning: 'Cost takes a much larger share of price than other listings in this category. A high cost leaves little net profit for the nonprofit to take ten percent of.',
  },
  COGS_SHARE_BELOW_CATEGORY: {
    label: 'Cost low for the category',
    meaning: 'Cost takes a much smaller share of price than its peers. Worth a look for accuracy rather than for harm.',
  },
  COGS_EDITED_REPEATEDLY: {
    label: 'Cost changed repeatedly',
    meaning: 'More than twice in this calendar month. The history below shows each change.',
  },
};

export const ComplianceAudit: React.FC = () => {
  const [flags, setFlags] = useState<CogsFlag[]>([]);
  const [basis, setBasis] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    apiClient.get<{ flags: CogsFlag[]; basis: string }>('/admin/cogs/flags')
      .then(data => {
        setFlags(data.flags ?? []);
        setBasis(data.basis ?? '');
        setLoadFailed(false);
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="bg-white rounded-[4rem] p-12 border border-[#A20021]/20 shadow-sm space-y-10 animate-in fade-in duration-500">
      <div className="flex justify-between items-start gap-6">
        <div>
          <h3 className="text-3xl font-black italic uppercase tracking-tighter">Cost of Goods Review</h3>
          <p className="text-slate-400 text-xs font-medium mt-1">
            Read only. Cost of goods belongs to the merchant who declared it; nothing here can change it.
          </p>
        </div>
        <span className="bg-red-50 text-red-500 px-6 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest whitespace-nowrap">
          {loading ? 'Loading' : `${flags.length} open`}
        </span>
      </div>

      {basis && (
        <p className="text-[11px] font-medium text-slate-400 leading-relaxed border-l-2 border-slate-100 pl-4">
          {basis}
        </p>
      )}

      {loadFailed && (
        <div className="p-6 rounded-3xl bg-amber-50 border border-amber-200">
          <p className="text-sm font-bold text-amber-800">
            The review queue could not be loaded. This is not the same as an empty queue \u2014 reload before concluding there is nothing to review.
          </p>
        </div>
      )}

      {!loading && !loadFailed && flags.length === 0 && (
        <div className="py-16 text-center space-y-2">
          <p className="text-sm font-bold text-slate-400">No cost flags open.</p>
          <p className="text-xs font-medium text-slate-400">
            Flags are raised when a cost is zero on a priced listing, falls well outside its category, or is changed more than twice in a month.
          </p>
        </div>
      )}

      <div className="space-y-6">
        {flags.map(flag => {
          const copy = REASON_COPY[flag.reason] ?? { label: flag.reason, meaning: '' };
          const costShare = flag.listing.price > 0
            ? (flag.listing.cogs / flag.listing.price) * 100
            : 0;

          return (
            <div key={flag.id} className="p-8 rounded-[2.5rem] border border-slate-100 bg-slate-50/60 space-y-6">
              <div className="flex flex-wrap justify-between items-start gap-4">
                <div className="space-y-1">
                  <span className="inline-block px-3 py-1 rounded-lg bg-red-50 text-red-600 text-[10px] font-black uppercase tracking-widest">
                    {copy.label}
                  </span>
                  <h4 className="text-xl font-black italic uppercase tracking-tighter pt-2">{flag.listing.name}</h4>
                  <p className="text-xs font-medium text-slate-400">
                    {flag.merchant?.businessName ?? 'Unknown merchant'} &middot; {flag.listing.category}
                    {!flag.listing.isActive && ' \u00b7 listing inactive'}
                  </p>
                </div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                  {new Date(flag.raisedAt).toLocaleDateString()}
                </p>
              </div>

              {copy.meaning && (
                <p className="text-xs font-medium text-slate-500 leading-relaxed">{copy.meaning}</p>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <Figure label="Price" value={`$${flag.listing.price.toFixed(2)}`} />
                <Figure label="Declared cost" value={`$${flag.listing.cogs.toFixed(2)}`} />
                <Figure label="Cost share" value={`${costShare.toFixed(0)}%`} />
                <Figure label="To the nonprofit" value={`$${flag.listing.nonprofitShare.toFixed(2)}`} accent />
              </div>

              {flag.benchmark !== null && (
                <p className="text-[11px] font-medium text-slate-400">
                  Category median cost for this price: about ${flag.benchmark.toFixed(2)}.
                </p>
              )}

              {flag.costHistory.length > 0 && (
                <div className="space-y-2 pt-2">
                  <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Cost history</p>
                  <div className="space-y-1">
                    {flag.costHistory.map((h, i) => (
                      <p key={i} className="text-xs font-medium text-slate-500">
                        {new Date(h.at).toLocaleDateString()} &mdash; ${h.from.toFixed(2)} to ${h.to.toFixed(2)}
                        <span className="text-slate-400"> (price ${h.priceAtChange.toFixed(2)})</span>
                      </p>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const Figure: React.FC<{ label: string; value: string; accent?: boolean }> = ({ label, value, accent }) => (
  <div>
    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{label}</p>
    <p className={`text-xl font-black italic tracking-tighter ${accent ? 'text-[#A20021]' : 'text-black'}`}>{value}</p>
  </div>
);
