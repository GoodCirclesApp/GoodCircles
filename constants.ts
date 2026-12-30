
import { Community, FiscalPolicy } from './types';

export const GC_DISCOUNT_RATE = 0.10;
export const DONATION_RATE = 0.10;
export const PLATFORM_FEE_RATE = 0.01;
export const MERCHANT_PROFIT_RATE = 0.89;
/**
 * Card cost, mirrored from the server's `cardPricing` module.
 *
 * The flat 0.03 that used to live here was never what the buyer is charged. The
 * server grosses up -- (cash + fixed) / (1 - pct) -- because recovering a
 * percentage fee by *adding* that percentage always falls short. The cart was
 * quoting a number nobody pays.
 *
 * These must stay in step with CARD_RATE_PCT / CARD_RATE_FIXED on the server.
 * The server remains the authority: it recomputes the charge at checkout and
 * never trusts a figure from this client.
 */
export const CARD_RATE_PCT = 0.029;
export const CARD_RATE_FIXED = 0.30;

/** @deprecated The additive rate. Kept only so older call sites still compile. */
export const CARD_PROCESSING_FEE = 0.03;

/** What a card payment actually costs, grossed up the way the server charges it. */
export const cardPriceFromCashPrice = (cashPrice: number): number => {
  if (cashPrice <= 0) return 0;
  return Math.ceil(((cashPrice + CARD_RATE_FIXED) / (1 - CARD_RATE_PCT)) * 100) / 100;
};

/** The difference between the card price and the cash price. Always >= 0. */
export const cardCostUplift = (cashPrice: number): number => {
  if (cashPrice <= 0) return 0;
  return Number((cardPriceFromCashPrice(cashPrice) - cashPrice).toFixed(2));
};

/**
 * Card price when the uplift is itself part of taxable gross proceeds.
 * Mirrors cardPriceWithTax on the server, including the one-cent correction
 * that keeps the platform from being short after rounding.
 */
export const cardPriceWithTax = (
  cashPrice: number,
  taxRate: number,
): { amountCharged: number; uplift: number; tax: number; taxableGrossProceeds: number } => {
  if (cashPrice <= 0) return { amountCharged: 0, uplift: 0, tax: 0, taxableGrossProceeds: 0 };
  const r = taxRate > 0 ? taxRate : 0;
  const denominator = (1 - CARD_RATE_PCT) - r / (1 + r);
  if (denominator <= 0) return { amountCharged: 0, uplift: 0, tax: 0, taxableGrossProceeds: 0 };

  const round2 = (n: number) => Math.round(n * 100) / 100;
  let amountCharged = Math.ceil(((cashPrice + CARD_RATE_FIXED) / denominator) * 100) / 100;
  const split = (total: number) => {
    const taxable = round2(total / (1 + r));
    return { taxable, tax: round2(total - taxable) };
  };
  let { taxable, tax } = split(amountCharged);
  if (amountCharged - (amountCharged * CARD_RATE_PCT + CARD_RATE_FIXED) < cashPrice + tax) {
    amountCharged = round2(amountCharged + 0.01);
    ({ taxable, tax } = split(amountCharged));
  }
  return { amountCharged, uplift: round2(taxable - cashPrice), tax, taxableGrossProceeds: taxable };
};
/**
 * Mississippi sales tax, mirrored from the server's `salesTax` module.
 *
 * 0.0825 was here before and is not a Mississippi rate -- it looks like a
 * generic US placeholder. The state rate is 7%; only Jackson (8%) and Tupelo
 * (7.25%) add anything, and food for human consumption is 5%. The Meridian
 * corridor this launches into is 7% throughout.
 *
 * The server is the authority and recomputes tax at checkout; these exist so
 * the cart can show a total that matches what will be charged.
 */
export const MS_STATE_RATE = 0.07;
export const MS_GROCERY_RATE = 0.05;

/** The only two Mississippi cities with a local rate. Counties levy none. */
export const MS_CITY_RATES: Record<string, number> = {
  jackson: 0.08,
  tupelo: 0.0725,
};

export type TaxClass = 'STANDARD' | 'GROCERY' | 'EXEMPT';

/**
 * Reduce a city as typed into something matchable. Mirrors normalizeCity on the
 * server: "Jackson, MS" and "JACKSON " must both reach the Jackson rate, since
 * both Jackson and Tupelo sit inside the Meridian corridor and charge above the
 * state rate.
 */
export const normalizeCity = (city?: string | null): string =>
  (city ?? '')
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\s+(ms|mississippi)\s*$/, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Combined rate for a tax class in a given city. Mirrors taxRateFor on the server. */
export const taxRateFor = (taxClass: TaxClass, city?: string | null): number => {
  if (taxClass === 'EXEMPT') return 0;
  const base = taxClass === 'GROCERY' ? MS_GROCERY_RATE : MS_STATE_RATE;
  const local = MS_CITY_RATES[normalizeCity(city)];
  if (local === undefined) return base;
  return Number((base + (local - MS_STATE_RATE)).toFixed(6));
};

/** @deprecated Not a Mississippi rate. Use taxRateFor. */
export const TAX_RATE = MS_STATE_RATE;

const DEFAULT_POLICY: FiscalPolicy = {
  discountRate: 0.10,
  donationRate: 0.10,
  platformFeeRate: 0.01,
  taxRate: MS_STATE_RATE,
  currencyCode: 'USD',
  symbol: '$',
  // No category overrides. The one authorized split is a 10% consumer discount off
  // MSRP, then 10% of net profit to the nonprofit and 1% to the platform, leaving the
  // merchant the 89% residual -- the rates above, and the rates the SERVER enforces in
  // transactionService.calculateDistribution, which has no notion of category at all.
  //
  // This object used to carry three overrides (Groceries & Staples 5%, Electronics 7%,
  // Professional Services 15%). Because the server ignored them, the cart quoted a
  // price the server would not charge: a $100 Professional Services item displayed at
  // $85.00 and was charged at $90.00. Nothing here may set a discount other than
  // GC_DISCOUNT_RATE unless calculateDistribution is taught the same rule first.
  categoryOverrides: {}
};

