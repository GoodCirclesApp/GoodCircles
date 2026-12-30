import React, { useState } from 'react';
import { Mail, Send, Eye } from 'lucide-react';
import { apiClient } from '../services/apiClient';

type Scope = 'MISSISSIPPI' | 'OUT_OF_STATE';
interface Person { id: string; email: string; role: string; city?: string | null; state?: string | null; zipCode?: string | null; blocked?: boolean }
interface Preview {
  counts: { mississippi: number; outOfState: number; unknown: number; partners: number };
  unresolved: Person[];
  recipients: Person[];
}
interface Outcome { sent: number; failed: number; blocked: number; results: { email: string; status: string; error?: string }[] }

const LABEL: Record<Scope, { title: string; what: string }> = {
  MISSISSIPPI:  { title: 'Mississippi',   what: 'the invitation to create an account' },
  OUT_OF_STATE: { title: 'Out of state',  what: 'the note that we are not in their state yet' },
};

const other = (s: Scope): Scope => (s === 'MISSISSIPPI' ? 'OUT_OF_STATE' : 'MISSISSIPPI');

const BlockedNote = ({ p }: { p: Person }) => p.blocked
  ? <span className="font-bold text-rose-700"> · blocked, will not be sent. See Email Delivery</span> : null;

const where = (p: Person) => [p.city, p.state, p.zipCode].filter(Boolean).join(' ') || 'no location given';

/**
 * Sends the two closing emails to the waitlist.
 *
 * Checking always comes first: Send stays unavailable until the list of names
 * has been read, and it sends to exactly the people who were on that list --
 * their ids are passed back -- so nobody can be added between looking and
 * sending. Anyone already emailed is left out by the server.
 */
