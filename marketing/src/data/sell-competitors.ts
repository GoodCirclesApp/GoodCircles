// Single source of truth for the merchant-acquisition ("/sell") funnel.
//
// GOOD CIRCLES MATH — mirrors the production engine exactly
// (server/src/services/transactionService.ts calculateDistribution +
//  server/src/lib/splitRates.ts), verified 2026-06-22:
//   • consumer pays list × 0.90 (the ~10% saving is a real price reduction the
//     merchant funds — default discountMode = PRICE_REDUCTION);
//   • net profit  = (0.90 × list) − COGS;
//   • of net profit: nonprofit 10%, platform 1%, merchant keeps 89% (residual);
//   • the customer discount AND the nonprofit donation are both deductible through
//     the commercial co-venture, so both reduce the merchant's taxable income;
//   • NO merchant card cost (the customer pays credit card processing if they use a
//     card), NO platform commission on the sale, and NO ad spend (demand comes from
//     nonprofit supporters). Comparisons run to AFTER-TAX profit + total local value.
//
// ACCURACY CONTRACT (see src/data/site.ts): shoppers save ~10%; a nonprofit gets
// 10% of the merchant's NET PROFIT; merchants keep 89% of profit on a 1% fee.
//
// HONESTY NOTE: Good Circles does NOT out-earn every competitor on raw per-sale
// cash. It clearly wins vs high-extraction platforms (delivery apps, Groupon,
// Amazon, lead-gen). Against genuinely low-fee channels (Etsy base, Mercari,
// a merchant's own store) the merchant's take-home is comparable or slightly
// lower — the difference is REDISTRIBUTED to the customer (~10% saving) and the
// community (the charitable share), instead of vanishing to a platform. Pages
// must frame each competitor on the truthful axis. Never claim a universal
// per-sale win.

// The sentence that must accompany any competitor percentage on the site.
//
// Our 1% is taken from NET PROFIT; theirs is taken from the SALE. Putting "1%"
// beside "30%" without saying so invites a merchant to compare two numbers that
// are not the same kind of thing — and a merchant who works that out alone
// trusts the rest of the page less.
export const FEE_COMPARISON_CAVEAT =
  'These platforms charge a percentage of the whole sale. Good Circles charges 1% of net profit, so the figures are not the same measure and should not be read as a like-for-like difference.';

export const CONSUMER_DISCOUNT = 0.1; // ~10% the customer saves (lowers taxable revenue)
export const NONPROFIT_RATE = 0.1; // 10% of net profit → chosen nonprofit (deductible)
export const PLATFORM_RATE = 0.01; // 1% of net profit → Good Circles
export const MERCHANT_PROFIT_RATE = 0.89; // of net profit → merchant
export const DEFAULT_TAX_RATE = 0.25; // illustrative combined marginal rate (editable)
// No merchant card cost on Good Circles — the customer pays credit card processing
// if they choose to pay by card. No platform commission on the sale, no ad spend.

export const round2 = (n: number) => Math.round(n * 100) / 100;

export interface GcResult {
  listPrice: number;
  customerPays: number;
  customerSaves: number;
  netProfit: number;
  donation: number;
  platformFee: number;
  preTaxProfit: number;
  tax: number;
  afterTaxProfit: number;
  communityFunded: number;
  afterTaxCostOfGiving: number;
  totalLocalValue: number;
}

/** Good Circles per-sale accounting. Revenue is the list price; the customer
 *  discount and the deductible nonprofit donation both reduce taxable income.
 *  No card-processing or ad cost to the merchant. */
export function goodCircles(price: number, cogs: number, taxRate: number = DEFAULT_TAX_RATE): GcResult {
  const customerSaves = round2(price * CONSUMER_DISCOUNT);
  const customerPays = round2(price - customerSaves);
  const netProfit = round2(customerPays - cogs);
  const donation = round2(netProfit * NONPROFIT_RATE);
  const platformFee = round2(netProfit * PLATFORM_RATE);
  const preTaxProfit = round2(customerPays - cogs - donation - platformFee);
  const afterTaxProfit = round2(preTaxProfit * (1 - taxRate));
  const tax = round2(preTaxProfit - afterTaxProfit);
  const afterTaxCostOfGiving = round2((customerSaves + donation) * (1 - taxRate));
  const totalLocalValue = round2(afterTaxProfit + customerSaves + donation);
  return {
    listPrice: price, customerPays, customerSaves, netProfit, donation, platformFee,
    preTaxProfit, tax, afterTaxProfit, communityFunded: donation, afterTaxCostOfGiving, totalLocalValue,
  };
}