export interface FAQItem {
  id: string;
  category: 'CORE' | 'ECONOMY' | 'SECURITY' | 'GOVERNANCE' | 'MERCHANT' | 'NONPROFIT' | 'SHOPPING';
  question: string;
  answer: string;
}

const FAQ_CORE: FAQItem[] = [
  {
    id: 'core-1',
    category: 'CORE',
    question: 'What is Good Circles?',
    answer: 'Good Circles is a community marketplace where you shop with local businesses and automatically fund a nonprofit you care about — all at the same time. Every purchase you make gives you up to 10% off, supports a local cause, and keeps money inside your community instead of sending it to a distant corporation.'
  },
  {
    id: 'core-2',
    category: 'CORE',
    question: 'What is the 10/10/1 model?',
    answer: 'It\'s our simple three-part rule. (1) You get up to 10% off every purchase — the full 10% paying by cash or bank, a little less by card, which carries the card processing cost. (2) The merchant donates 10% of their profit to your chosen nonprofit. (3) A 1% fee keeps the platform running. For example: buy a $100 service, pay $90, and roughly $7.50 flows to your chosen nonprofit. No extra steps. It happens automatically.'
  },
  {
    id: 'core-3',
    category: 'CORE',
    question: 'Who can use Good Circles?',
    answer: 'Anyone. Neighbors (shoppers) sign up to browse, buy, and designate a nonprofit. Merchants sign up to list products and services. Nonprofits sign up to receive community funding. All three groups work together to create a self-sustaining local economy.'
  },
  {
    id: 'core-4',
    category: 'CORE',
    question: 'What is a "node"?',
    answer: 'A node is a geographic community — like a city or metro area. Good Circles is launching first in Central Mississippi (the Jackson metro area). Later, North Mississippi (Oxford/Tupelo area) and South Mississippi (Hattiesburg/Biloxi area) will each become their own nodes. Each node sets its own rates and elects its own funded nonprofits.'
  },
  {
    id: 'core-5',
    category: 'CORE',
    question: 'How is Good Circles different from Amazon or Walmart?',
    answer: 'When you shop on Amazon, your money leaves your community. When you shop on Good Circles, your money stays. Local merchants keep their profits. A local nonprofit gets funded. You get a discount. Amazon keeps none of it — the whole cycle benefits the place where you live.'
  },
  {
    id: 'core-6',
    category: 'CORE',
    question: 'How is the nonprofit donation calculated?',
    answer: 'The donation comes from the merchant\'s net profit — not from your pocket. Net profit = sale price minus the cost of goods. The merchant gives 10% of that profit to your elected nonprofit. For example: a $100 service with $40 in costs has $60 net profit. The nonprofit receives $6 from that sale, automatically.'
  },
];

const FAQ_ECONOMY: FAQItem[] = [
  {
    id: 'econ-1',
    category: 'ECONOMY',
    question: 'What is the Circle Account (GCLA)?',
    answer: 'Your Good Circles Ledger Account (GCLA) is a digital wallet inside the platform. You add money to it like a prepaid card. When you pay with your GCLA balance, there\'s no credit card processing fee — saving you (and the merchant) an extra 3%. It\'s faster, cheaper, and keeps your money in the community.'
  },
  {
    id: 'econ-2',
    category: 'ECONOMY',
    question: 'How much does the GCLA actually save me?',
    answer: 'Two ways. First, you get the 10% Good Circles discount on every purchase. Second, paying with your GCLA wallet instead of a card avoids a 3% card fee — that savings gets split between you and the merchant. Over a year of everyday spending, this adds up fast. Our AI Personal Shopper can show you the exact numbers for your habits.'
  },
  {
    id: 'econ-3',
    category: 'ECONOMY',
    question: 'How do I add money to my Circle Account?',
    answer: 'You can fund your Circle Account using a debit card, credit card, or bank transfer. The funds show up as a balance in your wallet. You can then use that balance to pay any merchant on the platform.'
  },
  {
    id: 'econ-4',
    category: 'ECONOMY',
    question: 'What are platform credits?',
    answer: 'Platform credits are rewards you can earn through referrals, community programs, and promotional events. They appear in your Circle Account and can be applied to any future purchase. Credits are valid for 12 months from the date they are issued. Your 10% member discount is always applied at checkout automatically — it is a fixed feature of every transaction, not something you or a merchant can opt out of.'
  },
  {
    id: 'econ-5',
    category: 'ECONOMY',
    question: 'How do refunds work?',
    answer: 'If you need a refund, most of your purchase returns to your Circle Account immediately — no waiting. However, the portion donated to your elected nonprofit is non-refundable. Once a donation is disbursed to the community, it cannot be retrieved. The platform fee is returned to you in full. Example: on a $100 item you paid $90 after your discount. If the donation was $9 and the platform fee was $0.90, you receive $81 back. This policy is intentional — it prevents donation reversals from undermining community impact, and discourages refund abuse.'
  },
  {
    id: 'econ-6',
    category: 'ECONOMY',
    question: 'Is there a fee to withdraw money from my Circle Account to my bank?',
    answer: 'Yes — there\'s a 3.5% withdrawal fee. This fee reflects the cost of moving money out of the community network. Most members choose to keep their balance inside the platform and spend it locally, where it keeps generating discounts and nonprofit donations.'
  },
  {
    id: 'econ-7',
    category: 'ECONOMY',
    question: 'What is "Tax Alpha" for merchants?',
    answer: 'Tax alpha is the extra money you keep after taxes by being smart about how your business handles its finances. Most investors focus on earning more. Tax alpha focuses on keeping more of what you already earn — by legally paying less in taxes on every transaction.\n\nHere is how Good Circles creates real tax alpha for merchants:\n\nWhen you sell through Good Circles, 10% of your net profit goes to a local nonprofit as a charitable donation. That donation is fully tax-deductible. A credit card processing fee is not. So instead of losing 2–3% to a payment processor — and writing none of it off — a portion of your Good Circles earnings flows to a cause that directly reduces your taxable income.\n\nExample: a merchant who pays $3,000 a year in card fees gets zero tax benefit. A merchant who donates $3,000 through Good Circles may reduce their taxable income by $3,000. At a 21% business tax rate, that is $630 in real savings — money that stays in your business.\n\nThat gap between a fee that disappears and a donation that comes back as a tax benefit is tax alpha. Good Circles is intentionally built to maximize it — turning every community sale into a tax-smart financial move for your business and a funded outcome for your community.'
  },
];

