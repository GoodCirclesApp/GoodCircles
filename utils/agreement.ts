/**
 * The Merchant Services Agreement members can read and download.
 *
 * The version is stored against a merchant when they accept, so it must match
 * the document. Change it here and in legal/build.py together; a test checks.
 * Accounts showing "1.0" accepted before any document existed;
 * "2027-01-01" was the first wording, live for part of December 31, 2026.
 */
export const MERCHANT_AGREEMENT = {
  version: '2',
  page: '/legal/merchant-services-agreement.html',
  pdf: '/legal/merchant-services-agreement.pdf',
};
