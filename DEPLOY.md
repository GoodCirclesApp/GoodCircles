# Good Circles — Deployment Guide (Beta)

## Quick Start (Local Development)

```bash
# 1. Install dependencies
npm install

# 2. Generate Prisma client
npm run prisma:generate

# 3. Run database migrations
npm run prisma:migrate

# 4. Seed beta test data (optional — creates test users)
npm run seed:beta

# 5. Start development server
npm run dev
```

Visit http://localhost:3000

---

## Deploy for Beta Testing

### Option A: Railway (Recommended — Free Tier Available)

1. Push code to GitHub
2. Connect Railway to your repo at https://railway.app
3. Railway auto-detects Node.js
4. Set environment variables in Railway dashboard:
   ```
   NODE_ENV=production
   PORT=3000

   # Postgres. NOT SQLite — the Prisma schema targets Postgres and the app
   # will not run against a file: URL. On Railway, add a Postgres plugin and
   # reference its connection string.
   DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/DATABASE

   # Signing secrets. requireSecret() refuses to boot in production if either
   # is missing or shorter than 16 characters, so generate real ones.
   JWT_SECRET=<generate with: openssl rand -hex 32>
   JWT_REFRESH_SECRET=<generate with: openssl rand -hex 32>
   JWT_EXPIRES_IN=1h

   # Comma-separated. CORS blocks the browser from reaching the API without
   # this, and the failure looks like the app being down rather than
   # misconfigured. Update it BEFORE any domain cutover.
   ALLOWED_ORIGINS=https://app.goodcircles.org

   # Absolute base URL used in outbound email links.
   APP_URL=https://app.goodcircles.org

   # Transactional email (Resend). Without it, email silently does nothing.
   RESEND_API_KEY=re_...
   RESEND_WEBHOOK_SECRET=...

   # AES-256-GCM key for encrypted fields, 32 bytes as hex or base64.
   # Generate with: openssl rand -hex 32
   FIELD_ENCRYPTION_KEY=...

   # Payments. Required once Stripe goes live; omit until then.
   # STRIPE_SECRET_KEY=sk_live_...
   # STRIPE_WEBHOOK_SECRET=whsec_...

   # Sales tax provider. Defaults to a no-op that computes ZERO tax, which is
   # not a valid production posture for a retailer of record — set a real
   # provider before taking live orders.
   # TAX_PROVIDER=none
   ```

   `validateConfig()` logs warnings for anything missing at boot, but does not
   halt. Read the deploy log after the first boot and confirm it is clean.
5. Set build command: `npm run build:deploy`
6. Set start command: `npm start`

### Option B: Render (Free Tier Available)

1. Push code to GitHub
2. Create a new Web Service at https://render.com
3. Set:
   - Build command: `npm install && npm run build:deploy`
   - Start command: `npm start`
4. Add the same env vars as above (Postgres connection string, not SQLite)

### Option C: Any VPS (DigitalOcean, etc.)

```bash
# On your server:
git clone <your-repo> && cd good-circles
npm install
cp .env.example .env
# Edit .env with your real values
npm run build:deploy
npm run prisma:deploy    # Apply migrations without interactive prompt
npm run seed:beta        # Optional: seed test data
npm start
```

---

## Environment Variables Reference

| Variable | Required | Description |
|---|---|---|
| `PORT` | No | Server port (default: 3000) |
| `NODE_ENV` | Yes | `development` or `production` |
| `DATABASE_URL` | Yes | **Postgres** connection string. The schema targets Postgres; a `file:` SQLite URL will not run |
| `JWT_SECRET` | Yes | 64-char hex. Boot fails in production if missing or under 16 chars |
| `JWT_REFRESH_SECRET` | Yes | 64-char hex. Same fail-fast rule |
| `JWT_EXPIRES_IN` | No | Token expiry (default: 1h) |
| `ALLOWED_ORIGINS` | Prod | Comma-separated CORS origins. Missing it looks like an outage, not a misconfiguration |
| `APP_URL` | Prod | Absolute base URL used in outbound email links |
| `RESEND_API_KEY` | Prod | Transactional email. Without it, email silently does nothing |
| `RESEND_WEBHOOK_SECRET` | Prod | Verifies inbound Resend webhooks |
| `FIELD_ENCRYPTION_KEY` | Prod | 32 bytes, hex or base64, for AES-256-GCM encrypted fields |
| `QR_HMAC_SECRET` | No | Signs QR checkout tokens. Falls back to `JWT_SECRET` when unset |
| `TAX_PROVIDER` | **Yes, at launch** | Defaults to a no-op that computes **zero** tax — not a valid posture for a retailer of record |
| `STRIPE_SECRET_KEY` | No* | Stripe secret key (for payments) |
| `STRIPE_WEBHOOK_SECRET` | No* | Stripe webhook signing secret |
| `SENTRY_DSN` | No | Read into config; no SDK is installed yet |
| `GEMINI_API_KEY` | No | Google Gemini API key (for AI features) |

*Stripe keys are required for real payment processing. Beta works without them.

`validateConfig()` runs at boot and logs warnings for anything missing, but
deliberately does not halt — hard fail-fast is reserved for the signing secrets
in `requireSecret()`. Read the deploy log after the first boot and confirm it is
clean rather than assuming a healthy process means a healthy configuration.

---

## Beta Test Accounts

After running `npm run seed:beta`, these accounts are available:

| Role | Email | Password |
|---|---|---|
| Admin | admin@goodcircles.com | BetaTest2026! |
| Merchant | merchant1@goodcircles.com | BetaTest2026! |
| Merchant | merchant2@goodcircles.com | BetaTest2026! |
| Merchant | merchant3@goodcircles.com | BetaTest2026! |
| Nonprofit | nonprofit1@goodcircles.com | BetaTest2026! |
| Nonprofit | nonprofit2@goodcircles.com | BetaTest2026! |
| Nonprofit | nonprofit3@goodcircles.com | BetaTest2026! |
| Consumer | consumer1@goodcircles.com | BetaTest2026! |

Note: the demo/beta seed was removed in December 2026, so no pre-funded accounts exist. Balances start at zero.

---

## Production Readiness Checklist

Before going live (post-beta), you'll need:

- [x] PostgreSQL (done — the schema targets Postgres and migrations deploy on boot)
- [x] Email delivery (done — Resend, including a verified inbound webhook)
- [ ] **Sales tax.** `TAX_PROVIDER` defaults to a no-op that computes zero tax.
      Good Circles is retailer of record on every sale, so this must be a real
      provider, and the held migration in `docs/HELD-MIGRATION-tax-scaffolding.md`
      must be approved and applied, before taking live orders.
- [ ] **Stripe Connect** with real API keys — separate charges and transfers,
      dual pricing, ACH, transfer orchestration
- [ ] **QR / cash settlement** — currently routes through internal custodial
      wallets, which `enable_internal_banking` disables at launch
- [ ] Database backups: confirm what the host provides, write it down here, and
      rehearse one restore before launch
- [ ] Error monitoring: `SENTRY_DSN` is read into config but no SDK is installed.
      Either wire it up or rely on the `ErrorLog` table and delete the setting
- [ ] Adopt `utils/logger` on the money paths (4 of 150 server files use it today)
- [ ] Custom domain with SSL (app.goodcircles.org) — update `ALLOWED_ORIGINS`
      and `APP_URL` before cutover, and re-point Stripe webhooks after
- [ ] Security audit
- [ ] Load testing