const FAQ_SHOPPING: FAQItem[] = [
  {
    id: 'shop-1',
    category: 'SHOPPING',
    question: 'How does the search tool work?',
    answer: 'Type anything into the search bar — a product, a service, a store name, or even a category like "auto repair." The search shows local Good Circles merchant results first. If no local merchant carries it, external affiliate products (from retailers like Amazon) appear below, clearly labeled as external. Local results always come first.'
  },
  {
    id: 'shop-2',
    category: 'SHOPPING',
    question: 'What is an affiliate product?',
    answer: 'An affiliate product is something sold by an outside retailer (like Amazon or Etsy) that we link to when no local merchant carries it. We add a special tracking tag to the link. If you buy through that link, the retailer pays Good Circles a small commission — usually 3–5% of the sale price. You pay the same price you would anywhere else.'
  },
  {
    id: 'shop-3',
    category: 'SHOPPING',
    question: 'Does buying an affiliate product still help my nonprofit?',
    answer: 'Yes — just less directly. Half of any commission Good Circles earns from affiliate sales goes into a pool that benefits nonprofits on the platform. The other half helps pay for platform operations. It\'s not the same impact as buying from a local merchant, but it\'s still better than buying with no community benefit at all.'
  },
  {
    id: 'shop-4',
    category: 'SHOPPING',
    question: 'Why should I buy local instead of external?',
    answer: 'When you buy from a local Good Circles merchant, you get up to 10% off, your elected nonprofit gets a donation, the merchant keeps their profit in the community, and your money stays in Central Mississippi. External affiliate products don\'t give you the discount and only generate a small commission. Local is always the better deal — for you and your community.'
  },
  {
    id: 'shop-5',
    category: 'SHOPPING',
    question: 'Can I use a keyboard shortcut to open search?',
    answer: 'Yes. Press Cmd+K (Mac) or Ctrl+K (Windows) anywhere in the app to open the search bar instantly. You can also press Escape to close it.'
  },
  {
    id: 'shop-6',
    category: 'SHOPPING',
    question: 'Can I filter search results by price or category?',
    answer: 'Yes. Click the slider icon next to the search bar to open filters. You can choose a product category (like Dining or Auto) and set a minimum and maximum price. Hit Apply and your results update right away.'
  },
];

const FAQ_MERCHANT: FAQItem[] = [
  {
    id: 'merch-1',
    category: 'MERCHANT',
    question: 'How do I join Good Circles as a merchant?',
    answer: 'Sign up with your business name and email, then list your products or services. Set your price and your cost of goods (COGS). Our system calculates the 10/10/1 split automatically. You can start accepting customers the same day you list.'
  },
  {
    id: 'merch-2',
    category: 'MERCHANT',
    question: 'Do merchants have to lower their prices?',
    answer: 'Yes — a 10% member discount is a required part of selling on Good Circles. Every product and service on the platform is priced 10% below your standard retail price (MSRP) for Good Circles members. This is not optional; it is the core value promise to every neighbor who shops here.\n\nWhat you do not have to do is calculate any of it yourself. You simply enter two numbers when you list a product: your MSRP and your cost of goods (COGS). The platform\'s accounting engine takes it from there — automatically applying the 10% discount at checkout, calculating the nonprofit donation, the platform fee, and your net earnings on every sale. No spreadsheets, no manual adjustments.'
  },
  {
    id: 'merch-3',
    category: 'MERCHANT',
    question: 'How does booking work for service businesses?',
    answer: 'Service merchants can enable bookings for any listing. Customers pick a date and time, and the booking appears in your merchant dashboard. The system sends reminders automatically — to both you and the customer — 48 hours and 2 hours before the appointment.'
  },
  {
    id: 'merch-4',
    category: 'MERCHANT',
    question: 'What is a merchant cooperative?',
    answer: 'A cooperative is a group of merchants who pool their buying power together. By joining a purchasing cooperative, small businesses can negotiate wholesale prices that are normally only available to large chains. This lowers your cost of goods and increases your profit margin — which in turn increases the amount donated to local nonprofits.'
  },
  {
    id: 'merch-5',
    category: 'MERCHANT',
    question: 'What is merchant netting?',
    answer: 'When merchants buy from each other on the platform, they build up small debts. Instead of settling every transaction individually, the netting system adds them all up and settles the difference at the end of a cycle — one net payment instead of dozens of small ones. This cuts transaction fees and keeps more money inside the network.'
  },
  {
    id: 'merch-6',
    category: 'MERCHANT',
    question: 'What is the supply chain tool?',
    answer: 'The supply chain tool lets you find other Good Circles merchants who supply what you need — ingredients, materials, equipment. Sourcing from within the network keeps your spending inside the community and qualifies for the same discounts and profit-sharing. The AI tool also suggests lower-cost sources to help you reduce your COGS.'
  },
  {
    id: 'merch-7',
    category: 'MERCHANT',
    question: 'How does in-person (QR) checkout work?',
    answer: 'At your physical location, open your merchant dashboard to the "QR Settlement" tab. Your customer opens their Good Circles app, taps "Pay in Person" in their wallet, and a personal identity QR code appears on their screen — it expires in 5 minutes and can only be used once. Scan their code using the camera on your device, then select which product or service they are purchasing from your listing. Tap Confirm. Payment debits instantly from their Circle Account to yours. No card reader needed. The 10/10/1 split is executed in real time by the platform.'
  },
];

