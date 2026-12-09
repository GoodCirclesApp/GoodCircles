// Reconcile historical Transaction rows against Stripe.
//
// WHY THIS EXISTS
// ---------------
// Until migration 20261208180000_add_transaction_lifecycle, the Transaction model
// had no status column, and createCheckout wrote the row BEFORE redirecting the
// customer to Stripe Checkout. Any customer who reached Stripe and did not pay
// left behind a row that counted permanently toward gross sales, nonprofit
// shares and merchant net.
//
// That migration defaults existing rows to 'COMPLETED' deliberately: a 'PENDING'
// default would have retroactively zeroed every historical figure on the
// platform. The consequence is that genuinely abandoned historical rows are
// still marked COMPLETED and still counted. This script finds them and corrects
// them, by asking Stripe what actually happened.
//
// RUN THIS BEFORE THE FIRST NONPROFIT STATEMENT GOES OUT. Those statements are a
// representation to a charity about money it is owed; overstating them is worse
// than a reporting bug.
//
// USAGE
//   Dry run (default - reads only, changes nothing):
//     DATABASE_URL=<prod> STRIPE_SECRET_KEY=<live> node scripts/reconcile-transactions.mjs
//
//   Apply:
//     DATABASE_URL=<prod> STRIPE_SECRET_KEY=<live> node scripts/reconcile-transactions.mjs --apply
//
//   Limit the scan (useful for a first look):
//     ... node scripts/reconcile-transactions.mjs --limit 200
//
// SAFETY
//   - Dry run unless --apply is passed explicitly.
//   - Only ever moves COMPLETED/PENDING -> ABANDONED. Never the reverse, never a
//     delete, never a change to any amount.
//   - Rows with no stripeCheckoutSessionId are skipped: they are internal/QR
//     transactions that settled synchronously and were never Stripe's to confirm.
//   - A session Stripe cannot find is reported and skipped, not assumed abandoned.
//   - Idempotent. Re-running changes nothing further.

import { PrismaClient } from '@prisma/client';
import Stripe from 'stripe';

const APPLY = process.argv.includes('--apply');
const limitArg = process.argv.indexOf('--limit');
const LIMIT = limitArg !== -1 ? Number(process.argv[limitArg + 1]) : undefined;

if (!process.env.STRIPE_SECRET_KEY) {
  console.error('STRIPE_SECRET_KEY is required. Nothing was read or changed.');
  process.exit(1);
}

const prisma = new PrismaClient();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: '2025-01-27.acacia' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function money(n) {
  return `$${Number(n ?? 0).toFixed(2)}`;
}

const candidates = await prisma.transaction.findMany({
  where: {
    status: { in: ['COMPLETED', 'PENDING'] },
    stripeCheckoutSessionId: { not: null },
  },
  select: {
    id: true,
    status: true,
    stripeCheckoutSessionId: true,
    grossAmount: true,
    nonprofitShare: true,
    merchantNet: true,
    createdAt: true,
    nonprofit: { select: { orgName: true } },
  },
  orderBy: { createdAt: 'asc' },
  ...(LIMIT ? { take: LIMIT } : {}),
});

console.log(`\n${APPLY ? 'APPLY' : 'DRY RUN'} — ${candidates.length} transaction(s) with a Stripe session to verify.\n`);

let paid = 0;
let abandoned = 0;
let missing = 0;
let errored = 0;
let reclaimedNonprofit = 0;
let reclaimedGross = 0;
const perNonprofit = new Map();

for (const [i, tx] of candidates.entries()) {
  if (i > 0 && i % 25 === 0) {
    console.log(`  … ${i}/${candidates.length}`);
    await sleep(250); // stay well inside Stripe's rate limit
  }

  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(tx.stripeCheckoutSessionId);
  } catch (err) {
    if (err?.statusCode === 404 || err?.code === 'resource_missing') {
      missing++;
      console.log(`  MISSING  ${tx.id}  session ${tx.stripeCheckoutSessionId} not found in Stripe — SKIPPED, verify by hand`);
    } else {
      errored++;
      console.error(`  ERROR    ${tx.id}  ${err?.message ?? err}`);
    }
    continue;
  }

  // 'paid' is the only state that means money was actually taken. 'unpaid' and
  // 'no_payment_required' both mean this row should never have counted.
  if (session.payment_status === 'paid') {
    paid++;
    if (tx.status !== 'COMPLETED' && APPLY) {
      await prisma.transaction.update({
        where: { id: tx.id },
        data: { status: 'COMPLETED', completedAt: new Date(session.created * 1000) },
      });
      console.log(`  FIXED    ${tx.id}  was ${tx.status}, Stripe says paid -> COMPLETED`);
    }
    continue;
  }

  abandoned++;
  reclaimedNonprofit += Number(tx.nonprofitShare ?? 0);
  reclaimedGross += Number(tx.grossAmount ?? 0);
  const org = tx.nonprofit?.orgName ?? '(unknown)';
  perNonprofit.set(org, (perNonprofit.get(org) ?? 0) + Number(tx.nonprofitShare ?? 0));

  console.log(
    `  ABANDON  ${tx.id}  ${tx.createdAt.toISOString().slice(0, 10)}  ` +
    `gross ${money(tx.grossAmount)}  nonprofit ${money(tx.nonprofitShare)}  ` +
    `(${org})  stripe=${session.payment_status}`,
  );

  if (APPLY) {
    await prisma.transaction.update({
      where: { id: tx.id },
      data: { status: 'ABANDONED' },
    });
  }
}

console.log('\n' + '─'.repeat(72));
console.log(`  verified paid        ${paid}`);
console.log(`  abandoned            ${abandoned}`);
console.log(`  session not found    ${missing}   (skipped — verify by hand)`);
console.log(`  errors               ${errored}`);
console.log('─'.repeat(72));

if (abandoned > 0) {
  console.log(`\n  Figures these rows were inflating:`);
  console.log(`    gross sales          ${money(reclaimedGross)}`);
  console.log(`    nonprofit shares     ${money(reclaimedNonprofit)}`);
  console.log(`\n  By nonprofit — this is the amount each was being over-credited:`);
  for (const [org, amt] of [...perNonprofit.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${money(amt).padStart(12)}   ${org}`);
  }
  if (!APPLY) {
    console.log(`\n  Nothing was changed. Re-run with --apply to correct these rows.`);
  } else {
    console.log(`\n  ${abandoned} row(s) set to ABANDONED and excluded from all figures.`);
  }
}

if (missing > 0) {
  console.log(
    `\n  ${missing} session(s) could not be found in Stripe. That usually means the key ` +
    `belongs to a different account or mode (test vs live) than the one that created them. ` +
    `Check before assuming anything about those rows.`,
  );
}

await prisma.$disconnect();
