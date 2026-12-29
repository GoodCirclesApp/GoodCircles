# Good Circles — a guide for merchants

*Written 27 December 2026 against the live app. Every screen name, field label and
figure below was checked against the running site, not written from memory.*

---

## What you are signing up to

> **Read this first: your own cost comes back to you in full, before anything is
> divided. Every percentage on this page applies only to the profit left over
> after that — never to the sale price.**

You list what you sell. Buyers get 10% off your normal price. Out of each sale, your
cost is returned to you first. Only what remains is split:

- **You keep 89% of the profit** — on top of your full cost, not instead of it
- The buyer's chosen nonprofit gets **10% of the profit**
- Good Circles keeps **1% of the profit**

### "89%" is not 89% of the sale, and the difference is in your favour

Because your cost comes back whole and only the profit is split, what you actually
receive is **always at least 89% of what the buyer paid, and more as soon as you
have any cost at all.** On an ordinary sale it lands somewhere in the nineties —
the higher your cost, the higher your share of the sale price, because your cost
comes back untouched.

The only case where it is exactly 89% is a **clearance listing**, where cost is
entered as zero because the stock is already paid for and there is no cost left to
return.

A merchant who reads "89%" as 89% of the sale price gets the wrong figure in the
wrong direction. On the example below they would expect **$80.10**. They receive
**$86.70**.

On a $100 item that costs you $60 to make or buy:

| | Amount |
|---|---|
| Buyer pays (cash price) | $90.00 |
| Your cost back | $60.00 |
| Profit on the sale | $30.00 |
| **Your 89% of the profit** | **$26.70** |
| **You receive in total** | **$86.70** |
| *— which is this share of the $90.00 the buyer paid* | *96%* |
| To the buyer's nonprofit | $3.00 |
| To Good Circles | $0.30 |

Good Circles makes thirty cents on that sale. That is not a typo.

---

## 1. Creating your account

Go to **app.goodcircles.org**. If you have never been here, choose
**New here? Create an account** at the bottom.

![The Good Circles login screen](assets/00-login.jpg)

### Pick Merchant

Four kinds of account. **Merchant** is the one for selling.

![Choosing what kind of account to create](assets/04-merchant-signup.jpg)

Then four things:

![The merchant signup fields, with Confirm Password and the 16-or-older gate](assets/04b-merchant-fields.jpg)

| Field | What to put |
|---|---|
| **Full Name** | Your own name, not the business name |
| **Email Address** | Where orders and payouts are notified |
| **Password** | **At least 10 characters** — the box tells you so |
| **Confirm Password** | The same password again |

Tick the box confirming you are **16 or older** and agree to the Terms and
Privacy Policy, then **Begin Merchant Onboarding**. That moves you into a
three-step setup.

> If you tried to sign up as a merchant before 27 December and were stopped by
> **"Passwords do not match"** with no second password box on screen — that was
> a fault at our end, not yours. It is fixed. Please try again.

---

### Step 1 of 3 — Business Identity

![Step 1 of merchant setup, with your name and email already carried across](assets/07-merchant-step1.jpg)

Your name, email and password carry across from the previous screen, so the only
new field is the business name.

| Field | What to put |
|---|---|
| **Your Name (Account Holder)** | Already filled in |
| **Legal Business Name** | As it appears on your registration — "Caldwell Family Apiary, LLC" |
| **Business Email** | Already filled in |
| **Account Password** | Already filled in |

---

### Step 2 of 3 — Compliance & Presence

![Step 2, asking for tax ID, address and what you sell](assets/08-merchant-step2-details.jpg)

| Field | What to put |
|---|---|
| **Federal Tax ID (EIN)** | See the note below if you are a sole proprietor |
| **Business Street Address** | Your real business address |
| **City** | **Important — see "Why the city matters"** |
| **State (2-letter)** | MS |
| **ZIP Code** | |
| **Business Website** | Optional |
| **Referral Code** | Optional, if a nonprofit or another merchant referred you |
| **What does your business offer?** | Physical Goods / Retail, Services, or Both |