export interface CompResult {
  fee: number; marketing: number; preTaxProfit: number; tax: number;
  afterTaxProfit: number; totalLocalValue: number;
}

/** Competitor per-sale accounting at an all-in fee rate (+ optional ad spend). */
export function competitor(
  price: number, cogs: number, feePct: number,
  taxRate: number = DEFAULT_TAX_RATE, marketingPct: number = 0,
): CompResult {
  const fee = round2(price * (feePct / 100));
  const marketing = round2(price * (marketingPct / 100));
  const preTaxProfit = round2(price - cogs - fee - marketing);
  const afterTaxProfit = round2(preTaxProfit * (1 - taxRate));
  const tax = round2(preTaxProfit - afterTaxProfit);
  return { fee, marketing, preTaxProfit, tax, afterTaxProfit, totalLocalValue: afterTaxProfit };
}

// --- Lead-generation model (Thumbtack, Angi) -------------------------------
// Pay-per-lead, no commission: you buy shared leads and are charged whether or
// not you win. Cost to win ONE job = cost-per-lead ÷ close-rate, and the lead
// fees for the jobs you LOST are pure waste. This cost is independent of job
// value, so it is brutal on lower-value jobs and can exceed the job entirely.
export interface LeadGenResult {
  winCost: number; // total lead spend to win one job
  leadsPerWin: number; // leads paid for per job won
  wastedOnLosses: number; // lead spend on the jobs you didn't win
  preTaxProfit: number;
  tax: number;
  afterTaxProfit: number;
  totalLocalValue: number;
}
export function leadGen(
  jobValue: number, cogs: number, costPerLead: number, closeRatePct: number,
  taxRate: number = DEFAULT_TAX_RATE,
): LeadGenResult {
  const leadsPerWin = closeRatePct > 0 ? round2(100 / closeRatePct) : 0;
  const winCost = round2(costPerLead * leadsPerWin);
  const preTaxProfit = round2(jobValue - cogs - winCost);
  const afterTaxProfit = round2(preTaxProfit * (1 - taxRate));
  const tax = round2(preTaxProfit - afterTaxProfit);
  return {
    winCost, leadsPerWin, wastedOnLosses: round2(winCost - costPerLead),
    preTaxProfit, tax, afterTaxProfit, totalLocalValue: afterTaxProfit,
  };
}

// Lead-gen calculator presets (reported ranges — pros set their own; sources:
// help.thumbtack.com/article/pay-for-leads; Angi has no official price list,
// figures are reported). Verified 2026-06-22.
export const LEAD_GEN_PLATFORMS = [
  { key: "thumbtack", label: "Thumbtack", cpl: 30, close: 20, note: "pay per lead, shared with ~4–5 pros, charged win or lose; pros set their own lead prices and Thumbtack publishes no rate card (contractor-reported CPL ~$25–75 in most trades, $8–150+ overall)" },
  { key: "angi", label: "Angi", cpl: 45, close: 20, note: "leads + membership on annual contracts; Angi publishes no rate card (contractor-reported CPL ~$15–85, $100+ in some trades, plus ~$300/yr membership)" },
  { key: "other", label: "Other lead-gen (HomeAdvisor, etc.)", cpl: 35, close: 20, note: "pay per shared lead — set your own numbers" },
];

