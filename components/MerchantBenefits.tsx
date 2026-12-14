import React, { useState, useEffect } from 'react';
import { merchantService } from '../services/merchantService';
import { Heart, Shield, Users } from 'lucide-react';
import { showToast } from '../hooks/toast';

/**
 * Collective Benefits.
 *
 * This screen used to be fabricated end to end, and it was the most
 * consequential invented data in the product:
 *
 *   - The programme list came from a controller literal labelled "Mock benefits
 *     programs": a "Community Health Plan — Full Medical/Dental — $450/mo per
 *     employee" and a "Co-op Retirement Fund — 401k with 5% Match".
 *   - The "My Coverage" tab stated, in hardcoded text, "You are currently
 *     enrolled in the Community Health Plan. Your coverage is active and
 *     verified."
 *   - The "Benefits Savings" tab listed three months of $150 savings against
 *     that plan, with dates.
 *   - Enrolling called an endpoint that replied ENROLLED and wrote nothing.
 *
 * A merchant reading this could reasonably have believed their staff had
 * medical cover. No carrier existed, no record was created, and nobody was
 * covered. None of that is a cosmetic bug, so the fabricated tabs are gone
 * rather than reworded.
 *
 * What remains: the real BenefitProgram table is read, and when it is empty —
 * which it is, because no benefits have been arranged — the screen says so.
 */
const CATEGORIES: { key: string; label: string }[] = [
  { key: 'health', label: 'Health' },
  { key: 'dental', label: 'Dental' },
  { key: 'vision', label: 'Vision' },
  { key: 'liability', label: 'Liability' },
  { key: 'workers_comp', label: "Workers' comp" },
  { key: 'retirement', label: 'Retirement' },
];

