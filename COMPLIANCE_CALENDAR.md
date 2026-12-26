# Compliance & Security Calendar

Recurring obligations and review cadences for Good Circles. Owner-run unless a CI
job is named. Dates are the **next due** date; update after each completion. Seeded
from the 2026-07-09 compliance audit (`COMPLIANCE_AUDIT.md`).

## Continuous (automated in CI — `.github/workflows/compliance.yml`)
- **Secret scanning** (gitleaks) — every push/PR.
- **Dependency audit gate** (fail on unallowlisted high/critical) — every push/PR. Backend + marketing.
- **PCI SAQ-A tripwire** (no card data / no `req.body` logging on payment routes) — every push/PR.
- **Security-headers presence** (marketing `_headers`) — every push/PR.
- **Accessibility** (axe WCAG 2.1 A/AA) + **dist audit** (links/metas/JSON-LD) — every push/PR.
- **Claim-consistency** (published splits match `splitRates.ts`) — every push/PR.

## Weekly / Monthly
- **Monthly — dependency audit review:** review `audit-gate` allowlist (currently `astro`, `esbuild`); confirm each is still justified and no new high/critical slipped the net.
- **Monthly — open retention items:** confirm the data-retention job ran (webhook events, unconverted clicks); evaluate automating `EmailRecipient`/`EmailCampaign` + `InboundEmail` retention (see `DATA_PRACTICES.md`).
- **Monthly — access review:** review who holds `PLATFORM` / `PLATFORM_VIEWER` roles and rotate as needed.

## Completed — dated record

SOC 2 asks for evidence that a recurring control actually ran, not just that it
is scheduled. Add a row here each time one is completed; do not remove rows.

| Date | Control | What was done | Next due |
|---|---|---|---|
| 2026-12-23 | Backup restore test (D16) | Restored `postgres/goodcircles-2026-12-23T09-18-10.sql.gz` (80 MB) into a scratch database. Verified 5 Users, 1 Merchant, 1 Nonprofit, 4 referral tiers matching `seedTiers()`, and the `ReferralBonusPayout_referralId_tierId_key` unique index. Logged in `docs/RUNBOOK-backups.md`. | 2027-03-23 |
| 2026-12-26 | Restore runbook (D16) | Production-recovery procedure written, including the Stripe reconciliation step for transactions settled after the dump, and the ~24h recovery window stated explicitly. `docs/RUNBOOK-backups.md`. | — (one-time) |
| 2026-12-26 | Incident response plan | Written: `docs/RUNBOOK-incident-response.md`. Severity definitions tied to consequence, a first-fifteen-minutes sequence, where the evidence lives (`AuthEvent`, `AdminAuditLog`, Stripe, Railway logs, the backup bucket), and containment steps for admin compromise, a leaked Stripe key, data exposure, a failed boot and data loss. Its own known gaps are listed in it. **Never rehearsed** — walking the admin-compromise scenario once on a test account is the next step. | Rehearse by 2027-03-31 |
| 2026-12-26 | Authentication audit log | `AuthEvent` shipped (`a3ed3e35`): sign-ins, failures, refusals, lockouts, password and role changes, with IP and user agent, retained 12 months by the daily retention job. Makes "who signed in to this account, and when" answerable for the first time. | — |
| 2026-12-26 | PAT embedding check (D12) | Verified `.git/config` contains no credential: both remotes are plain `https://github.com/...` URLs, zero matches for a token pattern. **The embedding is resolved. Revoking the token that was previously embedded is a separate act and is still outstanding** — see HUMAN REQUIRED below. | — |

| 2026-12-26 | Admin two-factor, built (D2) | TOTP available to `PLATFORM` and `PLATFORM_VIEWER` accounts, enrolled from Admin Settings. Enrolment stays inert until a live code confirms it, so a mis-scan cannot lock out the only administrator; ten single-use recovery codes, stored as hashes; disabling requires a current code; a wrong code counts toward the account lockout, so the six-digit code is not free to brute-force behind a known password. Checked against the RFC 6238 test vectors. Deployed `6436fde6`; the `User` columns and `TotpRecoveryCode` verified present in production. **Built is not enrolled** — see HUMAN REQUIRED below. | — (one-time) |