// --- Subscription / booking model (Vagaro, StyleSeat, Booksy) --------------
// Salon/local-services booking software: a monthly subscription + payment
// processing, and (StyleSeat/Booksy) a one-time NEW-CLIENT fee of ~30% of the
// first appointment (capped). Cheap for REPEAT clients; the real cost is the
// recurring subscription plus acquiring NEW clients. Good Circles brings new
// local clients at no acquisition fee, no subscription, no merchant card cost.
export interface SubConfig {
  monthlySub: number; procPct: number; procFixed: number;
  newClientPct: number; newClientCap: number; bookingsPerMonth: number;
}
export interface SubResult {
  processing: number; subPerBooking: number; newClientFee: number;
  preTaxReturning: number; afterTaxReturning: number; totalValueReturning: number;
  preTaxNew: number; afterTaxNew: number; totalValueNew: number;
  subscriptionPerYear: number;
}
export function subscriptionBooking(
  price: number, cogs: number, cfg: SubConfig, taxRate: number = DEFAULT_TAX_RATE,
): SubResult {
  const processing = round2(price * (cfg.procPct / 100) + cfg.procFixed);
  const subPerBooking = cfg.bookingsPerMonth > 0 ? round2(cfg.monthlySub / cfg.bookingsPerMonth) : round2(cfg.monthlySub);
  const newClientFee = round2(Math.min(price * (cfg.newClientPct / 100), cfg.newClientCap));
  const preTaxReturning = round2(price - cogs - processing - subPerBooking);
  const afterTaxReturning = round2(preTaxReturning * (1 - taxRate));
  const preTaxNew = round2(preTaxReturning - newClientFee);
  const afterTaxNew = round2(preTaxNew * (1 - taxRate));
  return {
    processing, subPerBooking, newClientFee,
    preTaxReturning, afterTaxReturning, totalValueReturning: afterTaxReturning,
    preTaxNew, afterTaxNew, totalValueNew: afterTaxNew,
    subscriptionPerYear: round2(cfg.monthlySub * 12),
  };
}
// Reported terms verified 2026-06-22 (vagaro.com/pro/pricing, help.styleseat.com,
// biz.booksy.com/en-us/pricing). New-client fees are one-time per client.
export const SUBSCRIPTION_PLATFORMS = [
  { key: "vagaro", label: "Vagaro", monthlySub: 30, procPct: 2.6, procFixed: 0.1, newClientPct: 0, newClientCap: 0, note: "$23.99/mo intro then $30 (+$10 per extra calendar); tiered processing ~2.2–3.5%; no commission on ordinary bookings, though its Fill My Books promotion carries a per-new-client fee" },
  { key: "styleseat", label: "StyleSeat", monthlySub: 35, procPct: 2.6, procFixed: 0.3, newClientPct: 30, newClientCap: 50, note: "$35/mo; 2.6% + $0.30 processing; 30% new-client fee on the first visit (capped $50)" },
  { key: "booksy", label: "Booksy", monthlySub: 29.99, procPct: 2.69, procFixed: 0.3, newClientPct: 30, newClientCap: 100, note: "$29.99/mo (+$20/team member); ~2.69% + $0.30 processing; Boost 30% new-client fee (capped $100)" },
  { key: "other", label: "Other booking app", monthlySub: 30, procPct: 2.6, procFixed: 0.3, newClientPct: 0, newClientCap: 0, note: "monthly subscription + processing — set your own numbers" },
];

// Honest, margin-aware verdict (the win depends on competitor fee AND the
// merchant's margin — break-even is fee > ~23% − 11%×(COGS/price)):
//   "win"            — high-fee/punitive: GC keeps more across realistic margins
//                      (delivery apps at 25–30%, Groupon, lead-gen, ~20% resale)
//   "depends"        — mid-fee (~13–20%): thin margins favor GC, fat margins favor them
//   "redistribution" — already low-fee (≤~12%): take-home is similar; GC's win is
//                      that the margin goes to the customer + community, not a platform
export type Verdict = "win" | "depends" | "redistribution";

export interface Competitor {
  key: string;
  /** Brand name as displayed. */
  name: string;
  category: "Goods" | "Food delivery" | "Services" | "Resale" | "Freelance" | "Booking" | "Own store";
  /** Typical all-in % the intermediary keeps (processing included) — prefills the calculator. */
  typicalFeePct: number;
  /** Short label for the headline take in the master table. */
  takeLabel: string;
  /** How the model works, plain English. */
  model: string;
  /** Verified detail string for the per-page "Sources" block. */
  detail: string;
  source: string;
  /**
   * The platform's own fee page, as a full URL, so the figure is checkable in one
   * click instead of being taken on faith. Official pages only — never a blog, a
   * competitor's summary, or our own copy. Omitted where the figure is assembled
   * from several of the platform's own pages rather than one schedule.
   */
  sourceUrl?: string;
  verified: string; // YYYY-MM-DD
  /** Honest margin-aware verdict for the segmentation copy. */
  verdict: Verdict;
  /** Whether a dedicated deep-dive page exists yet (controls internal linking). */
  hasPage?: boolean;
  /** Override the page URL when it isn't /sell/<key> (e.g. a prettier slug). */
  pagePath?: string;
}