const FAQ_NONPROFIT: FAQItem[] = [
  {
    id: 'np-faq-1',
    category: 'NONPROFIT',
    question: 'How does my nonprofit receive funding through Good Circles?',
    answer: 'When a community member (neighbor) designates your organization as their elected nonprofit, a portion of every purchase they make at any Good Circles merchant flows to you — automatically, with no extra steps. The more members who elect your nonprofit, and the more they shop, the more funding you receive.'
  },
  {
    id: 'np-faq-2',
    category: 'NONPROFIT',
    question: 'What is the Donor Management System (DMS)?',
    answer: 'The DMS is your nonprofit\'s command center inside Good Circles. It shows you how many supporters you have, how much total funding you\'ve received, a full donor list (with privacy controls respected), and tools to export that data or connect it to your existing CRM software.'
  },
  {
    id: 'np-faq-3',
    category: 'NONPROFIT',
    question: 'What are impact updates?',
    answer: 'Impact updates are short posts your nonprofit can publish — like social media updates — that show donors how their contributions are being used. Supporters see these updates in their account feed. A strong update with a real story builds trust and encourages more people to elect your organization.'
  },
  {
    id: 'np-faq-4',
    category: 'NONPROFIT',
    question: 'What are donor milestones?',
    answer: 'Donor milestones are automatic thank-you emails sent when a supporter hits a giving milestone — their first donation, $100 lifetime, $500 lifetime, and $1,000 lifetime. The system handles this for you with no setup required. Each email reminds the donor of their cumulative impact.'
  },
  {
    id: 'np-faq-5',
    category: 'NONPROFIT',
    question: 'Can I export my donor list?',
    answer: 'Yes. From your DMS dashboard, you can export your full donor list as a CSV or JSON file for any date range. Donor names and emails are included only if the donor has enabled sharing in their privacy settings. You can download this file for use in any email or fundraising platform.'
  },
  {
    id: 'np-faq-6',
    category: 'NONPROFIT',
    question: 'What is a CRM webhook?',
    answer: 'A webhook is a way for Good Circles to automatically send data to your existing software — like Salesforce, HubSpot, or any custom tool — the moment something happens. For example, when a new donation comes in, a webhook can instantly create or update a record in your donor database. You set it up once from your DMS settings.'
  },
  {
    id: 'np-faq-7',
    category: 'NONPROFIT',
    question: 'What can a nonprofit see about its donors?',
    answer: 'By default, nonprofits can see a donor\'s first name and total giving amount. Email addresses are hidden unless the donor chooses to share them. Donors control their own privacy settings in their profile. This design protects supporter privacy while still giving your team the data you need to build relationships.'
  },
  {
    id: 'np-faq-8',
    category: 'NONPROFIT',
    question: 'Can a nonprofit also sell products or services?',
    answer: 'Yes. Nonprofits can set up as a merchant and list their own products or services in the marketplace. Revenue from those sales follows the same 10/10/1 model — the nonprofit still benefits from the profit-sharing while also keeping the sale proceeds from their own listings.'
  },
];

const FAQ_SECURITY: FAQItem[] = [
  {
    id: 'sec-1',
    category: 'SECURITY',
    question: 'How is my personal information protected?',
    answer: 'Your transaction history is private by default. On the public ledger, you appear as an anonymous member ID — not your name. Only you and platform admins can connect your identity to your purchase history. We never sell your personal data to third parties.'
  },
  {
    id: 'sec-2',
    category: 'SECURITY',
    question: 'What can nonprofits see about me?',
    answer: 'By default, nonprofits can see your first name and total donation amount. Your email is hidden unless you turn on sharing in your privacy settings. You can update these settings any time from your account profile under "Donor Privacy."'
  },
  {
    id: 'sec-3',
    category: 'SECURITY',
    question: 'How does Good Circles prevent price gouging?',
    answer: 'Our Price Sentinel tool checks every listing against normal market prices. If a merchant inflates their price to hide the 10% discount, the system flags the listing for review. Listings that are significantly above market rates can be paused until reviewed by platform staff.'
  },
  {
    id: 'sec-4',
    category: 'SECURITY',
    question: 'Is my payment information safe?',
    answer: 'Yes. Card payments are processed by Stripe, which is used by millions of businesses worldwide and meets the highest payment security standards (PCI DSS Level 1). Good Circles never sees or stores your card number directly. Circle Account (GCLA) payments are processed internally with bank-grade encryption.'
  },
];

