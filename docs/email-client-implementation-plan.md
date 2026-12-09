# Good Circles — Admin Email Client Implementation Plan

> **Status:** Planning · **v1.0** · 2026-05-30
> Companion to `docs/tax-compliance-implementation-plan.md` and `docs/qr-cash-flow-implementation-plan.md`.
> **No dependency on the SALT/tax work** — this can be built independently before the September 2026 launch.

---

## 1. Objective

Turn the admin "email tool" from a single-recipient plain-text box into a real, on-brand email client, measured against four objectives:

1. **Functionality** — parity with a mainstream tool (Gmail-compose richness + Mailchimp-lite sending).
2. **Simplicity** — intuitive; the admin never writes HTML and can't produce broken/off-brand output.
3. **Efficiency** — reusable templates/attachments/segments; one dashboard for *all* platform email.
4. **Consistency** — every finished email is polished, professional, and identically branded.

---

## 2. Current-state baseline (code-grounded, verified 2026-05-30)

### The four email surfaces that exist today

| Surface | Location | State |
|---|---|---|
| Transactional senders (6) | `server/src/services/emailService.ts` | Brand helpers `emailHeader/emailFooter/emailButton/emailTable/wrap` + low-level `sendEmail({to,toName,subject,html})`; sim-mode when no `RESEND_API_KEY`. From: `notifications@goodcircles.org`. |
| Waitlist senders (2) | `server/src/services/waitlistEmailService.ts` | `sendWaitlistConfirmEmail`, `sendWaitlistOverflowEmail`. Separate, **nicer** look: role-accent colors, 180px logo, black footer, pill CTA, invite-code card. From: `hello@goodcircles.org`. |
| Generic sends (3) | donor-milestone, 1099-K notice, inbound-reply | Call low-level `sendEmail` with ad-hoc HTML — a third aesthetic. |
| Admin compose | `views/AdminPortalView.tsx` (`composeTo/ToName/Subject/Body`) → `POST /api/email/send` (`server/src/routes/emailRoutes.ts`) | **Single recipient, raw `html` wrapped in bare `<p>` tags.** No attachments, no persistence, no audit, no tracking, no mass send. |
| Inbound | `inboundEmailController.ts` + `InboundEmail` / `InboundEmailReply` models | Resend webhook (Svix-verified); reply-out via `support@goodcircles.org`. Solid; reused for reply-linking below. |

### The 9 automated triggers (all bypass any central tracking)
Merchant registration, nonprofit registration, customer purchase receipt, merchant new-order, wallet top-up, daily donation digest, donor-milestone, 1099-K threshold notice, waitlist confirm + overflow.
*(File:line citations from the 2026-05-28 audit; re-confirm exact lines at implementation.)*

### Schema gap
No outbound-email persistence of any kind. `InboundEmail` / `InboundEmailReply` exist; `CcvCampaign` is unrelated. **Greenfield** for `EmailCampaign` / `EmailRecipient` / `EmailAttachment` / `EmailTemplate` / `EmailUnsubscribe` / `EmailSuppression`.

### The core problem
**Three+ visual identities** ship to real users, the admin compose is a fourth (unstyled), and nothing outbound is tracked or audited.

---

## 3. Target architecture

### Unifying principle
**Every outbound email — individual, role-based, segment, system-wide, AND the 9 automated ones — is an `EmailCampaign` with one or more `EmailRecipient` rows, rendered through a single shared `emailLayoutService`.** A single email is a campaign of size 1. One codepath for audit, attachments, delivery tracking, and reply-linking.

