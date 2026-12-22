
import React, { useEffect, useState } from 'react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { merchantService } from '../services/merchantService';
import { DollarSign, TrendingUp, Heart, Shield, Percent, ArrowUpRight, ArrowDownRight, Zap } from 'lucide-react';
import { format, subDays } from 'date-fns';

interface Props {
  onOpenAdvisor?: (query: string) => void;
}

export const MerchantDashboard: React.FC<Props> = ({ onOpenAdvisor }) => {
  const [metrics, setMetrics] = useState<any>(null);
  const [chartData, setChartData] = useState<any[]>([]);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [m, c, t] = await Promise.all([
          merchantService.getDashboardMetrics(),
          merchantService.getRevenueChartData(),
          merchantService.getTransactions()
        ]);
        setMetrics(m);
        setChartData(c);
        setTransactions(t.slice(0, 5)); // Only show recent 5
        setLoadFailed(false);
      } catch (err) {
        setLoadFailed(true);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-black"></div>
      </div>
    );
  }

  // isDemo used to be `!metrics || totalSales === 0`, which made a failed read
  // indistinguishable from a merchant who has not sold anything -- so someone
  // whose dashboard request failed was told, calmly and specifically, that they
  // had made no sales. A failure now says so instead.
  const isDemo = !loadFailed && (!metrics || (metrics.totalSales ?? 0) === 0);
  const activeMetrics = metrics ?? {};
  const activeChart = chartData;
  const activeTransactions = transactions;

  const metricCards = [
    { label: 'Total Sales', value: activeMetrics?.totalSales, icon: DollarSign, color: 'text-blue-600', bg: 'bg-blue-50', note: undefined },
    { label: 'Net Revenue', value: activeMetrics?.netRevenue, icon: TrendingUp, color: 'text-emerald-600', bg: 'bg-emerald-50', note: undefined },
    { label: 'Discounts Given', value: activeMetrics?.discountsGiven, icon: Percent, color: 'text-amber-600', bg: 'bg-amber-50', note: 'Tax deductible' },
    { label: 'Nonprofit Donations', value: activeMetrics?.nonprofitContributions, icon: Heart, color: 'text-rose-600', bg: 'bg-rose-50', note: 'Tax deductible' },
    { label: 'Processing Saved', value: activeMetrics?.processingFeesSaved, icon: Shield, color: 'text-indigo-600', bg: 'bg-indigo-50', note: undefined },
  ];

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      {loadFailed && (
        <div className="px-5 py-3 bg-red-50 border border-red-200 rounded-2xl">
          <p className="text-[10px] font-black uppercase tracking-widest text-red-700">
            Your dashboard could not be loaded — the figures below are not your sales
          </p>
        </div>
      )}

      {isDemo && (
        <div className="flex items-center gap-3 px-5 py-3 bg-amber-50 border border-amber-200 rounded-2xl w-fit">
          <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
          <p className="text-[10px] font-black uppercase tracking-widest text-amber-700">No sales yet — your live metrics appear here after your first sale</p>
        </div>
      )}

      {/* AI advisor CTA — real, data-grounded insights live in Margin Copilot; this is an honest prompt, not fabricated analysis */}
      <div className="bg-gradient-to-br from-[#7851A9]/5 to-[#CA9CE1]/5 border border-[#CA9CE1]/30 rounded-[1.5rem] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 bg-[#7851A9]/10 text-[#7851A9] rounded-xl flex items-center justify-center shrink-0">
            <Zap size={17} />
          </div>
          <div>
            <p className="text-sm font-black text-black">AI Advisor</p>
            <p className="text-[11px] text-slate-500 font-medium">
              {isDemo
                ? 'Insights activate after your first sales. Meanwhile, ask anything about pricing, margins, or the model.'
                : 'Ask about your pricing, margins, or growth — grounded in your own numbers.'}
            </p>
          </div>
        </div>
        <button
          onClick={() => onOpenAdvisor?.('How can I price my products for a healthy margin while maximizing the nonprofit donation under the Good Circles 10/10/1 model?')}
          className="shrink-0 px-5 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest bg-[#7851A9] text-white hover:bg-black transition-all"
        >
          Ask the AI Advisor →
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
        {metricCards.map((card, idx) => (
          <div key={idx} className="bg-white p-4 sm:p-6 rounded-[1.5rem] sm:rounded-[2rem] border border-slate-100 shadow-sm hover:shadow-md transition-all">
            <div className={`w-10 h-10 ${card.bg} ${card.color} rounded-xl flex items-center justify-center mb-4`}>
              <card.icon size={20} />
            </div>
            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">{card.label}</p>
            <p className="text-2xl font-black italic mt-1">${(card.value ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
            {card.note && <p className="text-[10px] font-bold text-emerald-500 uppercase tracking-widest mt-1">{card.note}</p>}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-8">
        <div className="lg:col-span-2 bg-white p-4 sm:p-8 rounded-[2rem] sm:rounded-[3rem] border border-slate-100 shadow-sm">
          <div className="flex justify-between items-center mb-8">
            <h3 className="text-xl font-black italic uppercase tracking-tighter">Revenue Velocity (30D)</h3>
            <div className="flex gap-2">
              <span className={`px-3 py-1 rounded-full text-[10px] font-black uppercase ${isDemo ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-600'}`}>
                {isDemo ? 'Awaiting first sale' : 'Live Data'}
              </span>
            </div>
          </div>
          <div className="h-48 sm:h-80">
            {activeChart.length > 0 && (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={activeChart}>
                <defs>
                  <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#7851A9" stopOpacity={0.1}/>
                    <stop offset="95%" stopColor="#7851A9" stopOpacity={0}/>
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis 
                  dataKey="date" 
                  axisLine={false} 
                  tickLine={false} 
                  tick={{ fontSize: 10, fontWeight: 800 }} 
                  tickFormatter={(val) => format(new Date(val), 'MMM d')}
                />
                <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fontWeight: 800 }} hide={window.innerWidth < 640} />
                <Tooltip 
                  contentStyle={{ borderRadius: '1.5rem', border: 'none', boxShadow: '0 20px 50px rgba(0,0,0,0.1)', padding: '1rem' }}
                  itemStyle={{ fontSize: '12px', fontWeight: 'bold' }}
                />
                <Area type="monotone" dataKey="revenue" stroke="#7851A9" strokeWidth={4} fillOpacity={1} fill="url(#colorRevenue)" />
              </AreaChart>
            </ResponsiveContainer>
            )}
          </div>

        </div>

        <div className="bg-white p-4 sm:p-8 rounded-[2rem] sm:rounded-[3rem] border border-slate-100 shadow-sm">
          <h3 className="text-xl font-black italic uppercase tracking-tighter mb-8">Recent Activity</h3>
          <div className="space-y-6">
            {activeTransactions.length === 0 ? (
              <p className="text-slate-400 text-sm italic py-12 text-center">No recent transactions.</p>
            ) : (
              activeTransactions.map((t, idx) => (
                <div key={idx} className="flex items-center gap-4 group">
                  <div className={`w-12 h-12 rounded-2xl flex items-center justify-center transition-all ${t.grossAmount > 0 ? 'bg-emerald-50 text-emerald-600 group-hover:bg-emerald-500 group-hover:text-white' : 'bg-slate-50 text-slate-400'}`}>
                    {t.grossAmount > 0 ? <ArrowUpRight size={20} /> : <ArrowDownRight size={20} />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-black truncate uppercase tracking-tight">{t.productService?.name || 'Platform Transaction'}</p>
                    <p className="text-[10px] font-medium text-slate-400">{format(new Date(t.createdAt), 'MMM d, h:mm a')}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-black italic">${t.grossAmount.toFixed(2)}</p>
                    <p className="text-[10px] font-black text-[#7851A9] uppercase">Net: ${t.merchantNet.toFixed(2)}</p>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