const FAQ_GOVERNANCE: FAQItem[] = [
  {
    id: 'gov-1',
    category: 'GOVERNANCE',
    question: 'Can the community change the 10/10/1 rates?',
    answer: 'Yes. Good Circles is built on community governance. Any member can submit a rate adjustment proposal — for example, to change the nonprofit share from 10% to 12% in your node. If the proposal gets enough support (usually 66% of active voters), the new rate takes effect in your community. Other nodes are not affected.'
  },
  {
    id: 'gov-2',
    category: 'GOVERNANCE',
    question: 'How do I vote on governance proposals?',
    answer: 'Active members earn voting rights automatically by shopping on the platform. When a proposal is open, you\'ll see it in your account. You can vote yes, no, or abstain. Every vote is recorded on the ledger so the process is transparent and tamper-proof.'
  },
  {
    id: 'gov-3',
    category: 'GOVERNANCE',
    question: 'What is required to submit a proposal?',
    answer: 'You must be an active member with enough Impact Points (earned through purchases). When you submit a proposal, a small stake of your Impact Points is held until the vote closes. If your proposal gets at least 20% support, your stake is returned in full — this prevents spam proposals while keeping governance open to real members.'
  },
];

// ── New features added in the April 2026 sprint ──────────────────────────────

const FAQ_FEATURES_CORE: FAQItem[] = [
  {
    id: 'feat-core-1',
    category: 'CORE',
    question: 'What is the Community Action Board?',
    answer: 'The Community Action Board is a live coordination hub inside the Impact Map view. Any neighbor can propose a community action — a group purchase to unlock wholesale pricing, a fundraising drive, a volunteer event, or a community initiative. Other members can click "Support" to back a proposal. Once enough support gathers, the proposal moves from "Forming" to "Active." You can filter by type (Group Purchase, Fundraise, Event, Initiative) or submit your own idea using the Propose button in the top corner.',
  },
  {
    id: 'feat-core-2',
    category: 'CORE',
    question: 'What do the rings on the Impact Map mean?',
    answer: 'Each circle on the Impact Map represents a neighborhood economic node — a cluster of merchants, nonprofits, or community members. The size of the rings scales with that node\'s total impact volume (how much money has flowed through it). A single inner ring means under $15,000 in volume. A second pulsing outer ring appears at $15,000, and a gold crown dot appears at $30,000. You can toggle between three views using the VOLUME / VELOCITY / RESOURCES buttons at the top left. Click any node to see its exact impact volume and retention rate.',
  },
  {
    id: 'feat-core-3',
    category: 'CORE',
    question: 'What are Impact Journey milestone badges?',
    answer: 'As you make purchases, your Impact Journey timeline tracks your progress and awards milestone badges at key thresholds: "First Settlement" on your very first order, "Community Regular" at 5 orders, "Circle Advocate" at 10, and "Impact Leader" at 25. Each badge appears above the corresponding order in your timeline. A progress bar at the top of the timeline shows how many orders you need to reach your next badge.',
  },
  {
    id: 'feat-core-4',
    category: 'CORE',
    question: 'What does the donation amount shown on each product card mean?',
    answer: 'Every product card shows the actual dollar amount that will go to your elected nonprofit if you buy that item — shown as a figure and your nonprofit\'s abbreviation, for example "$1.50 → RFP". That figure is 10% of the net profit on the item, meaning what is left after the merchant\'s cost of goods is covered, not 10% of the sticker price. So the amount depends on the margin of the particular item, and two items at the same price can send different amounts. The badge updates as soon as you change your elected nonprofit. We show the real number rather than a percentage badge so you can see what your purchase actually moves.',
  },
  {
    id: 'feat-core-5',
    category: 'CORE',
    question: 'How do I switch roles when I sign up?',
    answer: 'During signup, you\'ll see an illustrated role card selector. Tap or click one of the three cards — Neighbor, Merchant, or Nonprofit — to choose your role. Each card shows your key benefits at a glance (e.g., "Up to 10% off every purchase," "List products & services," "Auto-directed donations"). A brief value proposition panel beneath the cards updates instantly as you switch. Once you pick your role and fill in your details, you\'ll continue to the next step specific to that role.',
  },
];

const FAQ_FEATURES_SHOPPING: FAQItem[] = [
  {
    id: 'feat-shop-1',
    category: 'SHOPPING',
    question: 'How does the wishlist work?',
    answer: 'Hover over any product card in the marketplace and a heart icon will appear in the top-left corner. Click it to save the item to your wishlist. A filled red heart means the item is already saved. You can view all saved items by clicking the heart icon in the navigation bar at the top of the screen. From your wishlist drawer you can add any saved item directly to your cart or remove it.',
  },
  {
    id: 'feat-shop-2',
    category: 'SHOPPING',
    question: 'What is the "Where Every Dollar Goes" breakdown in the product detail view?',
    answer: 'When you open a product\'s detail page, you\'ll see a glass-box pricing breakdown that shows exactly where each dollar of your purchase goes. A four-segment bar splits the sale price into: Merchant Net (what the seller keeps), your elected nonprofit\'s donation (labeled with your nonprofit\'s name), your savings, and the 1% platform fee. The dollar amounts are shown for each segment. This is Good Circles\' commitment to full financial transparency on every transaction.',
  },
  {
    id: 'feat-shop-3',
    category: 'SHOPPING',
    question: 'What are Merchant Stories?',
    answer: 'Merchant Stories is a scrollable carousel that appears at the top of the marketplace, above the product grid. Each card features a local merchant — their business photo, a personal quote from the owner, and an impact stat (e.g., "Donated $1,240 to community causes"). Click "Read Full Story" to open a modal with the merchant\'s full narrative and mission. Stories are a way for you to know who you\'re buying from, not just what you\'re buying.',
  },
];

