# Runbook — security incident response

For the person on the keyboard at 3am. `SECURITY.md` is the outward-facing
disclosure policy; this is what you actually do.

Good Circles is a one-person operation. There is no on-call rotation and no
second pair of eyes, so this plan is written for someone working alone and
tired. **Containment first, diagnosis second, explanation last.** You can always
reconstruct what happened from the logs. You cannot un-leak data.

---

## Severity

Judge by consequence, not by how alarming it looks.

| | What it means | Examples |
|---|---|---|
| **SEV1** | Money is moving wrongly, or member data is exposed | A `PLATFORM` account is compromised · a Stripe key is leaked · the split is paying the wrong party · personal data is readable by someone who should not see it |
| **SEV2** | The platform is down or a control has failed open | The app will not boot · a route lost its auth guard · the backup job has silently stopped |
| **SEV3** | Contained, no live exposure | A dependency CVE with no reachable path · a single member's bad data · a failed send |

SEV1 and SEV2: act now, at whatever hour it is. SEV3 waits for morning.

---

## First fifteen minutes

1. **Write down the time and what you saw**, in a file, before you change
   anything. You will not remember accurately afterwards, and the first
   observation is the one that dates the incident.
2. **Contain.** See the per-scenario sections below. Containment usually means
   revoking access, not deleting anything.
3. **Do not delete evidence.** Not the suspicious account, not the logs, not the
   damaged database. Deactivate instead of deleting — `isActive: false` blocks
   sign-in and leaves the record intact.
4. **Only then** work out what happened.

---

## Where the evidence is

| Question | Where to look |
|---|---|
| Who signed in, when, from where, and what was refused | `AuthEvent` table — sign-ins, failures, lockouts, password and role changes, with IP and user agent. Retained 12 months. |
| What an administrator did | `AdminAuditLog` table — including `REFERRAL_BONUS_MARKED_PAID`, `EDIT_USER_EMAIL_CHANGED`, `RESEND_CONFIRMATION_EMAIL` |
| What money actually moved | Stripe Dashboard (Payments, Connect → Transfers). **Stripe is the authority, not our database** |
| What the server said | Railway → service → Logs. Rotated, so capture anything you need now |
| What the state was before | The backup bucket — `docs/RUNBOOK-backups.md` |

Useful first query, once you have a suspect address or account:

```sql
SELECT "createdAt", event, succeeded, reason, "ipAddress", "userAgent"
FROM "AuthEvent"
WHERE email = lower('<address>') OR "userId" = '<id>'
ORDER BY "createdAt" DESC
LIMIT 200;
```

---

## Scenario: an admin account is compromised

The worst case here. A `PLATFORM` account can read every member's data and mark
a referral payout as paid.

1. **Deactivate the account** — Admin Portal → User Management → set inactive.
   Sign-in checks `isActive`, so this takes effect on the next request.
2. **Force every session to end**: change that account's password. Password
   changes stamp `passwordChangedAt`, and `refresh` refuses any token issued
   before it — so existing access tokens die within fifteen minutes and cannot
   be renewed.
3. **If you cannot tell which account, or tokens themselves may be stolen**,
   rotate `JWT_SECRET` and `JWT_REFRESH_SECRET` in Railway and deploy. This
   signs out **every member on the platform** immediately. It is disruptive and
   it is correct when tokens are in play. Remember a Railway variable change is
   staged until you press Deploy.
4. Pull that account's `AdminAuditLog` and `AuthEvent` rows for the full window.
5. **Check for payouts marked paid** that nobody paid:
   `SELECT * FROM "AdminAuditLog" WHERE action LIKE 'REFERRAL_BONUS%' ORDER BY "createdAt" DESC;`
6. Check whether any member's email address was changed — that is how an
   attacker keeps access after you lock them out.
7. **Retire the recovery codes.** If that account had two-factor on, ten
   single-use recovery codes exist, and any one of them is a second way in that
   a password change does not touch. In Admin Settings, turn two-factor off and
   enrol again — that issues a fresh set and deletes the old one. Check whether
   any were already spent:
   `SELECT "usedAt" FROM "TotpRecoveryCode" WHERE "userId" = '<id>' AND "usedAt" IS NOT NULL;`
   A spent code you did not use yourself means the attacker had the list, not
   just the password.
