import React from 'react';
import { Lock } from 'lucide-react';
import { BrandSubmark } from './BrandAssets';
import { GatedFeature, FEATURE_COPY } from '../featureAvailability';

/**
 * What a member sees in place of a feature that is not open yet.
 *
 * The screens this replaces used to render their full machinery -- dashboards,
 * tiles, progress bars -- against endpoints that do not exist, so they showed
 * either a spinner that never resolved or a confident set of zeros. This says
 * what the feature is, what it does, and what has to be true before it opens,
 * and claims nothing about when.
 */
export const FeatureComingSoon: React.FC<{ feature: GatedFeature; children?: React.ReactNode }> = ({ feature, children }) => {
  const copy = FEATURE_COPY[feature];

  return (
    <div className="max-w-2xl mx-auto py-16 px-6">
      <div className="bg-white rounded-[3rem] border border-[#CA9CE1]/20 shadow-sm p-12 space-y-8 relative overflow-hidden">
        <div className="absolute top-0 right-0 p-8 opacity-5">
          <BrandSubmark size={120} color="#7851A9" />
        </div>

        <div className="flex items-center gap-3 relative z-10">
          <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#C2A76F]/10 text-[#C2A76F]">
            <Lock size={12} />
            <span className="text-[10px] font-black uppercase tracking-widest">Opens as the circle grows</span>
          </span>
        </div>

        <div className="space-y-4 relative z-10">
          <h2 className="text-3xl font-black italic uppercase tracking-tighter text-black">{copy.title}</h2>
          <p className="text-base font-medium text-slate-500 leading-relaxed">{copy.blurb}</p>
        </div>

        <div className="pt-6 border-t border-slate-100 space-y-2 relative z-10">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">What has to happen first</p>
          <p className="text-sm font-medium text-slate-500 leading-relaxed">{copy.opensWhen}</p>
        </div>

        {children && <div className="relative z-10">{children}</div>}
      </div>
    </div>
  );
};