const FAQ_FEATURES_ECONOMY: FAQItem[] = [
  {
    id: 'feat-econ-1',
    category: 'ECONOMY',
    question: 'Can I add a preset amount to my wallet without typing?',
    answer: 'Yes. In the Wallet view, above the dollar input field, there are four quick-select buttons: $10, $25, $50, and $100. Tapping any button fills the amount field automatically. You can still type a custom amount if you prefer. Once the amount is set, use the Fund Wallet or Withdraw buttons to complete the action.',
  },
  {
    id: 'feat-econ-2',
    category: 'ECONOMY',
    question: 'What is the Impact Leaderboard and how does it work?',
    answer: 'The Impact Leaderboard ranks the community\'s biggest contributors across four categories: Cities (communities by impact-per-member), Merchants (by total nonprofit donations generated), Neighbors (by personal impact generated through purchases), and Nonprofits (by total funds received). Rows animate in with a stagger effect and progress bars fill to show relative standing. In the Neighbors tab, your own row is highlighted in purple with a "You" badge and a message showing how many spots you are from the top position.',
  },
];

const FAQ_FEATURES_MERCHANT: FAQItem[] = [
  {
    id: 'feat-merch-1',
    category: 'MERCHANT',
    question: 'What is the AI Merchant Co-Pilot?',
    answer: 'The AI Merchant Co-Pilot is a set of insight cards shown at the top of your Merchant Dashboard. Each card surfaces a specific observation about your business — for example, a peak sales time, a high repeat-customer rate, a nonprofit funding milestone, or a market gap you could fill. Clicking "Ask Co-Pilot" on any card opens the AI Merchant Advisor panel with that question pre-loaded, so you can instantly get a detailed recommendation. The Co-Pilot is powered by the same AI engine as the full Advisor chat.',
  },
  {
    id: 'feat-merch-2',
    category: 'MERCHANT',
    question: 'What is the Merchant Welcome Kit?',
    answer: 'The first time you log in to your merchant account, a Welcome Kit panel opens automatically. It walks you through four tabs: Welcome (overview of the 10/10/1 model and your role), Digital Presence (your live brand badge and shareable link you can post to social media), In-Store Materials (window decal mockup and QR tent card — print-ready assets coming at launch), and First Steps (a checklist of five actions to take before your first sale). Once you close the kit, it won\'t appear again — but you can revisit these materials from your Settings any time.',
  },
  {
    id: 'feat-merch-3',
    category: 'MERCHANT',
    question: 'What is the "In-Person QR Pay" option in the merchant portal?',
    answer: 'In-Person QR Pay lets customers pay you at a physical location using their Good Circles account — no card reader needed. From your Merchant Portal, navigate to the "In-Person QR Pay" tab to display your merchant QR code on screen or a tablet at your counter. Customers open their Good Circles app, select a product from your listings, and tap pay. The 10/10/1 split executes automatically in real time. You can also use the QR Settlement tab to scan a customer\'s one-time payment token instead.',
  },
];

const FAQ_FEATURES_NONPROFIT: FAQItem[] = [
  {
    id: 'feat-np-1',
    category: 'NONPROFIT',
    question: 'What is the Nonprofit Thank-You notification?',
    answer: 'When your lifetime impact total crosses a milestone — $10, $25, $50, $100, $250, $500, or $1,000 donated — a personalized thank-you message appears after checkout. The message is written in the voice of the nonprofit\'s leadership (e.g., a director\'s name and a specific note about what your donations make possible). The notification shows your new lifetime total and the milestone you just unlocked. It auto-dismisses after 12 seconds, or you can close it early.',
  },
  {
    id: 'feat-np-2',
    category: 'NONPROFIT',
    question: 'Can I preview my impact before selecting a nonprofit?',
    answer: 'Yes. On the "Choose Your Impact" page, hover over any nonprofit card to see a projected impact preview. The preview calculates what your estimated monthly and annual donations would be based on a $100/month average spend at the 10% donation rate — for example, "$10.00/mo · $120/yr." This gives you a concrete, personalized view of your potential impact before you commit. The projection updates automatically if you hover between cards.',
  },
];

const FAQ_FEATURES_GOVERNANCE: FAQItem[] = [
  {
    id: 'feat-gov-1',
    category: 'GOVERNANCE',
    question: 'How can I see how the votes are split on a proposal?',
    answer: 'Each proposal card in the Community Council view shows a two-tone vote bar. The green segment on the left represents the proportion of votes in favor (FOR). The red segment on the right represents votes against (AGAINST). The exact vote counts and percentages are displayed above the bar. An empty bar means no votes have been cast yet. The bar updates live as votes come in.',
  },
  {
    id: 'feat-gov-2',
    category: 'GOVERNANCE',
    question: 'Is there a deadline to vote on a proposal?',
    answer: 'Yes. Every proposal has an expiry date set when it is created. A live countdown timer on each proposal card shows exactly how much time remains — displayed as days and hours (e.g., "4d 6h") or hours and minutes as the deadline approaches. Once the timer hits zero, the proposal closes and no more votes are accepted. The final tally determines whether the proposal passes its consensus threshold.',
  },
];

// ── New features added in the April–May 2026 sprint ─────────────────────────

