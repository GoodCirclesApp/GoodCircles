/**
 * Which features are open, and what to say about the ones that are not.
 *
 * These mirror the server's own flags in server/src/services/featureFlagService.ts,
 * which is the authority: the server refuses a closed feature's routes whatever
 * the client believes. This exists so a closed feature's screen can say what it
 * will do when it opens, rather than rendering its machinery against endpoints
 * that are not there -- which is what produced a "Cooperative Purchasing"
 * dashboard calling a /api/coop/status route nobody ever wrote, and a
 * "Community Needs" page that could only ever read "No Active Needs".
 *
 * Keeping the screens visible is deliberate. Someone deciding whether to invite
 * their neighbours should be able to see what arrives as the circle grows.
 * Showing it is fine; implying it already works is not.
 *
 * When a feature opens, flip it here AND in featureFlagService.ts.
 */
export type GatedFeature =
  | 'COOP_DEALS'
  | 'COMMUNITY_NEEDS'
  | 'MUNICIPAL'
  | 'DATA_COOP_INSIGHTS'
  | 'CDFI_FUND'
  | 'BENEFITS'
  | 'SUPPLY_CHAIN'
  | 'NETTING_EXECUTION'
  | 'CATALOG_IMPORT'
  | 'AI_ASSISTANTS'
  | 'PRODUCT_REVIEWS';

export interface GateCopy {
  /** What the feature is, in a line a member would recognise. */
  title: string;
  /** What it does once it opens. Present tense, no promises about when. */
  blurb: string;
  /** What has to be true first. Plain, and honest about being volume-dependent. */
  opensWhen: string;
}

export const FEATURE_OPEN: Record<GatedFeature, boolean> = {
  COOP_DEALS: false,
  COMMUNITY_NEEDS: false,
  MUNICIPAL: false,
  DATA_COOP_INSIGHTS: false,
  CDFI_FUND: false,
  BENEFITS: false,
  SUPPLY_CHAIN: false,
  NETTING_EXECUTION: false,
  CATALOG_IMPORT: false,
  AI_ASSISTANTS: false,
  PRODUCT_REVIEWS: false,
};

export const FEATURE_COPY: Record<GatedFeature, GateCopy> = {
  COOP_DEALS: {
    title: 'Cooperative Purchasing',
    blurb: 'Merchants in the same category pool their orders for supplies both of them buy anyway — packaging, coffee, produce — and get the price a larger buyer would get.',
    opensWhen: 'Enough merchants in one category have joined that a pooled order is actually bigger than a single order. Until then, pooling would not change anyone\u2019s price.',
  },
  COMMUNITY_NEEDS: {
    title: 'Community Needs',
    blurb: 'A nonprofit posts something it needs — a specific item, not a cash target — and neighbours buy it from a local merchant. The nonprofit gets the goods, the merchant gets the sale.',
    opensWhen: 'Nonprofits can record what they need and neighbours can fulfil it. That part is still being built.',
  },
  MUNICIPAL: {
    title: 'Municipal Partnership',
    blurb: 'A city or county sees local economic activity by area — what is being spent, which businesses are growing, how much reached nonprofits — in a form that fits the reporting they already file.',
    opensWhen: 'A city partners with us and there is enough local activity for the figures to mean something.',
  },
  DATA_COOP_INSIGHTS: {
    title: 'Data Co-op Insights',
    blurb: 'Merchants who contribute anonymised sales data get back what the pool shows: what is selling locally, at what price, in what season.',
    opensWhen: 'Enough merchants contribute that no single business could be identified from the result.',
  },
  CDFI_FUND: {
    title: 'Community Lending',
    blurb: 'A community development lender funds local merchants, and neighbours can contribute to the fund.',
    opensWhen: 'A CDFI partner is in place and the lending is properly licensed.',
  },
  BENEFITS: {
    title: 'Collective Benefits',
    blurb: 'Small merchants band together for the kind of insurance and benefits rates a single shop cannot get alone.',
    opensWhen: 'Enough merchants have joined to form a group a broker will quote.',
  },
  SUPPLY_CHAIN: {
    title: 'Supply Chain Matching',
    blurb: 'When one merchant sells what another buys, we connect them, so a dollar changes hands locally instead of leaving.',
    opensWhen: 'There are enough merchants on both sides of a supply relationship to match.',
  },
  CATALOG_IMPORT: {
    title: 'Catalog Import',
    blurb: 'Bring your existing product catalog across from Shopify, Square, Amazon or Etsy in one go, with pricing reworked for the Good Circles split, rather than typing every listing in by hand.',
    opensWhen: 'The importer can actually fetch and transform a catalog end to end. It will not take payment before it can finish the job.',
  },
  // AI_ASSISTANTS and PRODUCT_REVIEWS deliberately have no counterpart in
  // featureFlagService.ts. The server flags exist to refuse a closed feature's
  // ROUTES, and neither of these has a route to refuse: the AI client runs in the
  // browser (which is why it can never reach the model), and reviews have no model
  // and no endpoints at all. When the AI proxy route is built, mirror the flag
  // there as well, so the server stops answering if the client is ever wrong.
  AI_ASSISTANTS: {
    title: 'AI Assistants',
    blurb: 'Plain-language help built on your own figures — a merchant advisor on pricing and margin, a nonprofit advisor for telling your funding story, and a shopper that finds what you are after among local listings.',
    opensWhen: 'The assistants have to run on the Good Circles server rather than in your browser. Until that route exists they cannot reach the model at all, so offering them would promise something nobody could actually use.',
  },
  PRODUCT_REVIEWS: {
    title: 'Product Reviews',
    blurb: 'Neighbours who actually bought something say what it was like, so the next person is not buying blind.',
    opensWhen: 'Reviews need to be stored, shown to everyone rather than just their author, and screened before they appear. None of that is built yet, and there are no completed sales to review.',
  },
  NETTING_EXECUTION: {
    title: 'Invoice Netting',
    blurb: 'Merchants who owe each other settle the difference instead of paying in full both ways.',
    opensWhen: 'Settlement between merchant bank accounts is in place. The amounts owed are already calculated and visible.',
  },
};

export function isFeatureOpen(feature: GatedFeature): boolean {
  return FEATURE_OPEN[feature] === true;
}