export const MerchantBenefits: React.FC = () => {
  const [programs, setPrograms] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [enrolling, setEnrolling] = useState<string | null>(null);

  // Indicative demand. Deliberately two questions: a carrier's first question is
  // how many policies, and the second is which lines. Anything longer and people
  // do not finish it, which defeats the point of collecting it at all.
  const [policyCount, setPolicyCount] = useState<string>('');
  const [categories, setCategories] = useState<string[]>([]);
  const [savingInterest, setSavingInterest] = useState(false);
  const [interestSavedAt, setInterestSavedAt] = useState<string | null>(null);

  useEffect(() => { fetchPrograms(); fetchInterest(); }, []);

  const fetchInterest = async () => {
    try {
      const mine = await merchantService.getBenefitInterest();
      if (mine) {
        setPolicyCount(String(mine.policyCount));
        setCategories(Array.isArray(mine.categories) ? mine.categories : []);
        setInterestSavedAt(mine.updatedAt ?? null);
      }
    } catch {
      // Not fatal: the poll simply starts blank. Never block the page on it.
    }
  };

  const toggleCategory = (key: string) =>
    setCategories(c => (c.includes(key) ? c.filter(x => x !== key) : [...c, key]));

  const saveInterest = async () => {
    const n = Number(policyCount);
    if (!Number.isInteger(n) || n < 0) {
      showToast('Enter the number of policies as a whole number.', 'error');
      return;
    }
    setSavingInterest(true);
    try {
      const saved = await merchantService.saveBenefitInterest(n, categories);
      setInterestSavedAt(saved?.updatedAt ?? new Date().toISOString());
      showToast('Thank you — your numbers are counted.', 'success');
    } catch (err: any) {
      showToast(err?.message ?? 'That could not be saved. Please try again.', 'error');
    } finally {
      setSavingInterest(false);
    }
  };

  const fetchPrograms = async () => {
    setLoading(true);
    try {
      const data = await merchantService.getBenefitsPrograms();
      setPrograms(Array.isArray(data) ? data : []);
      setLoadFailed(false);
    } catch (err) {
      // An empty list and a failed read are different facts; do not merge them.
      setPrograms([]);
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const handleEnroll = async (programId: string) => {
    if (!confirm('Request enrolment in this program?')) return;
    setEnrolling(programId);
    try {
      await merchantService.enrollInBenefit(programId);
      showToast('Enrolment request recorded.', 'success');
      await fetchPrograms();
    } catch (err: any) {
      // The previous version swallowed this into console.error, so a refusal
      // looked identical to success from the merchant's side.
      showToast(
        err?.message ?? 'Enrolment is not available yet. You have not been enrolled.',
        'error',
      );
    } finally {
      setEnrolling(null);
    }
  };

  if (loading) {
    return (
      <div className="animate-pulse space-y-4">
        {[1, 2, 3].map(i => <div key={i} className="h-48 bg-slate-100 rounded-[3rem]" />)}
      </div>
    );
  }

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <div>
        <h3 className="text-3xl font-black italic uppercase tracking-tighter">Collective Benefits Node.</h3>
        <p className="text-slate-400 text-xs font-medium mt-1">
          The aim is group-rate benefits for you and your employees, pooled across merchants.
        </p>
      </div>

      {loadFailed ? (
        <div className="bg-rose-50 border border-rose-200 rounded-[3rem] p-10 text-center">
          <p className="text-rose-700 font-black uppercase tracking-widest text-[11px]">
            Benefits programs could not be loaded
          </p>
          <p className="text-slate-600 text-sm mt-3 max-w-lg mx-auto">
            This is a failure to read them, <strong>not</strong> confirmation that none exist.
          </p>
          <button
            onClick={fetchPrograms}
            className="mt-5 text-[10px] font-black uppercase tracking-widest text-[#7851A9] hover:underline"
          >
            Try again
          </button>
        </div>
      ) : programs.length === 0 ? (
        /* Deliberately framed as what unlocks rather than what is missing: these
           are volume-gated features and merchants seeing them is the incentive
           to refer other merchants. The honesty line stays in regardless — a
           merchant must never leave this screen unsure whether they are covered
           today. No threshold number appears until there is a real one to show;
           an invented "12 more merchants!" would be the same fabrication this
           screen was just rescued from. */
        <div className="bg-white border border-slate-100 rounded-[3rem] p-12 shadow-sm">
          <div className="w-16 h-16 rounded-2xl bg-[#7851A9]/10 text-[#7851A9] flex items-center justify-center mb-6">
            <Shield className="w-8 h-8" />
          </div>
          <h4 className="text-2xl font-black italic uppercase tracking-tighter mb-3">Unlocks as the circle grows</h4>
          <p className="text-slate-600 text-sm max-w-2xl">
            Insurers and retirement providers price by pool size. One business on its own pays retail;
            a few hundred buying together are quoted as a group. That is the whole reason this exists:
            as more local merchants join Good Circles, the platform can negotiate the kind of rates a
            single shop on Front Street could never get on its own.
          </p>
          <p className="text-slate-600 text-sm max-w-2xl mt-4">
            Health, dental, vision, liability, workers' comp and retirement are the categories in scope.
            Every merchant you bring in moves this closer for all of you — which is the most direct
            thing a referral actually buys you.
          </p>
          <p className="text-slate-600 text-sm max-w-2xl mt-4">
            And when terms are negotiated, they will be judged on whether they genuinely beat what you
            could get on your own — not on what they earn the platform.
          </p>

          <div className="mt-8 p-5 rounded-2xl bg-slate-50 border border-slate-100 max-w-2xl">
            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">Where this stands today</p>
            <p className="text-slate-600 text-sm">
              No carrier has been arranged yet, so there is nothing to enrol in and{' '}
              <strong>you have no coverage through Good Circles</strong>. Nothing on this screen is a
              plan you hold. When programmes do exist they will appear here with the real provider, the
              real monthly rate and the minimum number of participants required.
            </p>
          </div>

          {/* The poll. A carrier's first question is how many policies, so until
              merchants answer it any approach to an insurer is guesswork. */}
          <div className="mt-8 p-6 rounded-[2rem] border-2 border-[#7851A9]/20 bg-[#7851A9]/5 max-w-2xl">
            <h5 className="text-sm font-black uppercase tracking-widest text-[#7851A9] mb-2">
              Tell us what you would need
            </h5>
            <p className="text-slate-600 text-sm mb-6">
              Carriers quote on pool size, so the first thing any of them will ask is how many policies
              we are talking about. Answering takes a few seconds and makes that conversation possible.
              <strong> This is not an enrolment and commits you to nothing</strong> — it is a count, and
              you can change it any time.
            </p>

            <label htmlFor="gc-policy-count" className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">
              How many policies would you need? (count yourself and each member of staff)
            </label>
            <input
              id="gc-policy-count"
              type="number"
              min={0}
              inputMode="numeric"
              value={policyCount}
              onChange={e => setPolicyCount(e.target.value)}
              placeholder="e.g. 8"
              className="w-40 px-5 py-3 rounded-2xl border border-slate-200 bg-white font-bold text-base focus:ring-4 focus:ring-[#7851A9]/10 outline-none"
            />

            <p className="mt-6 text-[10px] font-black text-slate-500 uppercase tracking-widest mb-3">
              Which would you want? (optional)
            </p>
            <div className="flex flex-wrap gap-2">
              {CATEGORIES.map(c => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => toggleCategory(c.key)}
                  aria-pressed={categories.includes(c.key)}
                  className={`px-4 py-2 rounded-full text-[11px] font-black uppercase tracking-widest transition-all ${
                    categories.includes(c.key)
                      ? 'bg-[#7851A9] text-white'
                      : 'bg-white text-slate-500 border border-slate-200 hover:border-[#7851A9]'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <div className="mt-6 flex items-center gap-4">
              <button
                onClick={saveInterest}
                disabled={savingInterest || policyCount === ''}
                className="bg-black text-white px-8 py-3 rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all disabled:opacity-40"
              >
                {savingInterest ? 'Saving…' : interestSavedAt ? 'Update my numbers' : 'Add my numbers'}
              </button>
              {interestSavedAt && (
                <span className="text-xs text-slate-400">
                  Counted {new Date(interestSavedAt).toLocaleDateString()}
                </span>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
          {programs.map(p => (
            <div key={p.id} className="bg-white rounded-[3rem] border border-slate-100 p-8 shadow-sm flex flex-col">
              <div className="w-12 h-12 rounded-2xl bg-[#7851A9]/10 text-[#7851A9] flex items-center justify-center mb-6">
                <Heart className="w-6 h-6" />
              </div>
              <h4 className="text-xl font-black italic uppercase tracking-tighter mb-1">{p.name}</h4>
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-6">{p.type}</p>

              <dl className="space-y-2 text-sm mb-8">
                <div className="flex justify-between">
                  <dt className="text-slate-400 font-medium">Group rate</dt>
                  <dd className="text-black font-bold">${Number(p.groupRateMonthly).toFixed(2)}/mo</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-400 font-medium">Individual rate</dt>
                  <dd className="text-black font-bold">${Number(p.individualRateMonthly).toFixed(2)}/mo</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-400 font-medium flex items-center gap-1">
                    <Users className="w-3 h-3" /> Minimum participants
                  </dt>
                  <dd className="text-black font-bold">{p.minParticipants}</dd>
                </div>
              </dl>

              <button
                onClick={() => handleEnroll(p.id)}
                disabled={enrolling === p.id}
                className="mt-auto w-full bg-black text-white py-4 rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all disabled:opacity-50"
              >
                {enrolling === p.id ? 'Requesting…' : 'Request enrolment'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
