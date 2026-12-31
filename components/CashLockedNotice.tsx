import React from 'react';
import { Lock } from 'lucide-react';
import { CASH_LOCKED_MESSAGE } from '../constants';

/** Shown wherever a cash sale would be settled, for as long as cash is locked. */
export const CashLockedNotice: React.FC<{ onBack?: () => void }> = ({ onBack }) => (
  <div className="max-w-2xl mx-auto bg-white rounded-[2rem] border border-slate-200 p-8 sm:p-12 space-y-5">
    <div className="flex items-center gap-3">
      <span className="p-3 rounded-2xl bg-[#7851A9]/10 text-[#7851A9]"><Lock size={22} aria-hidden="true" /></span>
      <div>
        <h2 className="text-2xl font-black tracking-tight text-black">Cash sales are locked for now</h2>
        <p className="text-xs font-bold uppercase tracking-widest text-slate-500">In development · Compliance review</p>
      </div>
    </div>
    <p className="text-base text-slate-700 leading-relaxed">{CASH_LOCKED_MESSAGE}</p>
    <p className="text-base text-slate-700 leading-relaxed">
      <strong>Selling in person today?</strong> Your customer can open your listing on their own phone and pay by
      card. Their discount, your payout and the nonprofit's share are all handled as usual.
    </p>
    {onBack && (
      <button onClick={onBack} className="px-6 py-3 rounded-2xl bg-black text-white text-xs font-bold">Back to dashboard</button>
    )}
  </div>
);
