/**
 * The Merchant Services Agreement members can read and download.
 *
 * The version is stored against a merchant when they accept, so it must match
 * the document. Change it here and in legal/build.py together; a test checks.
 * Accounts showing "1.0" accepted before any document existed.
 */
export const MERCHANT_AGREEMENT = {
  version: '2027-01-01',
  page: '/legal/merchant-services-agreement.html',
  pdf: '/legal/merchant-services-agreement.pdf',
};
