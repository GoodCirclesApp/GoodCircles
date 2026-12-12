
import { useState, useEffect, useCallback } from 'react';
import { GovernanceProposal, User, ConsensusVote, WaivedFundLog } from '../types';
import { showToast } from './toast';
import { governanceService } from '../services/governanceService';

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

  useEffect(() => {
    localStorage.removeItem('gc_governance_proposals');
    localStorage.removeItem('gc_governance_seed');

    const savedLog = localStorage.getItem('gc_waived_funds_log');
    if (savedLog) setWaivedFundsLog(JSON.parse(savedLog));
  }, []);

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

  const logWaivedFunds = (log: Omit<WaivedFundLog, 'id' | 'timestamp'>) => {
    const newLog: WaivedFundLog = {
      ...log,
      id: `log-${Date.now()}`,
      timestamp: new Date().toISOString()
    };
    setWaivedFundsLog(prev => {
      const updated = [newLog, ...prev];
      localStorage.setItem('gc_waived_funds_log', JSON.stringify(updated));
      return updated;
    });
  };

  return {
    proposals,
    loadingProposals,
    refreshProposals,
    waivedFundsLog,
    castVote,
    createProposal,
    logWaivedFunds
  };
}