### Two new spine modules
```
server/src/services/emailLayoutService.ts   (NEW — single source of truth for brand rendering)
  wrap({ header, body, footer, context })
  emailHeader({ title, role?, accent? })          // role-aware header tinting
  emailFooter({ variant: 'TRANSACTIONAL'|'MARKETING', context? })
  emailButton({ label, url, style: 'solid'|'pill' })
  emailTable(rows) · emailCallout({ kind, body }) · emailInviteCard({ code, accent })
  emailStepList(steps, accent) · renderBlocks(blocks[])   // block-composer → HTML
  ROLE_ACCENTS · BRAND_TOKENS · FROM_ADDRESSES            // single source of truth

server/src/services/emailCampaignService.ts  (NEW — the send engine)
  createCampaign(...) · resolveRecipients(campaign) · sendCampaign(campaign)
  renderForRecipient(campaign, recipient)  // personalization + layout + plaintext + CID logo
  handleResendWebhook(event)               // delivered/opened/clicked/bounced/complained
  linkInboundReply(inboundEmail)           // close the loop to a campaign recipient
```

### Send pipeline
```
Admin Send → Campaign row (SCHEDULED if future else SENDING)
  → pre-flight: validate from/reply-to alias, subject+body present, attachment total ≤ 40MB (Resend limit),
                MARKETING send blocked if no physical address configured (see §9), recipient count > 0
                and ≤ daily ceiling (see §10); audit-log the decision
  → resolve recipients → snapshot EmailRecipient rows
        INDIVIDUAL: 1 row · ROLE_BASED: users WHERE role=target · SYSTEM_WIDE: all users
        SEGMENT: stored filter applied now · all minus EmailSuppression / EmailUnsubscribe(category)
  → worker iterates in throttled batches (default 10/sec, configurable daily ceiling):
        personalize tokens → emailLayoutService render → plaintext alt → CID logo
        → MARKETING: append CAN-SPAM footer (address + signed unsubscribe link)
        → resend.emails.send({from,to,subject,html,text,attachments}) → recipient.resendId, status=SENT
  → Campaign SENT when all processed (PAUSED on kill-switch, FAILED on catastrophic)
  → Resend webhook → per-recipient delivered/opened/clicked/bounced/complained
        (bounce/complaint also INSERT EmailSuppression; complaint also INSERT EmailUnsubscribe all-categories)
  → Inbound reply arrives → match recent EmailRecipient by from-address (≤90d) → recipient.linkedInboundEmailId
```

For Mississippi-launch volumes (waitlist ≤10k) an in-process throttled loop is sufficient; the worker is written behind an interface so a real queue (BullMQ on Railway Redis) can swap in later.

---

## 4. Schema additions (`prisma/schema.prisma`)

