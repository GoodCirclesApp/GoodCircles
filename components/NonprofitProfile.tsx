
import React, { useState } from 'react';
import { Save, Globe, Mail, Phone, MapPin, ExternalLink } from 'lucide-react';
import { useGoodCirclesStore } from '../hooks/useGoodCirclesStore';
import { showToast } from '../hooks/toast';
import { nonprofitService } from '../services/nonprofitService';

export const NonprofitProfile: React.FC = () => {
  const { currentUser, updateUser } = useGoodCirclesStore();
  // Seeded from the organization's OWN record. This used to open with invented
  // placeholder data -- a stock mission, goodcircles.org as the website, a
  // (555) phone number and a San Francisco address -- presented as the record
  // the organization had saved.
  const np = (currentUser as any)?.nonprofit;
  const [formData, setFormData] = useState({
    orgName: np?.orgName || currentUser?.firstName || '',
    mission: np?.missionStatement || '',
  });
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      // Saves through the real endpoint. handleSave used to call
      // updateUser({ firstName }) and then toast "Profile updated
      // successfully!" -- so the mission statement, the field neighbours read
      // when choosing a cause, was discarded every time and the member was
      // told it had saved. A failure went to console.error and showed nothing.
      await nonprofitService.updateProfile({
        orgName: formData.orgName,
        missionStatement: formData.mission,
      } as any);
      await updateUser({ firstName: formData.orgName });
      showToast('Profile saved.', 'success');
    } catch (error: any) {
      showToast(error?.message || 'Your profile could not be saved. Please try again.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-12">
      <div className="bg-white p-12 rounded-[4rem] border border-slate-100 shadow-sm relative overflow-hidden">
        <div className="absolute top-0 right-0 p-16 opacity-5">
          <Globe size={200} />
        </div>
        <div className="flex flex-col md:flex-row items-center gap-10 relative z-10">
          <div className="relative">
            {/* A monogram, not a stock photograph. This used to render a random
                picsum.photos image seeded on the org name, which showed an
                unrelated photo as though it were the organization's own logo --
                on the page where a nonprofit presents itself to neighbours. */}
            <div className="w-32 h-32 bg-[#7851A9]/10 rounded-full border-4 border-white shadow-xl overflow-hidden flex items-center justify-center">
              <span className="text-3xl font-black italic uppercase tracking-tighter text-[#7851A9]">
                {(formData.orgName || '')
                  .split(/\s+/)
                  .filter(Boolean)
                  .slice(0, 2)
                  .map((w: string) => w[0]?.toUpperCase() ?? '')
                  .join('') || '—'}
              </span>
            </div>
            {/* No upload handler exists, so the camera affordance was an
                invitation to click something that does nothing. */}
          </div>
          <div className="text-center md:text-left">
            <h3 className="text-3xl font-black italic uppercase tracking-tighter mb-2">{formData.orgName}</h3>
            {/* Was the literal string "Verified Impact Partner" on every
                organization, verified or not. */}
            <p className="text-slate-400 text-xs font-medium uppercase tracking-widest">
              {np?.isVerified ? 'Verified Impact Partner' : 'Verification pending'}
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-10">
        <div className="space-y-8">
          <div className="space-y-2">
            <label htmlFor="nonprofitp-organization-name" className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-4">Organization Name</label>
            <input id="nonprofitp-organization-name" 
              type="text" 
              value={formData.orgName}
              onChange={(e) => setFormData({ ...formData, orgName: e.target.value })}
              className="w-full px-8 py-5 bg-white border border-slate-100 rounded-3xl text-sm font-bold focus:ring-2 focus:ring-[#7851A9] transition-all"
            />
          </div>
          <div className="space-y-2">
            <label htmlFor="nonprofitp-mission-statement" className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-4">Mission Statement</label>
            <textarea id="nonprofitp-mission-statement" 
              rows={4}
              value={formData.mission}
              onChange={(e) => setFormData({ ...formData, mission: e.target.value })}
              className="w-full px-8 py-5 bg-white border border-slate-100 rounded-3xl text-sm font-bold focus:ring-2 focus:ring-[#7851A9] transition-all resize-none italic"
            />
          </div>
        </div>

        <div className="space-y-8">
          {/* Website, contact email and phone used to be editable here and were
              dropped on save -- there are no columns for them on Nonprofit, so
              there was nowhere for them to go. Showing them as read-only facts
              rather than as fields that quietly discard what is typed. Adding
              them properly is a migration. */}
          <div className="space-y-2">
            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-4">Contact Email</label>
            <div className="relative">
              <Mail className="absolute left-6 top-1/2 -translate-y-1/2 text-slate-300" size={18} />
              <p className="w-full pl-16 pr-8 py-5 bg-slate-50 border border-slate-100 rounded-3xl text-sm font-bold text-slate-500">
                {currentUser?.email || '—'}
              </p>
            </div>
            <p className="text-[10px] text-slate-400 ml-4">Change this from your account settings.</p>
          </div>
        </div>
      </div>

      <div className="bg-slate-50 p-10 rounded-[3rem] border border-slate-100 flex flex-col md:flex-row items-center justify-between gap-6">
        <div className="flex items-center gap-6">
          <div className="p-4 bg-white rounded-2xl border border-slate-100 shadow-sm">
            <MapPin className="text-[#7851A9]" size={24} />
          </div>
          <div>
            <h4 className="text-sm font-black uppercase tracking-tight">Organization details</h4>
            <p className="text-xs text-slate-400 font-medium">Your EIN and address are held from registration.</p>
          </div>
        </div>
        <button 
          onClick={handleSave}
          disabled={saving}
          className="bg-black text-white px-12 py-5 rounded-2xl text-[10px] font-black uppercase tracking-widest shadow-xl hover:bg-[#7851A9] disabled:opacity-50 transition-all flex items-center gap-3"
        >
          <Save size={16} />
          {saving ? 'Saving…' : 'Save Profile'}
        </button>
      </div>
    </div>
  );
};