const FAQ_CDFI: FAQItem[] = [
  {
    id: 'cdfi-1',
    category: 'ECONOMY',
    question: 'What is a CDFI partner and what role do they play on Good Circles?',
    answer: 'CDFI stands for Community Development Financial Institution — a Treasury-certified lender whose mission is to deploy capital in underserved communities. On Good Circles, CDFI partners can review local merchants on the platform, assess their transaction history, and offer loans or credit lines directly through the marketplace. This gives small community businesses access to mission-aligned capital they often cannot get from a traditional bank.',
  },
  {
    id: 'cdfi-2',
    category: 'ECONOMY',
    question: 'How does a CDFI partner sign up?',
    answer: 'CDFIs register through the same signup flow as other roles — select the CDFI card, enter your organization name, Treasury certification number, and optionally the states where you lend. Your account is created immediately, but it is set to "Applied" status. A platform administrator reviews your application and activates your account before you can access the CDFI dashboard or review merchant packages. You will receive confirmation once your account is activated.',
  },
  {
    id: 'cdfi-3',
    category: 'ECONOMY',
    question: 'What does the CDFI dashboard contain?',
    answer: 'The CDFI dashboard has three tabs:\n\n• Loan Applications — review incoming loan requests from merchants. Each application shows the merchant\'s name, requested amount, purpose, and LMI (Low-to-Moderate Income area) eligibility status. You can mark applications as Reviewed, Convert (approve for underwriting), or Decline.\n\n• Merchant Packages — a pre-filtered list of merchants in your lending regions with their transaction volume, nonprofit funding generated, and LMI badge. This lets you proactively identify candidates for capital deployment.\n\n• Settings — configure your target census tracts (FIPS codes), milestone transaction threshold, reporting frequency, and TLR (Transmittal Level Report) column mapping for compliance exports.',
  },
  {
    id: 'cdfi-4',
    category: 'ECONOMY',
    question: 'What is a TLR export and why does it matter?',
    answer: 'A Transmittal Level Report (TLR) is a standardized compliance document required by the CDFI Fund for reporting on capital deployment. From the CDFI dashboard, you can export a TLR as a CSV file that maps Good Circles transaction data to your institution\'s required column format. The column mapping is configurable in your Settings tab so you can match your internal reporting templates without manual reformatting.',
  },
  {
    id: 'cdfi-5',
    category: 'ECONOMY',
    question: 'What is an LMI badge on a merchant listing?',
    answer: 'LMI stands for Low-to-Moderate Income. Merchants whose physical location falls within a census tract designated as LMI by the FFIEC (Federal Financial Institutions Examination Council) receive an LMI badge on their profile. For CDFI partners, this is a key qualification signal — loans to businesses in LMI areas typically meet the national objective requirements for CDFI Fund reporting and CDBG compliance.',
  },
];

const FAQ_IMPACT_MAP: FAQItem[] = [
  {
    id: 'impact-1',
    category: 'CORE',
    question: 'What is the Impact Transparency Map?',
    answer: 'The Impact Transparency Map is a live, interactive visualization of Good Circles\' economic activity across the United States. It shows a tile-map cartogram of all 50 states and DC, colored by total transaction volume. You can click any state to see a city-level breakdown, then click a city to see its individual metrics. The map is available to all signed-in users and is designed to show the real community impact the platform generates — merchant activity, nonprofit funding, and economic health — at any geographic scale.',
  },
  {
    id: 'impact-2',
    category: 'CORE',
    question: 'What is Demo Mode vs. Live Mode on the Impact Map?',
    answer: 'The map has two data modes, switchable from the button at the top right:\n\n• Demo Mode — shows deterministic simulation data scaled to real US state population distributions. The same state always shows the same projected numbers, making it consistent for presentations and demos. This mode gives a realistic picture of what the platform will look like at scale.\n\n• Live Mode — shows only real Good Circles transaction data pulled directly from the platform\'s database. During early beta, this data will be sparse. As the merchant and member base grows, Live Mode becomes the primary view.\n\nBoth modes can be used at any time.',
  },
  {
    id: 'impact-3',
    category: 'CORE',
    question: 'What is the Neighborhood Economic Health Score?',
    answer: 'The Economic Health Score is a composite 0–100 metric shown for whatever geographic area you\'re currently viewing — national, state, or city. It is calculated from four weighted factors:\n\n• Merchant density (30%) — how many active merchants relative to the area\'s population\n• Transaction velocity (25%) — average transactions per merchant\n• Nonprofit funding rate (25%) — the percentage of transaction volume directed to nonprofits\n• Volume score (20%) — total volume relative to the highest-volume area on the map\n\nA score of 70+ is "Strong," 40–69 is "Moderate," and below 40 is "Early Stage." The score updates as you drill down into different geographies.',
  },
  {
    id: 'impact-4',
    category: 'GOVERNANCE',
    question: 'How do I export an impact report for my city or state?',
    answer: 'Click the "Export Report" button in the top right of the Impact Map. This opens a print dialog with a formatted PDF containing two sections:\n\n1. General Impact Report — transaction volume, nonprofit funding, merchant count, transaction totals, and your Economic Health Score for the selected geography.\n\n2. CDBG Compliance Addendum — documentation formatted for Community Development Block Grant reporting under HUD 24 CFR Part 570. It includes the national objective documentation (LMI Area Benefit), a CAPER narrative paragraph with real numbers filled in, and an IDIS activity reference table with matrix code, accomplishment type, and beneficiary area.\n\nDrill down to the state or city you want to report on before clicking Export — the report reflects whatever level is currently selected.',
  },
  {
    id: 'impact-5',
    category: 'GOVERNANCE',
    question: 'What is CDBG and why does Good Circles generate CDBG-ready reports?',
    answer: 'CDBG stands for Community Development Block Grant — a federal program administered by HUD that funds economic development, housing, and public services in low-to-moderate income communities. Many cities and counties that Good Circles operates in receive CDBG funding and are required to report on how that funding generates economic benefit for LMI residents.\n\nGood Circles generates CAPER (Consolidated Annual Performance and Evaluation Report) narrative language and IDIS (Integrated Disbursement and Information System) activity data automatically from real platform transaction data. This means municipal partners and CDFI partners can use Good Circles data directly in their HUD reporting without manual data collection.',
  },
];

