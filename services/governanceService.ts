import { apiClient } from './apiClient';
import { GovernanceProposal, ConsensusVote } from '../types';

/**
 * Governance against the server, not the browser.
 *
 * WHAT THIS REPLACED: useGovernanceStore kept proposals and votes in
 * localStorage. The server already had GovernanceProposal and ProposalVote
 * tables, a GovernanceService with double-vote protection, expiry and quorum
 * handling, and live endpoints at /governance/* -- none of which the client ever
 * called. So governance was a private notepad: a neighbour could create a
 * proposal and vote on it, and nobody else would ever see either. Two people
 * each saw their own separate "community" governance, and clearing browser data
 * erased it. On a platform whose proposition includes community governance, that
 * is the most misleading thing it could have been.
 *
 * Two behaviour changes worth knowing, both toward the server being right:
 *
 * 1. Votes are one person, one vote. The old client code weighted a vote by
 *    `currentUser.impactScore || 10`, which the server does not do -- it records
 *    voteWeight 1 and increments by 1. Weighting by a score the client reports
 *    would also be trivially gameable.
 * 2. The stake is no longer deducted in the browser. The old code subtracted
 *    impactPoints locally, which changed a number on screen and nothing else.
 *    stakeAmount is sent to the server and recorded on the proposal; actually
 *    debiting a stake is a server concern and is not implemented yet, so the
 *    client no longer pretends to do it.
 */

const RATE_KEYS = ['discountRate', 'nonprofitRate', 'platformRate'] as const;

export interface FiscalPolicyDto {
  id: string;
  isGlobal: boolean;
  discountRate: string | number;
  nonprofitRate: string | number;
  platformRate: string | number;
}

/** Shape the server actually returns from GET /governance/proposals. */
interface ServerProposal {
  id: string;
  policyId: string;
  proposerId: string;
  proposer?: { firstName?: string | null; lastName?: string | null } | null;
  title: string;
  description: string;
  proposedChanges: Record<string, unknown> | null;
  stakeAmount: string | number;
  status: string;
  votesFor: number;
  votesAgainst: number;
  quorum: number;
  expiresAt: string;
  votes?: Array<{ voterId: string; inFavor: boolean; voteWeight?: number; createdAt?: string }>;
}

/**
 * A proposal that changes one of the three rates is a RATE_ADJUSTMENT; anything
 * else is a community initiative. The server has no `type` column, so this is
 * derived from what the proposal actually proposes rather than invented.
 */
function deriveType(changes: Record<string, unknown> | null): GovernanceProposal['type'] {
  if (changes && RATE_KEYS.some((k) => typeof changes[k] === 'number')) return 'RATE_ADJUSTMENT';
  return 'STREET_INITIATIVE';
}

function mapProposal(p: ServerProposal): GovernanceProposal {
  const votes: ConsensusVote[] = (p.votes ?? []).map((v) => ({
    userId: v.voterId,
    weight: v.voteWeight ?? 1,
    vote: v.inFavor ? 'FOR' : 'AGAINST',
    timestamp: v.createdAt ?? new Date().toISOString(),
  }));

  const proposerName =
    [p.proposer?.firstName, p.proposer?.lastName].filter(Boolean).join(' ').trim() || 'A neighbour';

  return {
    id: p.id,
    type: deriveType(p.proposedChanges),
    title: p.title,
    description: p.description,
    proposerId: p.proposerId,
    proposerName,
    stakeAmount: Number(p.stakeAmount ?? 0),
    votesFor: p.votesFor,
    votesAgainst: p.votesAgainst,
    // Server statuses are OPEN / PASSED / REJECTED; the UI calls OPEN "VOTING".
    status: p.status === 'OPEN' ? 'VOTING' : p.status === 'PASSED' ? 'PASSED' : 'REJECTED',
    expiryDate: p.expiresAt,
    // A RATIO for display. Deliberately NOT the server's `quorum`, which is a vote
    // COUNT -- putting a count here would render "Goal: 500%". The server's rule is
    // a simple majority once quorum is reached, hence 0.51.
    consensusThreshold: 0.51,
    quorumVotes: p.quorum,
    votes,
  };
}

export const governanceService = {
  getPolicy: async (regionId?: string): Promise<FiscalPolicyDto> => {
    const q = regionId ? `?regionId=${encodeURIComponent(regionId)}` : '';
    return apiClient.get<FiscalPolicyDto>(`/governance/policy${q}`);
  },

  listProposals: async (): Promise<GovernanceProposal[]> => {
    const rows = await apiClient.get<ServerProposal[]>('/governance/proposals');
    return (rows ?? []).map(mapProposal);
  },

  createProposal: async (input: {
    policyId: string;
    title: string;
    description: string;
    proposedChanges?: Record<string, unknown>;
    stakeAmount?: number;
  }): Promise<GovernanceProposal> => {
    const created = await apiClient.post<ServerProposal>('/governance/proposals', {
      policyId: input.policyId,
      title: input.title,
      description: input.description,
      proposedChanges: input.proposedChanges ?? {},
      stakeAmount: input.stakeAmount ?? 0,
    });
    return mapProposal(created);
  },

  castVote: async (proposalId: string, direction: 'FOR' | 'AGAINST'): Promise<void> => {
    await apiClient.post(`/governance/proposals/${proposalId}/vote`, {
      inFavor: direction === 'FOR',
    });
  },
};
