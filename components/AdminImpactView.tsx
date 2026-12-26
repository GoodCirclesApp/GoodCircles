import React, { useState, useEffect } from 'react';
import { ImpactDashboard } from './ImpactDashboard';
import { Shield, Activity, Lock } from 'lucide-react';
import { showToast } from '../hooks/toast';
import { apiClient } from '../services/apiClient';

export const AdminImpactView: React.FC = () => {
  const [regions, setRegions] = useState<any[]>([]);
  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showActivateModal, setShowActivateModal] = useState<string | null>(null);
  const [activationForm, setActivationForm] = useState({ name: '', email: '' });
  // The activation token used to be announced in a toast, which vanishes after
  // four seconds. A credential in a disappearing banner is both unusable — the
  // admin cannot copy it in time — and careless, since it sits in the page for
  // anyone looking over a shoulder with no way to dismiss it deliberately. It is
  // held here instead, shown once, copyable, and cleared by the admin.
  const [issuedToken, setIssuedToken] = useState<{ token: string; partner: string } | null>(null);

  useEffect(() => {
    fetchRegions();
  }, []);

  const fetchRegions = async () => {
    try {
      const data = await apiClient.get<any>('/admin/impact/regions');
      // Safety check: ensure we always have an array
      setRegions(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error('Failed to fetch regions:', err);
      setRegions([]);
    } finally {
      setLoading(false);
    }
  };

  const handleActivate = async (regionId: string) => {
    try {
      {
        const result = await apiClient.post<any>(
          `/admin/impact/municipal/${regionId}/activate`,
          activationForm,
        );
        if (result?.token) setIssuedToken({ token: result.token, partner: activationForm.name });
        showToast('Partnership activated.', 'success');
        setShowActivateModal(null);
        setActivationForm({ name: '', email: '' });
        fetchRegions();
      }
    } catch (err) {
      showToast('Failed to activate. Check console for details.', 'error');
    }
  };

  if (loading) return <div className="p-12 text-center font-black uppercase animate-pulse">Loading Admin Impact...</div>;

  return (
    <div className="max-w-7xl mx-auto p-8 space-y-12 font-sans">
      {issuedToken && (
        <div className="p-8 rounded-[2rem] border-2 border-[#C2A76F] bg-[#C2A76F]/10 space-y-4">
          <div className="flex items-start justify-between gap-6">
            <div>
              <p className="text-[10px] font-black uppercase tracking-widest text-[#9a7d3a]">
                Activation token{issuedToken.partner ? ` — ${issuedToken.partner}` : ''}
              </p>
              <p className="text-sm font-medium text-slate-600 mt-1">
                Shown once. Send it to the partner over a channel you trust, then dismiss it.
              </p>
            </div>
            <button
              onClick={() => setIssuedToken(null)}
              className="px-5 py-2.5 rounded-xl bg-black text-white text-[10px] font-black uppercase tracking-widest shrink-0"
            >
              Dismiss
            </button>
          </div>
          <div className="flex items-center gap-3">
            <code className="flex-1 px-5 py-4 rounded-xl bg-white border border-slate-200 font-mono text-sm break-all">
              {issuedToken.token}
            </code>
            <button
              onClick={() => { navigator.clipboard.writeText(issuedToken.token); showToast('Token copied.', 'info'); }}
              className="px-5 py-4 rounded-xl border-2 border-black text-[10px] font-black uppercase tracking-widest shrink-0"
            >
              Copy
            </button>
          </div>
        </div>
      )}

      {/* Header Section */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
        <div className="space-y-2">
          <h1 className="text-6xl font-black tracking-tighter italic uppercase">Regional Admin</h1>
          <p className="text-slate-500 font-medium">Manage regions and monitor impact.</p>
        </div>
        
        <div className="flex gap-4">
          <button 
            onClick={() => setSelectedRegionId(null)}
            className={`px-8 py-4 rounded-[2rem] text-[10px] font-black uppercase ${!selectedRegionId ? 'bg-[#7851A9] text-white' : 'bg-white border-2 border-black'}`}
          >
            Platform-Wide
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-12">
        {/* Sidebar: Regions List */}
        <div className="lg:col-span-1 space-y-8">
          <h2 className="text-2xl font-black italic uppercase">Regions</h2>
          <div className="space-y-4">
            {regions.length === 0 ? (
              <p className="text-slate-400 text-sm">No regions found.</p>
            ) : (
              regions.map(region => (
                <div 
                  key={region?.id || Math.random()} 
                  onClick={() => setSelectedRegionId(region?.id)}
                  className={`bg-white border-2 rounded-[2rem] p-6 cursor-pointer transition-all ${selectedRegionId === region?.id ? 'border-[#7851A9]' : 'border-black'}`}
                >
                  <div className="flex justify-between items-center">
                    <div>
                      <h3 className="text-xl font-black uppercase">{region?.name || 'Unnamed Region'}</h3>
                      <p className="text-[10px] text-slate-400">{region?.cityName || 'Unknown City'}</p>
                    </div>
                    {region?.partner?.isActive ? <Shield className="text-emerald-500" /> : <Lock className="text-slate-300" />}
                  </div>
                  
                  {/* Safety-wrapped metrics */}
                  <div className="flex justify-between pt-4 border-t mt-4">
                    <div className="text-center flex-1">
                      <p className="text-[10px] uppercase text-slate-400">Merchants</p>
                      <p className="font-black">{region?.metrics?.[0]?.merchantsActive || 0}</p>
                    </div>
                    <div className="text-center flex-1">
                      <p className="text-[10px] uppercase text-slate-400">GTV</p>
                      <p className="font-black">${Math.round((region?.metrics?.[0]?.totalGtv || 0) / 1000)}k</p>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Main Dashboard Section */}
        <div className="lg:col-span-3 bg-slate-50 rounded-[2rem] p-4 min-h-[400px]">
          {/* We only show the dashboard if we aren't loading, to prevent crashes */}
          <ImpactDashboard regionId={selectedRegionId || undefined} />
        </div>
      </div>
    </div>
  );
};