```prisma
model EmailCampaign {
  id              String   @id @default(uuid())
  type            String   // INDIVIDUAL | ROLE_BASED | SYSTEM_WIDE | SEGMENT | AUTOMATED
  status          String   @default("DRAFT") // DRAFT|SCHEDULED|SENDING|SENT|PAUSED|CANCELLED|FAILED
  subject         String
  bodyHtml        String
  bodyText        String?
  blocksJson      Json?    // block-composer source (for re-editing)
  fromAddress     String
  fromName        String
  replyTo         String?
  layoutVariant   String   @default("MARKETING") // TRANSACTIONAL | MARKETING
  accentRole      String?  // NEIGHBOR|MERCHANT|NONPROFIT|CDFI|MUNICIPAL
  targetRole      String?
  targetSegmentJson Json?
  triggerSource   String?  // for AUTOMATED: REGISTRATION_MERCHANT | PURCHASE_RECEIPT | ...
  templateId      String?
  template        EmailTemplate? @relation(fields: [templateId], references: [id])
  scheduledFor    DateTime?
  startedAt       DateTime?
  sentAt          DateTime?
  cancelledAt     DateTime?
  createdById     String?
  createdBy       User?    @relation(fields: [createdById], references: [id])
  recipientCount  Int      @default(0)
  sentCount       Int      @default(0)
  deliveredCount  Int      @default(0)
  openedCount     Int      @default(0)
  clickedCount    Int      @default(0)
  bouncedCount    Int      @default(0)
  complainedCount Int      @default(0)
  unsubscribedCount Int    @default(0)
  recipients      EmailRecipient[]
  attachments     EmailAttachment[]
  createdAt       DateTime @default(now())
  @@index([type]) @@index([status]) @@index([triggerSource])
}

model EmailRecipient {
  id            String   @id @default(uuid())
  campaignId    String
  campaign      EmailCampaign @relation(fields: [campaignId], references: [id])
  userId        String?
  user          User?    @relation(fields: [userId], references: [id])
  emailAddress  String   // snapshot
  toName        String?  // snapshot
  status        String   @default("PENDING") // PENDING|SENT|DELIVERED|OPENED|CLICKED|BOUNCED|COMPLAINED|UNSUBSCRIBED|SUPPRESSED|FAILED
  resendId      String?  // correlate webhooks
  errorMessage  String?
  personalizationJson Json?
  linkedInboundEmailId String?
  sentAt        DateTime?
  deliveredAt   DateTime?
  openedAt      DateTime?
  clickedAt     DateTime?
  bouncedAt     DateTime?
  complainedAt  DateTime?
  unsubscribedAt DateTime?
  @@index([campaignId]) @@index([emailAddress]) @@index([resendId])
}

model EmailAttachment {
  id            String   @id @default(uuid())
  campaignId    String?
  campaign      EmailCampaign? @relation(fields: [campaignId], references: [id])
  filename      String
  contentType   String
  sizeBytes     Int
  storageUrl    String
  isLibraryItem Boolean  @default(false)
  uploadedById  String?
  createdAt     DateTime @default(now())
}

model EmailTemplate {
  id            String   @id @default(uuid())
  name          String
  description   String?
  subject       String
  bodyHtml      String
  bodyText      String?
  blocksJson    Json?
  category      String   // TRANSACTIONAL|NEWSLETTER|ANNOUNCEMENT|WELCOME|OUTREACH|OTHER
  layoutVariant String   @default("MARKETING")
  defaultAccentRole String?
  isActive      Boolean  @default(true)
  createdById   String?
  campaigns     EmailCampaign[]
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
}

model EmailUnsubscribe {
  id           String   @id @default(uuid())
  userId       String?
  emailAddress String
  category     String?  // null = all categories
  reason       String?
  createdAt    DateTime @default(now())
  @@unique([emailAddress, category])
}

model EmailSuppression {
  id           String   @id @default(uuid())
  emailAddress String   @unique
  reason       String   // HARD_BOUNCE|COMPLAINED|INVALID|MANUAL
  createdAt    DateTime @default(now())
}
```
*(Add inverse relations on `User`. Schema change ships via the migration discipline noted in CLAUDE.md §16 — baseline a real migration; do not rely on `db push --accept-data-loss`.)*

---

## 5. API routes (`server/src/routes/emailRoutes.ts`, expanded; all `authenticateToken` + `blockViewOnly`)

```
POST   /api/email/campaigns                 create (draft or send/schedule)
GET    /api/email/campaigns                 list (filter: type, status, date range)
GET    /api/email/campaigns/:id             detail + per-recipient states
POST   /api/email/campaigns/:id/send        send a draft now
POST   /api/email/campaigns/:id/pause       kill-switch
POST   /api/email/campaigns/:id/resend-failures
POST   /api/email/campaigns/:id/test        test-send to admin's own address
POST   /api/email/recipients/preview        resolve count + 5 sample personalized renders
GET    /api/email/templates  · POST /api/email/templates  · PUT/DELETE :id
GET    /api/email/attachments (library) · POST (upload) · DELETE :id
POST   /api/email/webhook/resend            delivery events (Svix-verified, raw body)
GET    /api/email/unsubscribe?token=...     public, signed; records EmailUnsubscribe
```
The legacy `POST /api/email/send` becomes a thin shim that creates an INDIVIDUAL campaign (back-compat) and is then retired.

---

## 6. Admin UI surfaces (`views/AdminPortalView.tsx`)

1. **Composer** — recipient dropdown (Individual / Role / All Users / Segment) with live count; **sender-alias dropdown** (see §9); subject; layout (Transactional/Marketing) + accent; **block-based body builder** (Header / Paragraph / Callout / Data table / CTA / Invite card) with a **live mobile+desktop preview**; personalization-token palette; attachments (from library or upload); recipient preview + 5 sample renders; test-send; send-now / schedule.
2. **Campaigns dashboard** — all campaigns (manual + automated), filterable; per-campaign drill-in (delivery/open/click/bounce/reply states).
3. **Library** — Attachments (reusable, "used in N emails") + Templates (categorized, "use template" hydrates composer).

