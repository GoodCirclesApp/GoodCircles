
import { useState, useEffect, useCallback } from 'react';
import { GovernanceProposal, User, ConsensusVote, WaivedFundLog } from '../types';
import { showToast } from './toast';
import { governanceService } from '../services/governanceService';
import { apiClient } from '../services/apiClient';

export function useGovernanceStore(currentUser: User | null, onUpdateUser: (u: User) => void) {
  const [proposals, setProposals] = useState<GovernanceProposal[]>([]);
  const [waivedFundsLog, setWaivedFundsLog] = useState<WaivedFundLog[]>([]);

  const [loadingProposals, setLoadingProposals] = useState(false);
  const [policyId, setPolicyId] = useState<string | null>(null);

  /**
   * Proposals and votes come from the server now.
   *
   * They used to live in localStorage, which meant governance was private to one
   * browser: a proposal one neighbour created was invisible to everyone else, and
   * clearing site data erased it. The server already had the tables, the
   * double-vote protection, the expiry check and the quorum handling -- the client
   * simply never called any of it.
   *
   * The legacy localStorage keys are cleared on load so stale browser-only
   * proposals cannot linger beside the real ones and look equally valid.
   */
  const refreshProposals = useCallback(async () => {
    if (!currentUser) {
      setProposals([]);
      return;
    }
    setLoadingProposals(true);
    try {
      const rows = await governanceService.listProposals();
      setProposals(rows);
    } catch (err) {
      console.error('Failed to load governance proposals', err);
      showToast('Could not load proposals. Check your connection and try again.', 'error');
    } finally {
      setLoadingProposals(false);
    }
  }, [currentUser]);

  /**
   * The directed-funding ledger comes from the server now, for the same reason the
   * proposals do: a transparency ledger held in one browser is not a ledger. It
   * used to read gc_waived_funds_log, which nothing ever wrote, so the table was
   * permanently empty — true while there had been no sales, and silently false
   * from the first waived discount onwards.
   */
  useEffect(() => {
    localStorage.removeItem('gc_governance_proposals');
    localStorage.removeItem('gc_governance_seed');
    localStorage.removeItem('gc_waived_funds_log');

    if (!currentUser) {
      setWaivedFundsLog([]);
      return;
    }
    let cancelled = false;
    apiClient
      .get<WaivedFundLog[]>('/neighbor/directed-funding')
      .then(rows => { if (!cancelled) setWaivedFundsLog(Array.isArray(rows) ? rows : []); })
      .catch(err => {
        // Leave the table empty but say so, rather than letting a failed read
        // read as "nobody has directed any funding".
        console.error('Failed to load the directed funding ledger', err);
        if (!cancelled) showToast('Could not load the directed funding ledger.', 'error');
      });
    return () => { cancelled = true; };
  }, [currentUser]);

  useEffect(() => {
    void refreshProposals();
  }, [refreshProposals]);

  useEffect(() => {
    let cancelled = false;
    if (!currentUser) { setPolicyId(null); return; }
    governanceService
      .getPolicy()
      .then((p) => { if (!cancelled) setPolicyId(p.id); })
      .catch(() => { /* surfaced when a proposal is actually submitted */ });
    return () => { cancelled = true; };
  }, [currentUser]);

  const castVote = async (proposalId: string, direction: 'FOR' | 'AGAINST') => {
    if (!currentUser) return;
    try {
      await governanceService.castVote(proposalId, direction);
      // Re-read rather than guess: the server may have just closed the proposal on
      // reaching quorum, and it owns the tallies.
      await refreshProposals();
    } catch (err: any) {
      // The server rejects a second vote, a closed proposal and an expired one, each
      // with a specific reason. Show that reason instead of failing silently.
      showToast(err?.message || 'Your vote could not be recorded.', 'error');
    }
  };

  const createProposal = async (data: Partial<GovernanceProposal>) => {
    if (!currentUser) return;
    if (!policyId) {
      showToast('Governance is still loading. Try again in a moment.', 'error');
      return;
    }
    if (!data.title || data.title.trim().length < 5) {
      showToast('Give the proposal a title of at least 5 characters.', 'error');
      return;
    }
    if (!data.description || data.description.trim().length < 10) {
      showToast('Describe the proposal in at least 10 characters.', 'error');
      return;
    }
    try {
      await governanceService.createProposal({
        policyId,
        title: data.title.trim(),
        description: data.description.trim(),
        // Rate-change proposals carry their deltas; a community initiative carries none.
        proposedChanges: {},
        stakeAmount: data.stakeAmount ?? 0,
      });
      await refreshProposals();
      showToast('Proposal submitted.', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Your proposal could not be submitted.', 'error');
    }
  };

  // logWaivedFunds was removed on 26 December. Nothing ever called it, so the log
  // it wrote to could never gain an entry — and a waived discount is recorded by
  // checkout on the transaction itself, which is what the ledger now reads. A
  // client-side writer would only ever have produced a second, unverifiable
  // version of a number the platform exists to report.

  return {
    proposals,
    loadingProposals,
    refreshProposals,
    waivedFundsLog,
    castVote,
    createProposal
  };
}