> **If you are a sole proprietor and do not have an EIN.** The field is labelled
> "Federal Tax ID (EIN)" and shows the format `XX-XXXXXXX`, which is the EIN
> shape. If you trade as yourself and have never been issued an EIN, this is
> where your Social Security number goes. It is encrypted before it is stored, it
> never appears in any screen or export, and it is read only when a tax filing or
> a lending package genuinely needs the number. If you would rather not give an
> SSN, you can get an EIN free from the IRS in a few minutes online, and we would
> honestly suggest that.

#### Why the city matters

Mississippi charges sales tax based on where the seller is. Most of the state is
**7%**. **Jackson is 8%** and **Tupelo is 7.25%**, because those two cities add a
local rate.

If your city is missing or wrong, the tax on your sales is wrong — and an
under-collection is Good Circles' liability to the state, not yours. So the field
is required, and a sale from a merchant with no city on file is refused rather
than taxed at a guess. Put the city your business actually operates from, not the
one in the example.

#### The Merchant Services Agreement

![The Merchant Services Agreement and the KYB verification button](assets/09-merchant-step2-agreement.jpg)

A real agreement, timestamped at the moment you tick it. It covers the
consumer-directed donation model (10% of net profit per transaction, directed by
the buyer to a verified nonprofit), the platform fee (1% of net profit), and the
Commercial Co-Venture disclosure requirements. Read it rather than skimming it.

Then **Run KYB Verification**.

---

### Step 3 of 3 — Details Received

An automated screening runs against what you entered and shows you the result.
**It is a signal, not a verdict on your business**, and a person reviews anything
it flags. A low confidence score does not mean you have been rejected.

## 2. Connecting Stripe — the part we do not control

Payouts run through **Stripe**, and Stripe does its own identity check before it will
send anyone money. After signup your portal will show that setup is unfinished, with
a link into Stripe's own onboarding.

We have deliberately not screenshotted this part, because Stripe's forms ask for
details nobody should publish in a help guide. Here is what to expect instead.

**Stripe will ask you for:**

- Your legal business name and address
- What kind of business you are — sole proprietor, LLC, company or nonprofit
- Your EIN, or your SSN if you are a sole proprietor
- Your industry, chosen from their list
- A website — your own, or a social page if that is where you are
- Your name, date of birth and email, as the person responsible
- A **statement descriptor** — see the warning below
- Your bank account and routing number, for payouts
- Acceptance of Stripe's own terms

> **The statement descriptor is the one that trips people up.** It is the short
> name a buyer sees on their bank statement, and Stripe will reject it if it does
> not resemble your business name or website. "SMITH FARM" for Smith Family Farm
> is fine; something unrelated will be refused with a red error and no obvious
> fix. Keep it close to your real name and it goes through first time.

**The order it comes in.** Stripe opens by asking for your **phone number** and
texting you a six-digit code — that is their sign-in, not ours, and it happens
before any business questions. After that it asks what kind of business you are,
then works through your business details, your personal details as the responsible
person, and the bank account you want paying. It ends on a **Review and submit**
page listing everything back to you, with an **Edit** button beside each section,
so nothing is final until you press the button at the bottom.

That last button is where you accept Stripe's **Connected Account Agreement** and
their **Acquirer Disclosure**. Read them if you want to; they are Stripe's terms
with you, not ours.

**Why Good Circles cannot do this for you.** Stripe is the one sending you money,
so Stripe has to satisfy itself who you are — it is the same obligation a bank has
when you open an account. We never see what you type into Stripe's pages.

Stripe refuses to let us accept those terms for you even if we wanted to — we
tried, and it answered that a platform cannot accept the Terms of Service on
behalf of an account like yours. That is a protection for you, not an obstacle.

**You are not finished until Stripe says you are.** Starting their form creates an
account ID, and an ID alone is not the same as being able to receive money. Good
Circles checks with Stripe that you can actually be paid before letting a sale
through to you — otherwise the money would be collected and then fail to reach you.
If your portal says setup is unfinished, go back and complete it.

---

## 3. Listing something

From your portal, add a listing. The fields, with what they mean in plain terms:

| Field | What to put |
|---|---|
| **Product Name** | What you are selling |
| **Category** | The category it belongs in |
| **Is this a product or a service?** | Pick one — services get a booking calendar |
| **Sales tax** | Usually leave as it is; see below if you sell food |
| **Your normal price ($)** | Your usual price, before the buyer's 10% discount |
| **What it costs you ($)** | **Your own cost** — see below |
| **Photo** | A photograph of the item |
| **Description** | What a neighbour reads |