8. Confirm whether the account even had a second factor:
   `SELECT email, "totpEnabledAt" FROM "User" WHERE role IN ('PLATFORM','PLATFORM_VIEWER');`
   NULL means a password was the only thing in front of it, which widens what
   you have to assume the attacker reached.

## Scenario: a Stripe key or webhook secret leaks

1. Roll the key in the Stripe Dashboard **first**. The old key dies immediately;
   Good Circles breaks until step 2, which is the right order.
2. Set the new value in Railway and deploy.
3. Reconcile: Stripe Dashboard → Payments for the exposure window. Look for
   charges or refunds Good Circles did not initiate.
4. A leaked **webhook secret** is quieter and worse: events get rejected,
   transactions sit at `PENDING` forever and nothing on screen says so. After
   rotating, check for `PENDING` transactions in the window and reconcile them
   against Stripe.

## Scenario: member data exposure

1. Establish **what fields, whose, and for how long** before saying anything to
   anyone. The scope determines every obligation that follows.
2. Preserve the logs that show the access.
3. Tax identifiers are encrypted at rest (`FIELD_ENCRYPTION_KEY`); if that key
   was also exposed, treat the identifiers as exposed.
4. **Notification is a legal question with a clock on it.** Mississippi has a
   breach-notification statute, and the people affected may be in other states
   with their own. Call counsel the same day — do not improvise the timeline and
   do not wait until the investigation is finished to make that call.

## Scenario: the app will not boot

Usually a migration. `npm start` runs `prisma migrate deploy` before the server
starts, so a failed migration is an outage rather than a failed build.

1. Railway → Deployments → **roll back** to the last good deployment. That
   restores the code; it does **not** undo a migration that already applied.
2. Read the boot logs for the failing statement.
3. If the migration half-applied, fix forward with a new migration rather than
   editing the one that shipped. A migration that has run anywhere is history.

## Scenario: data loss or corruption

Follow `docs/RUNBOOK-backups.md` → *Restoring production after a real loss*. The
step people forget is reconciling Stripe for anything that settled after the
dump: the money moved, and the restored database does not know.

---

## Communication

**Members** hear from you when their data or their money is affected — and then
plainly: what happened, what it means for them, what you have done, what they
should do. No euphemism. A platform asking people to trust it with where their
money goes does not get to be vague about this.

**Nonprofits and merchants** hear from you if a payout is delayed or wrong, with
the real reason and the real date it will be fixed.

**Silence is the one choice that always makes it worse.** If you do not yet know
the scope, say that, and say when you will next update them.

---

## Afterwards

Within a week, write up: what happened, the timeline, how it was found, how long
it was live, what the actual impact was, and what change prevents a repeat.
Blameless — the useful question is which control was missing, not who typed the
command.

Add it to the Completed table in `COMPLIANCE_CALENDAR.md`.

---

## Known gaps in this plan

Honest, because a plan that overstates its own readiness is worse than none:

- **No second responder.** If you are unavailable, nothing in here happens.
  Naming one trusted person who can at least deactivate accounts and roll back a
  deployment is the single highest-value improvement to this document.
- **Admin two-factor is built but may not be enrolled.** TOTP is available to
  `PLATFORM` and `PLATFORM_VIEWER` from Admin Settings as of 2026-12-26, but it
  protects nothing until each account switches it on, and nothing in the product
  forces that. Before treating an admin account as second-factor protected,
  check: `SELECT email, "totpEnabledAt" FROM "User" WHERE role IN
  ('PLATFORM','PLATFORM_VIEWER');` — a NULL means password alone. Enrolment is
  tracked in `COMPLIANCE_CALENDAR.md`.
- **A recovery code is a second way in.** Ten are issued per account. If an
  admin compromise is suspected and the attacker may have had the recovery
  codes, disabling and re-enrolling TOTP retires the old set; changing the
  password alone does not.
- **This plan has never been rehearsed.** Walking through the admin-compromise
  scenario once, on a test account, is worth more than another page of writing.
- **`security@goodcircles.org` is not confirmed as monitored.** If it is not, the
  disclosure policy in `SECURITY.md` points researchers at a void.