---

## 7. The 11-sender consolidation (consistency)

### Locked aesthetic: the waitlist look (System B) as the base
`emailLayoutService` adopts **System B (`waitlistEmailService`) as the master aesthetic** — it is the more polished of the two — elevated and made role-aware. The only element kept from System A is its striped data-table (for receipts/order detail). Decision rationale: System B has the 180px gradient header, role-accent colors, white body card, 28px/900 headlines, gradient pill CTA, and branded dark footer; System A is plainer (56px logo, flush layout, solid-rect button).

### Logo handling (fixes the recurring "broken logo")
The broken/soft logo is a **delivery** problem, not resolution. Both systems currently load `${APP_URL}/logos/logo-white-md.png` (240×128) as a **remote image**, which Gmail/Outlook block by default and which 404s if `APP_URL`/deploy is misconfigured. Locked fix:
- **Embed the logo as a CID inline attachment** on every send (renders even when remote images are blocked). **This is the highest-impact change.**
- Source asset: **`public/logos/logo-white.png` (832×445)** displayed at ~180px wide with explicit width/height (crisp on retina). Master vector available at `Good-Circles-Logo-Package/Main Logo/White/good-circles-main-logo-white-rgb.svg` for a fresh 2× export if desired.
- Keep a **hosted-URL + `alt="Good Circles"` fallback** for clients that strip CID (worst case = clean text, never a broken box).
- Root-cause cleanup: verify `APP_URL` is set in Railway and `public/logos/` deploys to `dist/logos/` so the fallback resolves.

### Best-of-both element table
Build `emailLayoutService` by taking **best-of-both** from the two existing systems:

| Element | Adopt from | Why |
|---|---|---|
| Header gradient + logo | Waitlist (180px) | More polished |
| Body card on light bg | Waitlist | Cleaner separation |
| Role-accent color | Waitlist | Genuinely useful; propagate everywhere |
| Striped data table | Transactional | Already good for receipts |
| CTA button | Pill (marketing) / solid-rect (transactional) | Both have a place |
| Footer | Two variants: light transactional / dark CAN-SPAM marketing | Compliance + brand |

Then migrate, **one sender at a time**, verifying each refactor renders the same-or-better against current output before cutover:
- 6 in `emailService.ts` → thin content wrappers over `emailLayoutService`
- 2 in `waitlistEmailService.ts` → same
- 3 generic `sendEmail` callers → same
- Each existing public function (e.g. `sendMerchantWelcomeEmail`) keeps its signature but internally creates an `EmailCampaign{type:AUTOMATED, triggerSource:...}` + 1 `EmailRecipient`, so automated mail joins the unified dashboard and tracking.

*(Recommended scope: all 11 now. Cheaper alternative — new surfaces only, automated later — is possible but re-locks the multi-aesthetic problem.)*

---

## 8. Compliance & safety

- **CAN-SPAM:** marketing (mass/outreach) emails legally require a valid **physical postal address** + working **unsubscribe**. Transactional/individual operational emails are exempt.
- **Physical address — not yet available.** The marketing footer reads the address from a single config value (`EMAIL_PHYSICAL_ADDRESS` env var or a settings record). **Pre-flight blocks any MARKETING send while it is unset** (transactional/individual sends are unaffected). **Action item:** obtain a cheap P.O. box / virtual mailbox before the first mass-marketing send.
- **🚫 Personal email constraint:** the owner's personal Family First email must **never** be used by the system, set as a from/reply-to, hard-coded, or appear anywhere in the codebase, config, seed data, or docs. All system addresses are `@goodcircles.org` aliases only.
- **Unsubscribe + suppression:** per-category unsubscribe (P1); hard-bounce/complaint auto-suppression; suppressed/unsubscribed addresses excluded at recipient resolution.
- **Audit:** every campaign send recorded with actor + timestamp (integrate existing admin audit log).

---

## 9. Sender aliases (locked)