export const INITIAL_FAQ: FAQItem[] = [
  ...FAQ_CORE,
  ...FAQ_SHOPPING,
  ...FAQ_ECONOMY,
  ...FAQ_MERCHANT,
  ...FAQ_NONPROFIT,
  ...FAQ_SECURITY,
  ...FAQ_GOVERNANCE,
  ...FAQ_FEATURES_CORE,
  ...FAQ_FEATURES_SHOPPING,
  ...FAQ_FEATURES_ECONOMY,
  ...FAQ_FEATURES_MERCHANT,
  ...FAQ_FEATURES_NONPROFIT,
  ...FAQ_FEATURES_GOVERNANCE,
  ...FAQ_CDFI,
  ...FAQ_IMPACT_MAP,
];

/**
 * Every product category, mapped to its tax treatment.
 *
 * Products are split two ways and only two ways: grocery at the reduced rate,
 * everything else at the standard rate. The mapping is explicit rather than
 * guessed from keywords, because a merchant picks a category from a fixed list
 * -- so there is nothing to infer, and inference on a known list is a way to be
 * wrong quietly.
 *
 * Every one of the listed categories appears here. A category added to the list
 * without being added here falls to the keyword check below, which is a safety
 * net rather than a design.
 *
 * DINING IS NOT GROCERY. It is the one entry that looks like food and is not:
 * Mississippi's reduced rate covers food for human consumption, which excludes
 * prepared and hot food. A restaurant meal is standard-rated. Getting this
 * backwards would under-collect on every prepared-food sale, and under-collected
 * tax is the platform's liability.
 *
 * PET CARE IS NOT GROCERY for the same reason in reverse: pet food is food, but
 * not food for HUMAN consumption.
 */
export const CATEGORY_TAX_CLASS: Record<string, TaxClass> = {
  'groceries & staples': 'GROCERY',

  'housing & real estate': 'STANDARD',
  'utilities & power': 'STANDARD',
  'connectivity': 'STANDARD',
  'health & pharmacy': 'STANDARD',
  'wellness': 'STANDARD',
  'transportation': 'STANDARD',
  'home maintenance': 'STANDARD',
  'professional services': 'STANDARD',
  'education': 'STANDARD',
  'insurance': 'STANDARD',
  'dining': 'STANDARD',          // prepared food -- see above
  'retail': 'STANDARD',
  'electronics': 'STANDARD',
  'entertainment': 'STANDARD',
  'travel': 'STANDARD',
  'pet care': 'STANDARD',        // not human consumption -- see above
  'childcare': 'STANDARD',
  'business': 'STANDARD',
  'sports': 'STANDARD',
  'art & creative': 'STANDARD',
  'fitness': 'STANDARD',
  'gifts': 'STANDARD',
};

/**
 * The tax class a category implies.
 *
 * Deterministic for every category in the list. For anything else -- an import,
 * a renamed category, a legacy row -- it falls back to a keyword check, and then
 * to STANDARD, because Mississippi's default is taxable and under-collecting is
 * the platform's liability while over-collecting is a refundable error.
 */
export function suggestedTaxClass(category: string | null | undefined): TaxClass {
  const key = (category ?? '').trim().toLowerCase();
  const mapped = CATEGORY_TAX_CLASS[key];
  if (mapped) return mapped;

  // Safety net only, for a category this map has not been taught.
  if (/\bfood\b|grocer|produce|vegetable|fruit|egg|dairy|milk|honey|jam|preserve|meat|poultry/.test(key)) {
    return 'GROCERY';
  }
  return 'STANDARD';
}

/** The categories that carry the reduced grocery rate. */
export function groceryCategories(): string[] {
  return Object.entries(CATEGORY_TAX_CLASS)
    .filter(([, cls]) => cls === 'GROCERY')
    .map(([name]) => name);
}

/**
 * The tax class a merchant can choose. Products split two ways and only two
 * ways: grocery at the reduced rate, everything else at the standard rate.
 *
 * EXEMPT exists in the underlying type for internal use -- a cancellation fee is
 * not a sale of goods -- but it is never a choice a merchant makes, so it is
 * kept out of this type and out of the listing form.
 */
export type MerchantTaxClass = 'STANDARD' | 'GROCERY';

/** The category's tax class, narrowed to the two a merchant can pick. */
export const merchantTaxClass = (category: string | null | undefined): MerchantTaxClass =>
  suggestedTaxClass(category) === 'GROCERY' ? 'GROCERY' : 'STANDARD';

export const PRODUCT_CATEGORIES = [
  "Housing & Real Estate",
  "Utilities & Power",
  "Connectivity",
  "Groceries & Staples",
  "Health & Pharmacy",
  "Wellness",
  "Transportation",
  "Home Maintenance",
  "Professional Services",
  "Education",
  "Insurance",
  "Dining",
  "Retail",
  "Electronics",
  "Entertainment",
  "Travel",
  "Pet Care",
  "Childcare",
  "Business",
  "Sports",
  "Art & Creative",
  "Fitness",
  "Gifts"
];

export const COMMUNITIES: Community[] = [
  { id: 'msa-cjx', name: 'Central Mississippi — Jackson Metro',        memberCount: 0, fiscalPolicy: { ...DEFAULT_POLICY, taxRate: 0.08 } }, // Jackson adds 1% local
  { id: 'msa-njx', name: 'North Mississippi — Oxford/Tupelo',          memberCount: 0, fiscalPolicy: { ...DEFAULT_POLICY, taxRate: 0.0725 } }, // Tupelo adds 0.25% local
  { id: 'msa-sjx', name: 'South Mississippi — Hattiesburg/Biloxi',     memberCount: 0, fiscalPolicy: { ...DEFAULT_POLICY, taxRate: 0.07 } },
];
