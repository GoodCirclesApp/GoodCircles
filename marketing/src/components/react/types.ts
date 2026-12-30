import type { Role } from '../../lib/brand';

export interface ConfirmationData {
  position?: number;
  inviteCode?: string;
  role: Role;
  email: string;
  overflow?: boolean;
  alreadyRegistered?: boolean;
  /**
   * CDFI and municipal partners are activated by an admin after a meeting, so
   * their forms record a request to meet rather than creating an account.
   * There is no position and no invite code to show for these.
   */
  briefingRequested?: boolean;
  alreadyRequested?: boolean;
}