export const WaitlistSendPanel: React.FC = () => {
  const [previews, setPreviews] = useState<Partial<Record<Scope, Preview>>>({});
  const [outcomes, setOutcomes] = useState<Partial<Record<Scope, Outcome>>>({});
  const [confirming, setConfirming] = useState<Scope | null>(null);
  // Where the admin has put people, by id. Their choice beats what is on record.
  const [placed, setPlaced] = useState<Record<string, Scope>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = async () => {
    setBusy(true); setError(null); setConfirming(null);
    try {
      const ask = (scope: Scope) => apiClient.post<Preview>('/waitlist/admin/send-invites', { dryRun: true, scope });
      const [ms, out] = await Promise.all([ask('MISSISSIPPI'), ask('OUT_OF_STATE')]);
      setPreviews({ MISSISSIPPI: ms, OUT_OF_STATE: out });
      setOutcomes({});
      setPlaced({});
    } catch (e: any) {
      setPreviews({});
      setError(e?.message || 'Could not read the list. Nothing was sent.');
    } finally { setBusy(false); }
  };

  const unresolved = previews.MISSISSIPPI?.unresolved ?? [];
  const onRecord: Record<Scope, Person[]> = {
    MISSISSIPPI: previews.MISSISSIPPI?.recipients ?? [],
    OUT_OF_STATE: previews.OUT_OF_STATE?.recipients ?? [],
  };
  const everyone = [...onRecord.MISSISSIPPI, ...onRecord.OUT_OF_STATE, ...unresolved];
  const listFor = (scope: Scope) => [
    ...onRecord[scope].filter((p) => (placed[p.id] ?? scope) === scope),
    ...everyone.filter((p) => placed[p.id] === scope && !onRecord[scope].includes(p)),
  ];
  // Once either list has gone out, or a send is being confirmed, nobody moves.
  const locked = busy || confirming !== null || Object.keys(outcomes).length > 0;
  const waiting = unresolved.filter((p) => !placed[p.id]);

  const send = async (scope: Scope) => {
    const ids = listFor(scope).map((r) => r.id);
    const byHand = everyone.filter((p) => placed[p.id] === scope).map((p) => p.id);
    setBusy(true); setError(null); setConfirming(null);
    try {
      const res = await apiClient.post<Outcome>('/waitlist/admin/send-invites', { scope, ids, placed: byHand });
      setOutcomes((o) => ({ ...o, [scope]: res }));
    } catch (e: any) {
      setError(`${e?.message || 'The send did not finish.'} Check the list again to see who is still waiting.`);
    } finally { setBusy(false); }
  };

  const any = previews.MISSISSIPPI;

  return (
    <div className="bg-white rounded-2xl border border-slate-100 p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-black text-slate-900 flex items-center gap-2"><Mail className="w-4 h-4" /> Email the waitlist</h3>
          <p className="text-sm text-slate-500 mt-1">Check the list first. Checking sends nothing.</p>
        </div>
        <button onClick={check} disabled={busy}
          className="flex items-center gap-2 px-4 py-2 bg-slate-800 text-white rounded-xl text-xs font-bold hover:bg-slate-700 disabled:opacity-50">
          <Eye className="w-3.5 h-3.5" /> {busy ? 'Working…' : any ? 'Check again' : 'Check who gets what'}
        </button>
      </div>

      {error && <p role="alert" className="text-sm font-semibold text-rose-700 bg-rose-50 rounded-xl px-4 py-3">{error}</p>}

      {any && (
        <div className="grid md:grid-cols-2 gap-4">
          {(['MISSISSIPPI', 'OUT_OF_STATE'] as Scope[]).map((scope) => {
            const list = listFor(scope);
            const done = outcomes[scope];
            return (
              <div key={scope} className="border border-slate-200 rounded-xl p-4 space-y-3">
                <div>
                  <div className="font-bold text-slate-900">{LABEL[scope].title}: {list.length}</div>
                  <div className="text-xs text-slate-500">They get {LABEL[scope].what}.</div>
                </div>
                <ul className="text-xs text-slate-600 max-h-56 overflow-y-auto space-y-1">
                  {list.map((p) => (
                    <li key={p.id} className="flex items-start justify-between gap-3">
                      <span className="min-w-0 break-words">
                        <span className="font-medium">{p.email}</span> · {p.role.toLowerCase()} · {where(p)}
                        {placed[p.id] && !unresolved.includes(p) && <span className="font-bold text-slate-900"> · moved by you</span>}
                        <BlockedNote p={p} />
                      </span>
                      {!unresolved.includes(p) && (
                        <button disabled={locked} aria-label={`Move ${p.email} to ${LABEL[other(scope)].title}`}
                          onClick={() => setPlaced((m) => { const n = { ...m }; if (onRecord[other(scope)].includes(p)) delete n[p.id]; else n[p.id] = other(scope); return n; })}
                          className="shrink-0 font-bold text-slate-700 underline disabled:opacity-40">
                          Move to {scope === 'MISSISSIPPI' ? 'out of state' : 'Mississippi'}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
                {done ? (
                  <div className="text-sm font-semibold text-slate-800" role="status">
                    Sent {done.sent}.{done.blocked > 0 && ` Blocked, not sent: ${done.blocked}.`}{done.failed > 0 && ` Failed: ${done.failed}.`}
                    {done.results.filter((r) => r.status !== 'SENT').map((r) => (
                      <div key={r.email} className="text-xs text-rose-700 font-normal">{r.email}: {r.error}</div>
                    ))}
                  </div>
                ) : confirming === scope ? (
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => send(scope)} disabled={busy} className="px-4 py-2 bg-emerald-600 text-white rounded-xl text-xs font-bold disabled:opacity-50">
                      Yes, email {list.length} {list.length === 1 ? 'person' : 'people'} now
                    </button>
                    <button onClick={() => setConfirming(null)} className="px-4 py-2 bg-slate-100 text-slate-600 rounded-xl text-xs font-bold">Cancel</button>
                  </div>
                ) : (
                  <button onClick={() => setConfirming(scope)} disabled={busy || list.length === 0}
                    className="flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded-xl text-xs font-bold disabled:opacity-40">
                    <Send className="w-3.5 h-3.5" /> Send to {scope === 'MISSISSIPPI' ? 'Mississippi' : 'out of state'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {unresolved.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-900">
          <div className="font-bold text-sm mb-1">
            {waiting.length > 0 ? `Your call: ${waiting.length} still to place` : 'Everyone has been placed'}
          </div>
          <p className="mb-3">
            They gave no state, or their state and ZIP disagree. Choose where each one belongs.
            Anyone you leave unplaced is not emailed.
          </p>
          <ul className="space-y-2">
            {unresolved.map((p) => {
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-2">
                  <span className="flex-1 min-w-[16rem]"><span className="font-medium">{p.email}</span> · {p.role.toLowerCase()} · {where(p)}<BlockedNote p={p} /></span>
                  {(['MISSISSIPPI', 'OUT_OF_STATE'] as Scope[]).map((scope) => {
                    const on = placed[p.id] === scope;
                    return (
                      <button key={scope} aria-pressed={on} disabled={locked}
                        aria-label={`${LABEL[scope].title}: ${p.email}`}
                        onClick={() => setPlaced((m) => { const n = { ...m }; if (on) delete n[p.id]; else n[p.id] = scope; return n; })}
                        className={`px-3 py-1.5 rounded-lg font-bold border disabled:opacity-50 ${on ? 'bg-amber-900 text-white border-amber-900' : 'bg-white text-amber-900 border-amber-300'}`}>
                        {LABEL[scope].title}
                      </button>
                    );
                  })}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {any && any.counts.partners > 0 && (
        <p className="text-xs text-slate-500">Also left out: {any.counts.partners} CDFI or municipal contact{any.counts.partners === 1 ? '' : 's'}, who join after a meeting.</p>
      )}
    </div>
  );
};