| 2026-12-26 | Admin two-factor, enrolled (D2) | Primary `PLATFORM` account enrolled, recovery codes saved off-device — confirmed by Timothy. This also settles `FIELD_ENCRYPTION_KEY`: enrolment cannot issue a QR code unless the key decodes to 32 bytes, so a successful enrolment is proof the key is valid, which a connected app could not read directly. Any `PLATFORM_VIEWER` account enrols separately and is not covered by this row. | Re-check at each access review |

| 2026-12-26 | Right-to-erasure made real (DSR) | Two defects in a published right. Erasure was **self-service only** — `deleteMyAccount` acts on `req.user.id` and there was no admin-initiated path, so anyone who had lost access to their account, or who simply emailed support, could not be erased at all. And the scrub was **incomplete**: it reached the `User` row and waitlist records but left the address verbatim in `EmailRecipient.emailAddress`/`toName` (one row per campaign email ever sent) and in `AuthEvent.email`/`ipAddress`/`userAgent`; the password hash and TOTP secret also survived. Both fixed: the scrub moved into `accountErasureService` so the member path and the new `POST /api/admin/users/:userId/anonymize` cannot diverge, and extended to those tables. Admin path requires a reason, records the administrator as actor, and refuses to target itself or any admin account. Inbound support mail is reported for a human decision rather than deleted. 20 tests. | — (one-time) |

| 2026-12-26 | Credentials withheld from admin responses (D2) | `getUsers`, `updateUserStatus` and `editUser` each returned the raw Prisma user row, so `passwordHash` reached the browser on every user list, activate/deactivate and profile edit — and `totpSecret` joined it the same morning two-factor shipped, because a column was added to that table and the queries were never revisited. Replaced with `ADMIN_USER_SELECT`, an allow-list, so the next sensitive column is withheld by default rather than exposed until noticed. Deployed `260d1fd5`. 6 tests. | — (one-time) |
| 2026-12-26 | Accessibility audit, merchant portal (I2) | First axe-core pass (WCAG 2.1 AA) against the live app and the first against anything past the login screen. Found 3 rules over 26 nodes: 18 colour-contrast (17 of them Tailwind stock `slate-400` at 2.63:1 against the 4.5:1 AA needs, used 772× across 95 files), 5 buttons with no accessible name, 3 form fields whose visible label was never associated. Fixed by overriding the colour token once in `@theme` rather than editing 772 sites, plus a descendant rule for dark surfaces where darkening inverted the problem, `aria-label`/`role="switch"` on the icon buttons and toggles, and `htmlFor`/`id` in `InputBlock`. Re-verified against the deployed app: **0 violations, 26 passes**. Deployed `260d1fd5` and `f46e4ef9`. **Method, so this is repeatable:** open the app in the browser pane, inject `axe-core` from cdnjs, run against `wcag2a/wcag2aa/wcag21a/wcag21aa`, compare violation-node counts before and after. | Re-run per portal; see open items |

## Quarterly
- **Backup restore test:** verify Railway Postgres PITR/backups are enabled and perform a **test restore** to a scratch database; record the result in the table above. (Audit D16 — first completed 2026-12-23.)
- **Secret rotation:** rotate `JWT_SECRET`/`JWT_REFRESH_SECRET`, Stripe/Resend keys as policy dictates; confirm no secret is present in `.git/config` remotes.
- **Access-control spot check:** re-run the RBAC review for any new routes (every admin/compliance route has `authorizeRole`).
- **Incident-response rehearsal:** walk one scenario from `docs/RUNBOOK-incident-response.md` end to end on a test account — the admin-compromise one first. A plan nobody has followed once is a document, not a control.