// US sellers; marketplace fees are often category-dependent, so ranges are
// stated rather than collapsed into false precision.
//
// There is NO blanket verification date: each entry carries its own `verified`
// day, and the pages render that day per source. A single site-wide date goes
// stale silently and takes every figure under it down with it. Most entries were
// checked against each platform's own page on 2026-12-13. When you re-check one,
// move that entry's date and nothing else.
//
// Corrections made on 2026-12-13, all of which had drifted unnoticed:
//   DoorDash  25% ceiling  -> 30% (Premier)
//   Uber Eats 15% floor    -> 20% (Lite rose in 2026)
//   eBay      13.25%       -> 13.6%, band 2.5-15.3%
//   Walmart   "2.35-20%"   -> 6-15% (Walmart's own stated range; 2.35% was never theirs)
//   Grubhub   "publishes no tiers" -> tiers ARE published (5/15/20% marketing)
//   Groupon   "~75% of list value" -> no published rate; Groupon calls 50/50 a myth
//   Square    2.9% + 30c   -> 3.3% + 30c on the Free plan
//   Upwork    "blended 10-13%" -> 0-15%, ~10% typical
export const COMPETITORS: Competitor[] = [
  {
    key: "doordash",
    name: "DoorDash",
    category: "Food delivery",
    typicalFeePct: 30,
    takeLabel: "15–30% per order",
    model: "Per-order commission by plan (Basic 15% / Plus 25% / Premier 30%); pickup 6%.",
    detail:
      "Marketplace commission tiers Basic 15% / Plus 25% / Premier 30% (pickup 6%); payment processing is bundled into the commission on Marketplace orders. Most restaurants run Plus or Premier for visibility. Partnership Plans are limited to restaurants with 75 or fewer US locations.",
    source: "merchants.doordash.com/en-us/blog/doordash-pricing-products",
    sourceUrl: "https://merchants.doordash.com/en-us/pricing",
    verified: "2026-12-13",
    verdict: "win",
    hasPage: true,
  },
  {
    key: "ubereats",
    name: "Uber Eats",
    category: "Food delivery",
    typicalFeePct: 30,
    takeLabel: "20–30% per order",
    model: "Per-order commission by plan (Lite 20% / Plus 25% / Premium 30%; self-delivery 15%).",
    detail:
      "Marketplace commission Lite 20% (raised from 15% in 2026) / Plus 25% / Premium 30%; self-delivery 15%. The 2.5% + $0.29 rate applies to own-site Webshop orders, not Marketplace. Pickup is 7% on validated in-store pricing, otherwise 10%, and Uber One member orders on Plus are charged at 30%.",
    source: "merchants.ubereats.com/us/en/pricing/",
    sourceUrl: "https://merchants.ubereats.com/us/en/pricing/",
    verified: "2026-12-13",
    verdict: "win",
    hasPage: true,
  },
  {
    key: "grubhub",
    name: "Grubhub",
    category: "Food delivery",
    typicalFeePct: 25,
    takeLabel: "~18–33% all-in",
    model: "Marketing commission by plan (Basic 5% / Plus 15% / All-Access 20%) + ~10% delivery + 3.05% + $0.30 processing.",
    detail:
      "Grubhub splits its charge into parts rather than one commission: a marketing commission of 5% (Basic), 15% (Plus) or 20% (All-Access), a delivery fee starting at 10% if Grubhub's own drivers deliver, and 3.05% + $0.30 processing on prepaid orders. Stacked, that is roughly 18% at the bottom and 33% at the top. Pickup carries the marketing commission only.",
    source: "get.grubhub.com/pricing (Grubhub rate card)",
    sourceUrl: "https://get.grubhub.com/pricing/",
    verified: "2026-12-13",
    verdict: "win",
    hasPage: true,
  },
  {
    key: "groupon",
    name: "Groupon",
    category: "Services",
    typicalFeePct: 75,
    takeLabel: "Negotiated, not published",
    model: "Customer buys a discounted voucher; Groupon keeps a commission on each redemption, agreed per contract before launch.",
    detail:
      "Groupon publishes NO universal commission rate, and its own merchant FAQ explicitly calls the familiar '50% discount plus 50% commission' figure a myth: the rate is agreed before launch and depends on industry, discount depth, deal structure and campaign goals. There are no upfront fees, and the commission is taken from voucher revenue on redemption. Independent and historical accounts commonly describe Groupon keeping roughly half the voucher revenue, but that is a third-party characterisation, not a published rate, so we do not state a percentage as fact. What a merchant should take from this: the discount and the commission stack, so model your own quoted rate against your margin before signing.",
    source: "groupon.com/merchant/pricing (Groupon's own commission page)",
    sourceUrl: "https://www.groupon.com/merchant/pricing",
    verified: "2026-12-13",
    verdict: "win",
    hasPage: true,
  },
  {
    key: "amazon",
    name: "Amazon",
    category: "Goods",
    typicalFeePct: 15,
    takeLabel: "~15% referral",
    model: "Referral fee 5–45% by category (most 15%) + $39.99/mo Pro plan; FBA extra if used.",
    detail:
      "Referral fee 5–45% by category, most categories 15%, $0.30 minimum; +$39.99/mo Professional plan (or $0.99/item Individual); FBA fulfilment fees on top if Amazon ships. Processing is bundled.",
    source: "sell.amazon.com/pricing",
    sourceUrl: "https://sellercentral.amazon.com/gp/help/external/200336920",
    verified: "2026-12-13",
    verdict: "depends",
    hasPage: true,
  },
  {
    key: "ebay",
    name: "eBay",
    category: "Goods",
    typicalFeePct: 13.6,
    takeLabel: "~13.6% + $0.40",
    model: "Final value fee 13.6% (most categories) + per-order fee; +1.65% international.",
    detail:
      "Final value fee 13.6% in most categories on the total sale including shipping and tax, up to $7,500 per item and 2.35% on the portion above; the full category band runs about 2.5–15.3%. Per-order fee is $0.30 on orders of $10 or less and $0.40 above. +1.65% on international buyers. Payment processing is folded into the final value fee. Optional Promoted Listings add a seller-set rate on top.",
    source: "ebay.com/help/selling/fees-credits-invoices/selling-fees",
    sourceUrl: "https://www.ebay.com/help/selling/fees-credits-invoices/selling-fees?id=4822",
    verified: "2026-12-13",
    verdict: "depends",
    hasPage: true,
  },
  {
    key: "walmart",
    name: "Walmart Marketplace",
    category: "Goods",
    typicalFeePct: 12,
    takeLabel: "~6–15% referral",
    model: "Referral fee 6–15% by category on Walmart's own stated range; no monthly, listing or setup fee.",
    detail:
      "Walmart states its referral fee rates 'vary by category and total sales price and range from 6% to 15%'. Many categories sit at 15%, and several are tiered by price — Apparel is 5% on items of $15 or less, and some categories drop to a low rate on the portion above a threshold. No monthly, listing or setup fee; processing is bundled.",
    source: "marketplacelearn.walmart.com (Referral fee schedule for contract categories)",
    sourceUrl: "https://marketplacelearn.walmart.com/guides/Selling%20on%20Walmart/Referral-fee-schedule-for-contract-categories",
    verified: "2026-12-13",
    verdict: "redistribution",
    hasPage: true,
  },
  {
    key: "poshmark",
    name: "Poshmark",
    category: "Resale",
    typicalFeePct: 20,
    takeLabel: "20% ($15+)",
    model: "Flat $2.95 under $15; 20% commission on sales of $15 and over.",
    detail: "Flat $2.95 on sales under $15; 20% commission on sales $15 and over. No listing, monthly, or separate processing fee.",
    source: "poshmark.com fee policy",
    sourceUrl: "https://poshmark.com/posh_post",
    verified: "2026-12-13",
    verdict: "win",
    hasPage: true,
  },
  {
    key: "mercari",
    name: "Mercari",
    category: "Resale",
    typicalFeePct: 10,
    takeLabel: "10% selling fee",
    model: "10% selling fee; no separate seller processing or cashout fee (since Jan 2025).",
    detail:
      "10% selling fee on item price + buyer-paid shipping. Seller payment-processing and cashout fees were eliminated Jan 6, 2025 (a 3.6% Buyer Protection fee is charged to the buyer, not the seller).",
    source: "mercari.com/us/help_center/article/169 (Fees on Mercari)",
    sourceUrl: "https://www.mercari.com/us/help_center/article/169/",
    verified: "2026-12-13",
    verdict: "redistribution",
    hasPage: true,
  },
  {
    key: "etsy",
    name: "Etsy",
    category: "Goods",
    typicalFeePct: 9.95,
    takeLabel: "~10% (up to ~25% w/ ads)",
    model: "$0.20 listing + 6.5% transaction + 3% + $0.25 processing; Offsite Ads 12–15% when attributed.",
    detail:
      "$0.20 listing + 6.5% transaction fee + (3% + $0.25) US payment processing = ~10% all-in on a $100 sale. Offsite Ads add 12–15% on ad-attributed orders (mandatory above $10k/yr in sales).",
    source: "help.etsy.com (Fees and Taxes for Selling on Etsy)",
    sourceUrl: "https://help.etsy.com/hc/en-us/articles/115014483627",
    verified: "2026-12-13",
    verdict: "redistribution",
    hasPage: true,
  },
  {
    key: "fiverr",
    name: "Fiverr",
    category: "Freelance",
    typicalFeePct: 20,
    takeLabel: "20% to the seller",
    model: "Flat 20% seller commission (plus a buyer-side service fee).",
    detail: "Flat 20% commission on the freelancer's earnings (including tips); buyers pay an additional ~5.5% service fee.",
    source: "fiverr.com (Terms of Service — seller commission)",
    sourceUrl: "https://www.fiverr.com/terms_of_service",
    verified: "2026-12-13",
    verdict: "depends",
    hasPage: true,
  },
  {
    key: "upwork",
    name: "Upwork",
    category: "Freelance",
    typicalFeePct: 12,
    takeLabel: "0–15%, ~10% typical",
    model: "Variable freelancer service fee, 0–15% set per contract and fixed once it begins; plus a client-side marketplace fee.",
    detail:
      "The freelancer service fee became variable in May 2025, replacing the old 20/10/5% tiers: Upwork states it 'ranges from 0% to 15% per contract', is shown on the proposal or offer, and is fixed once the contract begins. Most freelancers report landing around 10%, though no individual rate is guaranteed. Clients also pay a marketplace fee, plus a one-time contract-initiation fee of up to $4.99 on new contracts under $100.",
    source: "support.upwork.com (Freelancer Service Fee)",
    sourceUrl: "https://support.upwork.com/hc/en-us/articles/211062538",
    verified: "2026-12-13",
    verdict: "redistribution",
    hasPage: true,
  },
  {
    key: "ownstore",
    name: "Your own store (Shopify / Square)",
    category: "Own store",
    typicalFeePct: 3,
    takeLabel: "~2.9–3.3% + $0.30 card",
    model: "Card processing only, plus a platform subscription on most plans.",
    detail:
      "Shopify Basic is $39/mo ($29 paid annually) with online card rates from 2.9% + 30¢, falling to 2.7% on Grow and 2.5% on Advanced. Square's Free plan has no subscription but raised online processing to 3.3% + 30¢, with 2.9% + 30¢ on its paid tiers. So the honest range is roughly 2.9–3.3% + 30¢ plus whatever subscription your plan carries. These are the lowest fees in this table by a wide margin — the catch is not the rate, it is that you bring 100% of the traffic yourself, and there is no built-in customer discount or community funding.",
    source: "shopify.com/pricing, squareup.com/us/en/pricing",
    sourceUrl: "https://www.shopify.com/pricing",
    verified: "2026-12-13",
    verdict: "redistribution",
    hasPage: true,
    pagePath: "/sell/own-store/",
  },
];

/** Lightweight config the calculator serialises into the page (no functions). */
export const CALC_PLATFORMS = COMPETITORS.map((c) => ({
  key: c.key,
  label: c.name,
  pct: c.typicalFeePct,
  note: c.takeLabel,
}));