The alias dropdown selects from this documented set (all `@goodcircles.org`):

| Alias | Use |
|---|---|
| `hello@` | Welcomes, outreach, newsletters (marketing/default) |
| `notifications@` | Transactional (receipts, orders, top-ups, digests) |
| `support@` | Replies / support threads (already used for inbound) |
| `founder@` | Personal-touch founder updates / high-touch outreach |

No other from/reply-to addresses are permitted.

---

## 10. Cost model (bootstrapped)

- **Resend free tier: 100 emails/day, 3,000/month.** A single system-wide send to a ~10k waitlist **exceeds free** — needs the **$20/mo (50k) tier** *or* throttled multi-day batching.
- The send worker enforces a **configurable daily ceiling** (`EMAIL_DAILY_CEILING`, default 100) so the platform stays on the free tier until a send genuinely justifies upgrading; large campaigns either warn-and-batch across days or require explicitly raising the ceiling.
- Attachment storage: **Cloudflare R2** (free egress) recommended; S3/Railway-volume are alternatives.

---

## 11. Feature phasing

**P0 (core, launch-ready):** schema + campaign model; `emailLayoutService` + consolidate all 11 senders; block composer + live preview; attachments + library; role-based + system-wide send; personalization tokens; CAN-SPAM footer + unsubscribe + suppression; audit log; test-send; recipient preview + sample renders; sender-alias selector; Resend webhook delivery tracking.

**P1:** saved templates; scheduling; drafts (auto-save); reply-linking; click-tracking redirects (`/r/<token>`); pause/kill-switch; resend-to-failures; CSV recipient import; per-category unsubscribe; "view in browser"; CID inline logo.

**P2:** segment builder; A/B subject testing; approval workflow; send-time optimization; per-link analytics.

---

## 12. Risks

- **Deliverability:** large sends from a young domain risk spam-foldering. Mitigate with plaintext alt, proper SPF/DKIM/DMARC (verify Resend domain config), gradual volume ramp, suppression hygiene.
- **Migration regressions:** refactoring 11 live senders can change rendered output — verify each against current before cutover; keep transactional sends untouched in behavior, only re-skinned.
- **Schema/deploy safety:** must ship via real Prisma migration (CLAUDE.md §16), not `db push --accept-data-loss`.
- **Cost overrun:** uncontrolled mass send burns the Resend tier — the daily-ceiling guard is mandatory, not optional.

---

## 13. Decisions

**Locked:**
- Unified `EmailCampaign`/`EmailRecipient` model; single `emailLayoutService`.
- Migrate all 11 senders (phased, verified).
- Sender aliases: `hello@ / notifications@ / support@ / founder@` only.
- Block-based composer; R2 attachment storage; in-process throttled worker (queue interface stubbed); reply-link window 90 days; transactional-vs-marketing footer split.
- No personal Family First email anywhere; `@goodcircles.org` aliases only.

**Open / blocked:**
- **Physical mailing address** for CAN-SPAM — none exists yet. Marketing sends gated until configured; obtain a P.O. box / virtual mailbox. (Does not block building anything except the first marketing blast.)

---

## 14. Sequencing (epics)

1. **E1 — Layout primitive:** build `emailLayoutService`; migrate the 2 waitlist + 6 transactional + 3 generic senders onto it (consistency win, no new features yet).
2. **E2 — Campaign model:** schema + migration; `emailCampaignService`; wrap the 9 automated triggers as AUTOMATED campaigns; Resend webhook → per-recipient tracking.
3. **E3 — Admin compose v2:** block composer + live preview + personalization + test-send + sender-alias; legacy `/send` shimmed.
4. **E4 — Mass send:** role-based / system-wide / segment resolution; CAN-SPAM footer + unsubscribe + suppression; daily-ceiling guard; recipient preview.
5. **E5 — Attachments + library + templates.**
6. **E6 — Campaigns dashboard** (manual + automated, drill-in, reply-linking).
7. **P1/P2 features** as prioritized in §11.

E1+E2 deliver the consistency and tracking wins even before the new compose UI lands.
