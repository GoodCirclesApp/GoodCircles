import type { Role } from '../../lib/brand';

/** What a CDFI or municipal form hands to the confirmation screen. */
export interface ConfirmationData {
  role: Role;
  email: string;
  alreadyRequested?: boolean;
}
