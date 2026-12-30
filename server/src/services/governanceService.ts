import { prisma } from '../lib/prisma';
import { Decimal } from '@prisma/client/runtime/library';

const DEFAULT_PROPOSAL_DAYS = 14;
const DEFAULT_QUORUM = 10;

export class GovernanceService {
  // Ensure a global FiscalPolicy singleton exists
  static async getOrCreateGlobalPolicy() {
    let policy = await prisma.fiscalPolicy.findFirst({ where: { isGlobal: true } });
    if (!policy) {
      policy = await prisma.fiscalPolicy.create({
        data: { isGlobal: true, discountRate: 0.10, nonprofitRate: 0.10, platformRate: 0.01 },
      });
    }
    return policy;
  }

  static async getPolicy(regionId?: string) {
    if (regionId) {
      const regional = await prisma.fiscalPolicy.findUnique({ where: { regionId } });
      if (regional) return regional;
    }
    return this.getOrCreateGlobalPolicy();
  }

  static async createProposal(
    proposerId: string,
    policyId: string,
    title: string,
    description: string,
    proposedChanges: Record<string, unknown>,
    stakeAmount: number = 0
  ) {
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + DEFAULT_PROPOSAL_DAYS);

    return prisma.governanceProposal.create({
      data: {
        policyId,
        proposerId,
        title,
        description,
        proposedChanges: proposedChanges as any,
        stakeAmount: new Decimal(stakeAmount),
        quorum: DEFAULT_QUORUM,
        expiresAt,
      },
    });
  }

  static async castVoteByUser(proposalId: string, voterId: string, inFavor: boolean) {
    const proposal = await prisma.governanceProposal.findUnique({ where: { id: proposalId } });
    if (!proposal) throw new Error('Proposal not found');
    if (proposal.status !== 'OPEN') throw new Error('Proposal is not open for voting');
    if (new Date() > proposal.expiresAt) throw new Error('Proposal voting period has ended');

    // upsert is not ideal here but protects against double votes
    const existing = await prisma.proposalVote.findUnique({
      where: { proposalId_voterId: { proposalId, voterId } },
    });
    if (existing) throw new Error('You have already voted on this proposal');

    await prisma.proposalVote.create({ data: { proposalId, voterId, inFavor, voteWeight: 1 } });

    const updated = await prisma.governanceProposal.update({
      where: { id: proposalId },
      data: inFavor
        ? { votesFor: { increment: 1 } }
        : { votesAgainst: { increment: 1 } },
    });

    const totalVotes = updated.votesFor + updated.votesAgainst;
    if (totalVotes >= updated.quorum) {
      if (updated.votesFor > updated.votesAgainst) {
        await this.executeProposal(proposalId);
      } else {
        await prisma.governanceProposal.update({
          where: { id: proposalId },
          data: { status: 'REJECTED' },
        });
      }
    }

    return updated;
  }

  static async executeProposal(proposalId: string) {
    const proposal = await prisma.governanceProposal.findUnique({
      where: { id: proposalId },
      include: { policy: true },
    });
    if (!proposal) throw new Error('Proposal not found');

    const changes = proposal.proposedChanges as Record<string, unknown>;

    // Build policy update from proposed changes
    const policyUpdate: Record<string, unknown> = {};
    if (typeof changes.discountRate === 'number') policyUpdate.discountRate = changes.discountRate;
    if (typeof changes.nonprofitRate === 'number') policyUpdate.nonprofitRate = changes.nonprofitRate;
    if (typeof changes.platformRate === 'number') policyUpdate.platformRate = changes.platformRate;

    // Category overrides: merge with existing
    if (changes.category && typeof changes.category === 'string') {
      const existing = (proposal.policy.categoryOverrides as Record<string, unknown>) ?? {};
      existing[changes.category] = { ...((existing[changes.category] as object) ?? {}), ...changes };
      delete existing[changes.category as string];
      // Rebuild: spread the per-category keys from changes (excluding 'category')
      const { category, ...rateChanges } = changes;
      existing[category as string] = rateChanges;
      policyUpdate.categoryOverrides = existing;
    }

    // Conservation guard. splitRates.ts refuses to load if the three profit shares
    // do not total 1, precisely so the split can never silently stop adding up.
    // This path wrote discountRate / nonprofitRate / platformRate straight onto
    // FiscalPolicy with no such check, so a proposal that reached quorum could set
    // nonprofitRate to 0.5 and nothing would object. Validate the RESULTING policy,
    // not just the delta, because a proposal may change only one of the three.
    const resulting = {
      discountRate: Number(policyUpdate.discountRate ?? proposal.policy.discountRate),
      nonprofitRate: Number(policyUpdate.nonprofitRate ?? proposal.policy.nonprofitRate),
      platformRate: Number(policyUpdate.platformRate ?? proposal.policy.platformRate),
    };
    for (const [key, value] of Object.entries(resulting)) {
      if (!Number.isFinite(value) || value < 0 || value > 1) {
        throw new Error(
          `Proposal ${proposalId} rejected: ${key} of ${value} is outside 0..1`
        );
      }
    }
    // nonprofit + platform must leave the merchant a positive share of net profit.
    const claimed = resulting.nonprofitRate + resulting.platformRate;
    if (claimed >= 1) {
      throw new Error(
        `Proposal ${proposalId} rejected: nonprofitRate + platformRate = ${claimed}, ` +
        'which leaves the merchant nothing. The three profit shares must total 1.'
      );
    }

    // The same rule for PER-CATEGORY overrides. The block above validates only the three
    // top-level rates; categoryOverrides was written straight onto FiscalPolicy with no
    // check at all, so a proposal that reached quorum could give one category a 90%
    // nonprofit share and the merchant would owe more than the sale produced. The
    // merchant is the residual party everywhere, so an override is only well-formed if
    // it leaves that residual positive. Validate the RESULTING override set, including
    // categories this proposal did not touch.
    //
    // Proposals arrive with either naming convention -- the server model calls these
    // nonprofitRate / platformRate, the client's FiscalPolicy type calls the same two
    // donationRate / platformFeeRate -- so accept both rather than silently skipping an
    // override written under the other name.
    const resultingOverrides = (policyUpdate.categoryOverrides
      ?? proposal.policy.categoryOverrides
      ?? {}) as Record<string, Record<string, unknown>>;

    for (const [categoryName, override] of Object.entries(resultingOverrides)) {
      if (!override || typeof override !== 'object') continue;

      const numeric = (...names: string[]): number | undefined => {
        for (const name of names) {
          const value = override[name];
          if (typeof value === 'number') return value;
        }
        return undefined;
      };

      const overrideRates: Array<[string, number | undefined]> = [
        ['discountRate', numeric('discountRate')],
        ['nonprofitRate', numeric('nonprofitRate', 'donationRate')],
        ['platformRate', numeric('platformRate', 'platformFeeRate')],
      ];

      for (const [key, value] of overrideRates) {
        if (value === undefined) continue;
        if (!Number.isFinite(value) || value < 0 || value > 1) {
          throw new Error(
            `Proposal ${proposalId} rejected: category "${categoryName}" ${key} of ` +
            `${value} is outside 0..1`
          );
        }
      }

      // An override may set only one of the two; the untouched one falls back to the
      // policy-level rate, which is what the split would actually use.
      const categoryNonprofit = overrideRates[1][1] ?? resulting.nonprofitRate;
      const categoryPlatform = overrideRates[2][1] ?? resulting.platformRate;
      if (categoryNonprofit + categoryPlatform >= 1) {
        throw new Error(
          `Proposal ${proposalId} rejected: category "${categoryName}" claims ` +
          `${categoryNonprofit + categoryPlatform} of net profit between the nonprofit ` +
          'and the platform, which leaves the merchant nothing.'
        );
      }
    }

    await prisma.$transaction([
      prisma.fiscalPolicy.update({ where: { id: proposal.policyId }, data: policyUpdate }),
      prisma.governanceProposal.update({
        where: { id: proposalId },
        data: { status: 'PASSED', executedAt: new Date() },
      }),
    ]);
  }

  // Expire open proposals past their deadline (call from daily cron)
  static async expireStaleProposals() {
    return prisma.governanceProposal.updateMany({
      where: { status: 'OPEN', expiresAt: { lt: new Date() } },
      data: { status: 'EXPIRED' },
    });
  }

  /**
   * viewerId, when given, includes only that user's own vote on each proposal, so
   * the client can tell whether the signed-in user has already voted without
   * leaking the whole ballot. Without it the UI cannot know, would offer the vote
   * button again, and the user would meet "You have already voted" as an error.
   */
  static async getProposals(policyId?: string, status?: string, viewerId?: string) {
    return prisma.governanceProposal.findMany({
      where: {
        ...(policyId ? { policyId } : {}),
        ...(status ? { status } : {}),
      },
      include: {
        proposer: { select: { firstName: true, lastName: true, role: true } },
        _count: { select: { votes: true } },
        ...(viewerId
          ? { votes: { where: { voterId: viewerId }, select: { voterId: true, inFavor: true, voteWeight: true, createdAt: true } } }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
  }
}
