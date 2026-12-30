import { motion } from 'framer-motion';
import { ArrowLeft, RefreshCw, BarChart2, CheckCircle, ArrowRight } from 'lucide-react';
import { BRAND, fadeUp } from '../../../lib/brand';
import { ENROLL_URL } from '../../../lib/api';
import type { ConfirmationData } from '../types';

interface Props {
  onConfirm: (data: ConfirmationData) => void;
  onBack:    () => void;
}

const COLOR = BRAND.crimson;
// Lettering only. COLOR stays the role's brand colour for fills and borders.
const TEXT  = BRAND.crimson;
const RING  = 'focus:ring-red-400/30';

export default function NonprofitStory({ onBack }: Props) {

  return (
    <section className="py-20 px-6" style={{ background: '#fdf8f8' }}>
      <div className="max-w-3xl mx-auto">
        <motion.button {...fadeUp(0)} onClick={onBack} className="flex items-center gap-2 mb-10 text-sm font-bold" style={{ color: TEXT }}>
          <ArrowLeft size={16} strokeWidth={3} /> Back
        </motion.button>

        {/* Screen A — The mechanism */}
        <motion.div {...fadeUp(0.05)} className="mb-14">
          <p className="text-xs font-black uppercase tracking-widest mb-3" style={{ color: TEXT }}>How it works</p>
          <h2 className="text-4xl sm:text-5xl font-black text-slate-900 leading-tight mb-6" style={{ letterSpacing: '-0.02em' }}>
            Funding that finds you.<br />
            <span style={{ color: TEXT }}>Not the other way around.</span>
          </h2>
          <p className="text-lg text-slate-600 mb-10 leading-relaxed" style={{ fontFamily: "'Fira Sans', sans-serif" }}>
            Good Circles routes 10% of every merchant's net profit to the nonprofit their customers have elected.
            When neighbors in your community shop local, you receive a direct share — automatically,
            with zero grant applications, zero fundraising events, and zero donor cultivation.
          </p>

          <div className="flex flex-col gap-4">
            {[
              { num: '01', icon: <RefreshCw size={18} />,    title: 'Recurring, not one-time', body: 'Every transaction — not just the first one — generates a donation. Your funding grows as your community shops.' },
              { num: '02', icon: <BarChart2 size={18} />,    title: 'Transparent to the penny', body: 'Real-time dashboards show every dollar donated, which merchants drove it, and your cumulative total.' },
              { num: '03', icon: <CheckCircle size={18} />,  title: 'IRS-verified distributions', body: 'Merchants receive tax documentation for every donation. Your EIN is verified before funds flow.' },
            ].map((step, i) => (
              <motion.div
                key={i}
                {...fadeUp(0.1 + i * 0.08)}
                className="flex gap-5 p-6 rounded-2xl border"
                style={{ background: '#fff', borderColor: `${COLOR}20` }}
              >
                <div className="shrink-0 w-10 h-10 rounded-xl flex items-center justify-center" style={{ background: `${COLOR}12`, color: TEXT }}>
                  {step.icon}
                </div>
                <div>
                  <p className="text-xs font-black uppercase tracking-widest mb-1" style={{ color: '#ccc' }}>{step.num}</p>
                  <p className="font-black text-slate-900 mb-1">{step.title}</p>
                  <p className="text-sm text-slate-500 leading-relaxed" style={{ fontFamily: "'Fira Sans', sans-serif" }}>{step.body}</p>
                </div>
              </motion.div>
            ))}
          </div>
        </motion.div>

        {/* Screen B — The math */}
        <motion.div {...fadeUp(0.35)} className="mb-14 p-8 rounded-3xl" style={{ background: `${COLOR}08`, border: `1px solid ${COLOR}25` }}>
          <p className="text-xs font-black uppercase tracking-widest mb-3" style={{ color: TEXT }}>The compounding effect</p>
          <h3 className="text-2xl font-black text-slate-900 mb-4">Passive income that grows with your community.</h3>
          <p className="text-slate-600 leading-relaxed mb-6" style={{ fontFamily: "'Fira Sans', sans-serif" }}>
            If 200 neighbors elect your nonprofit and each spends $200/month on Good Circles merchants with an
            average 30% net margin, your organization receives approximately:
          </p>
          <div className="grid grid-cols-3 gap-4 text-center">
            {[
              { label: 'Per Month', value: '~$1,200' },
              { label: 'Per Year',  value: '~$14,400' },
              { label: 'Per 500 neighbors', value: '~$36K/yr' },
            ].map((stat, i) => (
              <div key={i} className="p-4 rounded-2xl bg-white">
                <p className="text-2xl font-black mb-1" style={{ color: TEXT }}>{stat.value}</p>
                <p className="text-xs font-bold uppercase tracking-wider text-slate-400">{stat.label}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-400 mt-4" style={{ fontFamily: "'Fira Sans', sans-serif" }}>
            Estimates based on 10% of net profit model. Actual amounts vary by transaction volume and merchant mix.
          </p>
        </motion.div>

        {/* Screen C — Enrollment. The waitlist closed on 30 December 2026;
            accounts are created in the app itself, so this is a door rather
            than another form. No email is collected here any more. */}
        <motion.div {...fadeUp(0.4)}>
          <div className="p-8 rounded-3xl" style={{ background: '#fff', boxShadow: `0 4px 40px ${COLOR}12` }}>
            <h3 className="text-2xl font-black text-slate-900 mb-2">Enroll your organization.</h3>
            <p className="text-slate-500 mb-8" style={{ fontFamily: "'Fira Sans', sans-serif" }}>
              Register your nonprofit so neighbors can choose it as their cause. Every purchase they make then sends a share of the profit to you, at no cost to your organization.
            </p>

            <motion.a
              href={ENROLL_URL}
              whileHover={{ scale: 1.01 }}
              whileTap={{ scale: 0.98 }}
              className="w-full py-5 rounded-2xl font-black text-sm uppercase tracking-wider text-white transition-all flex items-center justify-center gap-2"
              style={{ background: `linear-gradient(135deg, ${COLOR}, #7a0019)` }}
            >
              Enroll our organization <ArrowRight size={16} strokeWidth={3} />
            </motion.a>

            <p className="text-center text-xs text-slate-400 mt-4">
              Free to enroll. Requires your EIN and good standing with the IRS.
            </p>
          </div>
        </motion.div>
      </div>
    </section>
  );
}