## Annually
- **Full compliance audit re-run** (regenerate `COMPLIANCE_AUDIT.md`; refresh PII map + before/after grades).
- **`security.txt` renewal:** update `Expires` in `marketing/public/.well-known/security.txt` (currently **2027-07-09**). Do not let it lapse.
- **SOC 2 readiness review** (see `COMPLIANCE_AUDIT.md` §SOC 2 appendix): re-map controls, close gaps.
- **Astro major-version migration** evaluation (5.x → 7.x) to clear the allowlisted advisory.

## HUMAN REQUIRED — one-time, before onboarding real users (from the audit)
- [ ] **Revoke the GitHub PAT that was previously embedded** in `.git/config` remotes. (D12 — CRITICAL) The embedding itself is gone — verified 2026-12-26, both remotes are plain URLs with no credential — but a token that once sat in a config file should be treated as exposed and revoked in GitHub regardless. Only you can do that: GitHub → Settings → Developer settings → Personal access tokens.
- [ ] **Wire Stripe Connect money-out** as a facilitator (destination charges/transfers) — legal-design decision with counsel. (B2)
- [ ] **Set `EMAIL_PHYSICAL_ADDRESS`** to a real postal/PO-box before any marketing send. (E2)
- [ ] **Decide the minimum age** (13 / 16 / 18) — drives COPPA/parental-consent posture. Implemented default is 16+. (F)
- [x] **Enrol two-factor on the primary admin account** (D2). Done 2026-12-26 — enrolled and recovery codes saved, confirmed by Timothy. **If a `PLATFORM_VIEWER` account exists it still needs its own enrolment**; each account's second factor is separate, and a view-only account can read every member record on the platform. To check who is still on a password alone: `SELECT email, "totpEnabledAt" FROM "User" WHERE role IN ('PLATFORM','PLATFORM_VIEWER');`
- [x] **Set `FIELD_ENCRYPTION_KEY`** (32-byte) in production before any TIN is stored. (Phase 4) Done — confirmed 2026-12-26. The variable's presence was visible in the production service, but its value is not readable by a connected app, so the length was unconfirmed until enrolment. `beginEnrolment` refuses with `TotpNotConfigured` when the key is missing or does not decode to exactly 32 bytes, so a QR code being issued at all is proof the key is valid.
- [~] **Browser-based color-contrast pass.** (I2) Done 2026-12-26 for the signed-in merchant portal — see the dated row above; the live app now returns zero axe violations there. **Still unchecked:** the logged-out marketplace, the neighbour, nonprofit and admin portals, the Astro marketing site, and anything with an actual screen reader rather than a DOM audit. Note the audit found gold-on-white was *not* the problem — `slate-400` was.
- [x] **Write the restore runbook.** (D16) Done 2026-12-26 — `docs/RUNBOOK-backups.md` now covers verification, production recovery, Stripe reconciliation and a dated restore-test log.
- [ ] **Enable & verify Railway PITR/backups.** (D16) The scheduled dump-to-bucket job is the backup in use; PITR on the managed Postgres is separate and has not been confirmed enabled.
- [ ] **Attorney review** of money-flow (audit §B), tax nexus/1099-K posture, and `DATA_PRACTICES.md`. (B, Phase 4)
- [ ] **Confirm the `security@goodcircles.org` alias** routes to a monitored inbox. `SECURITY.md` points researchers at it; if nobody reads it, the disclosure policy sends them into a void and they will post publicly instead.
- [ ] **Name a second responder.** Good Circles is a one-person operation, so if you are unavailable nothing in the incident-response runbook happens. One trusted person who can deactivate an account and roll back a deployment is the single highest-value gap in that plan.
- [ ] **Apply the held tax migration** (`docs/HELD-MIGRATION-tax-scaffolding.md`) after review, if/when tax capture is enabled.