### About your cost

**Cost of Goods is the single most important number you enter**, because the whole
split is calculated from it. Your cost comes back to you in full; only what is left
over is divided.

Enter it honestly and accurately. Too high and your listing looks unprofitable and
the nonprofit's share shrinks. Too low and you are giving away margin that was yours.

**Who can see it:** you, and a Good Circles administrator in read-only form for
audit. No buyer sees it. No other merchant sees it. No nonprofit sees it.

### Sales tax on your products

Good Circles works out and collects the sales tax. You do not add it to your price,
and you do not remit it — it never reaches your payout.

Most goods and services are **7%**. **Food for human consumption is 5%** — produce,
eggs, honey, preserves.

There is a **Sales tax** selector on the listing form with four choices:

| Choice | When to pick it |
|---|---|
| **Work it out from the category** | The default. We read the category you chose and apply the food rate if it looks like food. Fine for most listings. |
| **Standard rate — 7%** | Anything that is not food. Also the right answer for **prepared or hot food**, which is standard-rated even though it is food. |
| **Food for human consumption — 5%** | Produce, eggs, dairy, honey, preserves, meat |
| **Not taxable** | Rare. Ask us before using it. |

If you sell food and the category you picked does not obviously say so, set it to
the food rate yourself rather than relying on us to guess. You can change it later
by editing the listing — the selector shows what it is currently rated at.

> **In Jackson, food is 6%**, not 8% — the city's extra 1% rides on top of the
> reduced food rate rather than replacing it. In Tupelo it is 5.25%. You do not have
> to calculate any of this.

---

## 4. Getting paid

**You are paid once a week, on Mondays.**

Sales are grouped by the week they happen in, Monday through Sunday. Each week is paid
at the close of the *following* week. So a sale made on a Sunday waits about 7 days,
and one made on a Monday waits about 13. Every sale in the same week is paid on the
same Monday, however many you made.

**Your first week waits one extra week.** Your first payment covers your first week of
trading and arrives once your second week has finished. From then on you are paid every
Monday, always one week behind.

**While your share is held, it is held by Good Circles, not by you.** It will not appear
in your Stripe balance and there is nothing to see there yet. It is yours — recorded
against your sale from the moment the buyer pays — but it does not move until its week
is paid.

Why it works this way: a buyer has 14 days to ask for a refund. Because there is always
about a week of your earnings still with us, a refund can come out of money we are
already holding rather than being pulled back out of your bank account. You will never
see a payment arrive and then be reversed.

**If a refund does arrive after your share has been sent** — a late return, or a
dispute — the amount is recorded and taken off your *next* payment rather than chased.
Your payment can be reduced to zero but never below it, and anything still owed carries
to the one after that. One bad return does not take your whole month.

**Once your week is paid**, the money moves to your Stripe account and Stripe pays it
out to your bank on its normal schedule, which adds a couple of days of its own.

> **Good Circles reserves the right to either reduce, or increase held times in
> accordance with state, federal, and local guidelines on an individual basis as
> needed, at our own discretion.** We will always provide notice and reasoning for
> any modification of this policy, and any questions or concerns may be addressed
> by emailing **payments@goodcircles.org**.

---

## 5. Returns

A buyer can return goods within **14 days of purchase**, and cancel a service up to
**24 hours** before it is booked. Inside 24 hours, it is your call.

The 14 days are enforced by the system, not just stated here: after that, neither
the buyer nor you can refund the sale from the app. It is counted from when the
sale settles, not from when the goods arrive, because no delivery date is
recorded. Good Circles can still refund outside the window where it has to —
a card dispute reaches your buyer's bank for up to 120 days whatever our policy
says, and we would rather settle one than lose it.

When a refund happens, your share of that sale comes back out. The buyer does not get
everything back — the nonprofit's share and the card cost stay out — but your portion
does return to Good Circles to fund the refund.

---

## 6. Who to contact

**hello@goodcircles.org** for anything about your account, a listing, or a payout.
There is no phone line.

If something looks wrong with money — a payout that did not arrive, a figure that
does not add up — say so early and include the order date. We would much rather
check a worry than discover a real problem later.
