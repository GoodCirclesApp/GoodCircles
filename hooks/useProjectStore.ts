
import { useState, useEffect } from 'react';
import { CommunityProject, User } from '../types';
import { neighborService } from '../services/neighborService';

export function useProjectStore(currentUser: User | null, onUpdateUser: (u: User) => void) {
  const [projects, setProjects] = useState<CommunityProject[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    fetchInitiatives();
  }, []);

  const fetchInitiatives = async () => {
    setIsLoading(true);
    try {
      const initiatives = await neighborService.listInitiatives();
      setProjects(initiatives.map(i => ({
        id: i.id,
        name: i.title,
        description: i.description || '',
        // No stock photo stand-in: an initiative shows a placeholder until a real image exists.
        imageUrl: undefined,
        goalAmount: i.fundingGoal,
        currentAmount: i.currentFunding || 0,
        nonprofitId: i.nonprofitId || '',
        nonprofitName: i.nonprofit?.orgName || 'Community Fund',
        status: i.isActive ? 'ACTIVE' : 'COMPLETED',
        votes: 0 // Backend doesn't have votes yet, we'll keep it local for now
      })));
    } catch (error) {
      console.error('Failed to fetch initiatives:', error);
    } finally {
      setIsLoading(false);
    }
  };

  /**
   * voteOnProject and contributeToProject were removed on 26 December.
   *
   * Neither was called by anything, and both would have done real damage the
   * moment they were wired to a button.
   *
   * voteOnProject incremented a vote count that exists only in this array —
   * `votes` is initialised to 0 above with the note that the backend has no votes
   * — then deducted 100 impact points through onUpdateUser, which DOES persist
   * (authService.updateProfile writes to the server). A member would have paid
   * 100 real points for a vote that was never recorded anywhere, and been told
   * "Priority Vote Recorded. You have influenced the community funding queue."
   *
   * contributeToProject was worse. It added the contributed amount straight onto
   * the initiative's currentAmount in local state, with no payment and no server
   * call, so the funding bar moved on the strength of a number the client made
   * up. That is precisely the forgery the server's waive-discount route was
   * deliberately closed against: currentFunding is rendered with a dollar total
   * and a progress bar, and it is the number the platform exists to report.
   *
   * Voting and contributing come back when the server can record them.
   */

  return {
    projects,
    isLoading,
    refresh: fetchInitiatives
  };
}
