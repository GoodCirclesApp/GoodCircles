import { apiClient } from './apiClient';
import { User, UserRole } from '../types';

export interface AuthResponse {
  user: User;
  token: string;
}

/**
 * The server sends relations (merchant, nonprofit, cdfiPartner); the client's
 * User type wants flat ids. getProfile has always done this; login and register
 * did not, because until 21 December they only returned { id, email, role }.
 */
function flattenUser(data: any): any {
  if (!data) return data;
  return {
    ...data,
    cdfiId: data.cdfiPartner?.id ?? data.cdfiId,
    merchantId: data.merchant?.id ?? data.merchantId,
    nonprofitId: data.nonprofit?.id ?? data.nonprofitId,
  };
}

export const authService = {
  /**
   * `totpCode` is sent only by accounts that have a second factor, and may be
   * either a 6-digit authenticator code or one of the account's recovery codes.
   * When one is required and absent the server answers 401 with
   * `totpRequired: true`, which apiClient carries on `err.details`.
   */
  async login(email: string, password?: string, totpCode?: string): Promise<AuthResponse> {
    const res = await apiClient.post<AuthResponse>('/auth/login', { email, password, totpCode });
    return { ...res, user: flattenUser(res.user) };
  },

  async register(userData: {
    email: string;
    name: string;
    role: UserRole;
    password?: string;
    // Nonprofit fields
    ein?: string;
    orgName?: string;
    missionStatement?: string;
    isReligiousOrganization?: boolean;
    groupExemptionNumber?: string;
    parentOrganizationEin?: string;
    // Merchant fields
    businessName?: string;
    businessType?: 'GOODS' | 'SERVICES' | 'BOTH';
    referralCode?: string;
    taxId?: string;
    physicalAddress?: string;
    physicalCity?: string;
    physicalState?: string;
    physicalZip?: string;
    agreementVersion?: string;
    // CDFI fields
    cdfiOrgName?: string;
    cdfiCertificationNumber?: string;
    lendingRegions?: string[];
    // Neighbor fields
    electedNonprofitId?: string;
    // Consent
    acceptedTermsVersion?: string;
    /** Founding invite code from an early-access link. */
    inviteCode?: string;
  }): Promise<AuthResponse> {
    const nameParts = (userData.name || '').trim().split(/\s+/);
    const firstName = nameParts[0] || 'Beta';
    const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : firstName;

    const res = await apiClient.post<AuthResponse>('/auth/register', {
      email: userData.email,
      password: userData.password,
      role: userData.role,
      firstName,
      lastName,
      businessName: userData.businessName,
      businessType: userData.businessType,
      referralCode: userData.referralCode,
      taxId: userData.taxId,
      physicalAddress: userData.physicalAddress,
      physicalCity: userData.physicalCity,
      physicalState: userData.physicalState,
      physicalZip: userData.physicalZip,
      agreementVersion: userData.agreementVersion,
      orgName: userData.orgName,
      ein: userData.ein,
      missionStatement: userData.missionStatement,
      isReligiousOrganization: userData.isReligiousOrganization,
      groupExemptionNumber: userData.groupExemptionNumber,
      parentOrganizationEin: userData.parentOrganizationEin,
      cdfiOrgName: userData.cdfiOrgName,
      cdfiCertificationNumber: userData.cdfiCertificationNumber,
      lendingRegions: userData.lendingRegions,
      electedNonprofitId: userData.electedNonprofitId,
      acceptedTermsVersion: userData.acceptedTermsVersion,
      inviteCode: userData.inviteCode,
    });
    return { ...res, user: flattenUser(res.user) };
  },

  /**
   * Begin self-service recovery.
   *
   * The server answers identically for a registered address, an unknown one and
   * a deactivated account, so nothing here can be used to discover which
   * addresses hold accounts. It rejects only a malformed address, which is worth
   * surfacing because the alternative is somebody waiting for mail that a typo
   * guaranteed would never arrive.
   */
  async forgotPassword(email: string): Promise<{ ok: boolean; message: string }> {
    return apiClient.post<{ ok: boolean; message: string }>('/auth/forgot-password', { email });
  },

  /** Check a reset link before asking anyone to type a new password twice. */
  async validateResetToken(token: string): Promise<{ ok: boolean }> {
    return apiClient.get<{ ok: boolean }>('/auth/reset-password/validate', { token });
  },

  /** Spend the link and set the password. Signs out every other device. */
  async resetPassword(token: string, password: string): Promise<{ success: boolean; note: string }> {
    return apiClient.post<{ success: boolean; note: string }>('/auth/reset-password', { token, password });
  },

  /** Follow the link from the confirmation email. The token is the proof, so no session is needed. */
  async verifyEmail(token: string): Promise<{ success: boolean; alreadyVerified: boolean; note: string }> {
    return apiClient.get<{ success: boolean; alreadyVerified: boolean; note: string }>(
      '/auth/verify-email',
      { token },
    );
  },

  /** Ask for another confirmation link. Requires a signed-in member by design. */
  async resendVerification(): Promise<{ ok: boolean; alreadyVerified: boolean; message: string }> {
    return apiClient.post<{ ok: boolean; alreadyVerified: boolean; message: string }>(
      '/auth/resend-verification',
      {},
    );
  },

  async verificationStatus(): Promise<{ verified: boolean; verifiedAt: string | null }> {
    return apiClient.get<{ verified: boolean; verifiedAt: string | null }>('/auth/verification-status');
  },

  async getProfile(): Promise<User> {
    const data = await apiClient.get<any>('/auth/profile');
    return flattenUser(data);
  },

  async updateProfile(userData: Partial<User>): Promise<User> {
    return apiClient.put<User>('/auth/profile', userData);
  },

  logout() {
    localStorage.removeItem('gc_auth_token');
    // The long-lived pass is a cookie this code cannot touch; the server ends it.
    // keepalive lets it finish even if the page is navigating away.
    fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(() => {});
    localStorage.removeItem('gc_session_user');
  },
};
