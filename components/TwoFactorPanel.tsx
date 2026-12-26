import React, { useEffect, useState } from 'react';
import { ShieldCheck, Smartphone, Copy, Check, AlertTriangle } from 'lucide-react';
import { adminService } from '../services/adminService';

/**
 * Two-factor enrolment for an administrator's own account.
 *
 * Deliberately its own component rather than a block inside AdminSettings: a
 * view-only admin is shown a "nothing here for you" panel on that screen, and
 * they still need to be able to protect their own account — a read-only account
 * can read every member record on the platform.
 *
 * The recovery codes are shown once. There is no "show them again" because they
 * are stored only as hashes, which is the point.
 */

interface Status {
  enabled: boolean;
  enabledAt: string | null;
  pendingSetup: boolean;
  remainingRecoveryCodes: number;
  encryptionConfigured: boolean;
}

export const TwoFactorPanel: React.FC = () => {
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [setup, setSetup] = useState<{ qrDataUrl: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [disableCode, setDisableCode] = useState('');
  const [confirmingDisable, setConfirmingDisable] = useState(false);

  const inputCls = 'w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20';

  const refresh = async () => {
    try {
      setStatus(await adminService.getTotpStatus());
      setLoadError(null);
    } catch (e: any) {
      // Say so rather than rendering an "off" state that was never read.
      setLoadError(e.message || 'Could not read your two-factor status.');
    }
  };

  useEffect(() => { refresh(); }, []);

  const begin = async () => {
    setBusy(true); setMsg(null);
    try {
      const res = await adminService.beginTotpEnrolment();
      setSetup({ qrDataUrl: res.qrDataUrl, secret: res.secret });
      setCode('');
    } catch (e: any) {
      setMsg({ ok: false, text: e.message || 'Could not start setup.' });
    } finally { setBusy(false); }
  };

  const confirm = async () => {
    setBusy(true); setMsg(null);
    try {
      const res = await adminService.confirmTotpEnrolment(code.trim());
      setRecoveryCodes(res.recoveryCodes);
      setSetup(null);
      setCode('');
      await refresh();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message || 'That code was not accepted.' });
    } finally { setBusy(false); }
  };

  const disable = async () => {
    setBusy(true); setMsg(null);
    try {
      await adminService.disableTotp(disableCode.trim());
      setDisableCode('');
      setConfirmingDisable(false);
      setMsg({ ok: true, text: 'Two-factor authentication is off. Your recovery codes have been retired.' });
      await refresh();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message || 'Could not turn it off.' });
    } finally { setBusy(false); }
  };

  const copyCodes = async () => {
    if (!recoveryCodes) return;
    try {
      await navigator.clipboard.writeText(recoveryCodes.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch { /* the codes are on screen to copy by hand */ }
  };

  return (
    <div className="bg-white p-6 rounded-2xl border border-slate-100 space-y-4">
      <div className="flex items-center gap-3 mb-2">
        <div className="p-2 bg-emerald-50 rounded-xl"><ShieldCheck className="w-4 h-4 text-emerald-600" /></div>
        <div>
          <h4 className="font-black text-base">Two-Factor Authentication</h4>
          <p className="text-xs text-slate-400">
            A code from your phone, on top of your password, for this account.
          </p>
        </div>
      </div>

      {loadError && (
        <div className="px-4 py-3 rounded-xl text-xs font-bold bg-amber-50 text-amber-800 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-px" />
          <span>{loadError}</span>
        </div>
      )}

      {msg && (
        <div className={`px-4 py-2 rounded-xl text-xs font-bold ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
          {msg.text}
        </div>
      )}

      {/* The recovery codes, shown once */}
      {recoveryCodes && (
        <div className="border-2 border-[#C2A76F] bg-[#FDFBF6] rounded-2xl p-5 space-y-3">
          <p className="font-black text-sm text-slate-900">Save these recovery codes now</p>
          <p className="text-xs text-slate-600 leading-relaxed">
            Each one signs you in once if you lose your phone. They are stored as hashes, so this
            is the only time they can be shown — if you lose them and your phone, nobody can let
            you back in.
          </p>
          <div className="grid grid-cols-2 gap-2 font-mono text-sm text-slate-800">
            {recoveryCodes.map(c => <div key={c} className="px-3 py-1.5 bg-white rounded-lg border border-slate-200">{c}</div>)}
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={copyCodes}
              className="px-4 py-2 bg-slate-900 text-white rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center gap-2"
            >
              {copied ? <><Check className="w-3 h-3" /> Copied</> : <><Copy className="w-3 h-3" /> Copy all</>}
            </button>
            <button
              onClick={() => setRecoveryCodes(null)}
              className="text-xs font-bold text-slate-500 hover:text-slate-800"
            >
              I have saved them
            </button>
          </div>
        </div>
      )}

      {!status && !loadError && <p className="text-sm text-slate-400 italic">Checking…</p>}

      {/* Off, and the key it needs is not configured */}
      {status && !status.enabled && !status.encryptionConfigured && (
        <div className="px-4 py-3 rounded-xl text-xs bg-slate-50 text-slate-600 leading-relaxed">
          Two-factor authentication needs <code className="font-mono">FIELD_ENCRYPTION_KEY</code> set
          in Railway before a secret can be stored safely. Until then this cannot be switched on.
        </div>
      )}

      {/* Off, and ready to enrol */}
      {status && !status.enabled && status.encryptionConfigured && !setup && (
        <div className="space-y-3">
          <p className="text-sm text-slate-600">
            Not on for this account. Your password alone opens the admin portal.
          </p>
          <button
            onClick={begin}
            disabled={busy}
            className="px-5 py-2.5 bg-emerald-600 text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-emerald-700 transition-colors disabled:opacity-50"
          >
            {busy ? 'Starting…' : 'Set up two-factor'}
          </button>
        </div>
      )}

      {/* Mid-enrolment: scan, then prove it works */}
      {setup && (
        <div className="space-y-4">
          <div className="flex items-start gap-5">
            <img
              src={setup.qrDataUrl}
              alt="Two-factor setup QR code"
              className="w-40 h-40 rounded-xl border border-slate-200 shrink-0"
            />
            <div className="space-y-2 text-xs text-slate-600 leading-relaxed">
              <p className="font-bold text-slate-900 flex items-center gap-2">
                <Smartphone className="w-3.5 h-3.5" /> Scan this in your authenticator app
              </p>
              <p>Google Authenticator, 1Password, Authy — any of them.</p>
              <p>Can't scan? Enter this key by hand:</p>
              <code className="block font-mono text-[11px] bg-slate-50 px-3 py-2 rounded-lg break-all border border-slate-200">
                {setup.secret}
              </code>
            </div>
          </div>

          <div>
            <label htmlFor="twofactorp-input" className="text-xs font-bold text-slate-500 uppercase tracking-wider">
              Enter the 6-digit code it shows
            </label>
            <input id="twofactorp-input"
              className={inputCls + ' mt-1 font-mono tracking-widest'}
              value={code}
              onChange={e => setCode(e.target.value)}
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="000000"
            />
            <p className="text-[11px] text-slate-500 mt-1.5">
              Nothing changes until this code is accepted, so a mis-scan cannot lock you out.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={confirm}
              disabled={busy || code.trim().length < 6}
              className="px-5 py-2.5 bg-emerald-600 text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-emerald-700 transition-colors disabled:opacity-50"
            >
              {busy ? 'Checking…' : 'Turn it on'}
            </button>
            <button onClick={() => { setSetup(null); setCode(''); }} className="text-xs font-bold text-slate-500 hover:text-slate-800">
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* On */}
      {status?.enabled && (
        <div className="space-y-3">
          <div className="px-4 py-3 rounded-xl bg-emerald-50 text-emerald-800 text-xs font-bold">
            On since {status.enabledAt ? new Date(status.enabledAt).toLocaleDateString() : 'recently'}
            {' · '}{status.remainingRecoveryCodes} recovery code{status.remainingRecoveryCodes === 1 ? '' : 's'} left
          </div>

          {status.remainingRecoveryCodes <= 2 && (
            <p className="text-xs text-amber-700 font-bold">
              Few recovery codes left. Turn two-factor off and set it up again to get a fresh set.
            </p>
          )}

          {!confirmingDisable ? (
            <button
              onClick={() => { setConfirmingDisable(true); setMsg(null); }}
              className="text-xs font-bold text-rose-600 hover:text-rose-800"
            >
              Turn off two-factor
            </button>
          ) : (
            <div className="space-y-2 border border-rose-100 bg-rose-50/50 rounded-xl p-4">
              <p className="text-xs text-slate-700 leading-relaxed">
                Enter a current code to turn it off. This is asked for on purpose: without it,
                anyone who got hold of a signed-in session could simply remove the protection.
              </p>
              <input aria-label="Current authentication code, to turn two-factor off"
                className={inputCls + ' font-mono tracking-widest bg-white'}
                value={disableCode}
                onChange={e => setDisableCode(e.target.value)}
                autoComplete="one-time-code"
                placeholder="000000"
              />
              <div className="flex items-center gap-3">
                <button
                  onClick={disable}
                  disabled={busy || disableCode.trim().length < 6}
                  className="px-4 py-2 bg-rose-600 text-white rounded-xl text-[10px] font-black uppercase tracking-widest disabled:opacity-50"
                >
                  {busy ? 'Working…' : 'Confirm'}
                </button>
                <button
                  onClick={() => { setConfirmingDisable(false); setDisableCode(''); }}
                  className="text-xs font-bold text-slate-500 hover:text-slate-800"
                >
                  Keep it on
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default TwoFactorPanel;
