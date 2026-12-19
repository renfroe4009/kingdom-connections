# Sponsor commissions — $2 per member per membership year

Client `2.10.3`. Migration `008_commissions` (additive, idempotent, no drops). Routes 404 until `feature.home_org` is on. Version 2.10.3 does not add a table or a column.

The $2 is a credit Kingdom Connections owes each Kingdom Partner. It is not a charge to the member or the organization. This round does not charge a card, call a payment gateway, move money, send email or SMS, or calculate the 10% sponsor share. Payout stays outside the app: export a CSV, then mark the sponsor paid. The 10% share and org grants are not built.

Apply migration `008_commissions` before starting a server that includes this code. Void, webhook, refresh, and batch-reconciliation updates write `payments.voided_at`. That column is added by 008. A commission error on a payment is swallowed. A missing `voided_at` column fails the status update itself.

## What earns $2

The first paid membership payment in a membership year opens `membership_years` and writes one `commission_entries` row: `kind = earned`, `amount_cents = 200`. The period is `YYYY-MM` in America/Chicago. Later payments in that same year, including a monthly payer’s later months, attach to the year and earn nothing. There is no proration.

A year runs from the Central date of the earning payment through the day before that date next year. Example: a payment on 2026-01-15 opens a year that ends 2027-01-14.

New versus renewal (Q2 default):

- The contact’s first paid year is `new`.
- The next year is `renewal` when it starts on or before 60 days after the previous `year_end`. Day 60 is still a renewal.
- A start more than 60 days after `year_end` is `new`. Example: year end 2026-01-14, 2026-03-15 is a renewal, 2026-03-16 is new.

A generated stored column makes `(membership_year_id, kind = earned)` unique, and the same for `clawback`. A year cannot earn twice, and cannot be clawed back twice.

Kingdom Direct earns nothing. That is a null Home Org, the partner flagged `is_default_home_org`, or an organization named Kingdom Connections or Kingdom Connection. The year still opens with `sponsor_org_id` null so the member counts in active totals. No commission entry is written.

## Exclusions

One object, `EXCLUSIONS` in `server/src/services/commissionRules.js` (Q6 default):

| Rule | Default | Effect |
| --- | --- | --- |
| `excludeZeroAmount` | on | Net cents (`amount` minus `fee_amount`) at or below 0. Event only. No year. |
| `excludeComped` | on | Tier price at or below `compedPriceCents` (0), or a tier name or slug matching complimentary. Event only. No year. |
| `excludeSelfSponsored` | on | The member’s portal user is an org admin or viewer of the sponsor, or is that partner’s primary contact or card editor. The year opens with `excluded_reason = self_sponsored`. No $2. |

Pending and failed payments do not earn. A comped or $0 payment does not open a year. Self-sponsored and Kingdom Direct years are omitted from the new and renewal commission reports (`excluded_reason IS NULL`). They still count in month-end active member totals.

## Attribution

`recordMembershipPayment(paymentId)` stamps the subscription once, when `sponsor_locked_at` is null. That stamp stays the original sponsor:

- `sponsor_org_id` — the Home Org at the first stamp, or null for Kingdom Direct
- `sponsor_locked_at` — when it was stamped
- `sponsor_source` — `home_org`, `kingdom_direct`, or `backfill`

Each membership year that opens, including a renewal, records its own sponsor on `membership_years.sponsor_org_id` and on the commission entry. That sponsor is the member’s Home Org at the earning payment. Decided by Steve, Dec 15 2026. A Home Org change leaves the year that is already open with the org that earned it. The next membership year credits the new org. The same exclusion rules apply to that new org: Kingdom Direct, the default Home Org, an organization named Kingdom Connections or Kingdom Connection, and a null Home Org earn nothing. The self-sponsored check uses the new org. Comped and net $0 payments stay event-only and do not open a year.

Decided by Steve, Dec 15 2026. Kingdom Connections staff approve Home Org changes. That is the existing staff assignment (`partners.write`) on the contact, the bulk bar, and CSV import. An org admin does not approve a member’s move. This is not an open question, and this version does not add an approval queue.

A refund clawback uses the sponsor on the earned entry for that year. A switch during the year leaves that clawback with the org that earned the year.

Backfill (dry-run unless apply is explicit) uses `home_org_history` at `received_at` for each year it opens. When no history row exists at that time, it uses the contact’s current `home_org_id`. It sets `sponsor_source` to `backfill` on a stamp that is still null, including when the sponsor is null. It does not rewrite a locked subscription, an existing membership year, a commission entry, a close, or a payment.

Signup and ACH membership call the hook after `attributeSignupIfPresent`, because that step writes Home Org after the subscription exists. The hook is not inside `chargeVaultAchAndCreateSubscription`. Pending ACH does not earn. Every captured, refunded, or voided membership path calls `commissionHooks.afterPaymentStatus`, which calls `recordMembershipPayment` or `recordRefund` inside try/catch. A ledger error is logged and does not fail the payment.

`GET /api/commissions/gaps` lists captured membership payments that have no membership event.

## Refunds

Q5 default. A full refund of the year’s earning payment (`first_payment_id`) within 30 Central calendar days of the payment writes a clawback of −200 in the refund’s Central month. If that earning was already on a paid close, the clawback sits on the next statement and reduces what is owed.

A full refund is status `refunded` or `voided` with `refund_amount` null or at least the payment amount. A void is treated as a full reversal. The window uses `refunded_at`, else `voided_at`. A void with no timestamp uses the payment’s received or created time. A `refunded` row with no `refunded_at` and no `voided_at` is outside the window, so a late webhook without a timestamp cannot look like a same-day clawback.

Partial refunds write an event with `partial_refund_no_clawback` and do not change the $2. Refunding a later payment in the year, rather than the earning payment, does not claw back.

## Monthly close

Staff open Fundraising → Commissions (`/admin/fundraising/commissions`). The sidebar item and the Fundraising tab need `commissions.manage` or `commissions.approve`. The admin role has both. Both permissions require MFA.

A draft is one row per sponsor for a Central month:

- Earned — `earned` entries in that period that are not already on a close
- Clawbacks — `clawback` entries in that period (negative)
- Earlier months, not yet closed — earlier-period entries that still have `close_id` null. Screens and CSV headers use this label. The column and the JSON field stay `prior_unclosed_cents`.
- Carried forward — the unpaid remainder of the latest prior approved or exported close only (that close’s net already includes older carry)
- Net owed — earned + clawbacks + earlier months not yet closed + carried forward, minus amounts marked paid

A sponsor with only a leftover balance is included. A negative net carries forward. It is not marked paid. Overpay is rejected. A reference that looks like a routing number, account number, ABA, IBAN, or SWIFT is rejected. Methods are check, ACH, or other. ACH here is a note on a check-register style mark-paid. It does not send an ACH file.

Approving stamps `close_id` on the included entries, snapshots the lines and the month-end active counts, and locks the close. A second user with `commissions.approve` (or the admin role) must approve when one exists. If the creator is the only such user, approval is allowed and `single_admin_warning` is stored on the close. Refreshing a draft replaces its lines. An approved close cannot be refreshed. Exporting an approved close sets status `exported` (still locked). Downloading a draft CSV does not lock it. One close per period. Creating a month that already has a draft returns that draft. Creating a month that is already approved returns 409.

Month-end active members: `membership_tier_id` set, `start_date` on or before the last Central day, `end_date` null or on or after that day, status not `canceled`. Paused memberships count. When `sponsor_locked_at` is set, the count uses the original `sponsor_org_id` (null is Kingdom Direct). Otherwise the current Home Org is used, unless that org is Kingdom Direct. Active counts are separate from the $2 year sponsor. An approved or exported close keeps the totals and counts it stored.

Approve closes in month order. Approving a later month while an earlier month is still a draft attaches that earlier month’s open entries to the later close as earlier months not yet closed (`prior_unclosed_cents`). The close table says “Credits from months not yet approved roll into this close.” A ? next to that column explains the same rule in plain words.

The optional cron is `0 6 1 * *` in America/Chicago and drafts the previous Central month. It starts only when `COMMISSIONS_CRON_ENABLED=1`, in both `server/src/index.js` and the job. Staging leaves it unset. Staff can create a draft by hand at any time.

## Payout preview

Settings key `commissions.payouts_enabled` is inserted as `false`. Staging must leave it false. Preview payout writes `commission_payout_dry_runs` with `external_call: false` and the amounts that would be paid. With the flag off, that is the whole function. With the flag on, the response is still `external_call: false` and says no payout provider is configured. There is no gateway client in the commission modules.

## Reports

Admin, same permission as the close list, `?format=csv` on each:

| Report | Path |
| --- | --- |
| New memberships by sponsor | `GET /api/commissions/reports/new` |
| Renewals by sponsor | `GET /api/commissions/reports/renewals` |
| Member rows for that month | `GET /api/commissions/reports/members?kind=new\|renewal&period=YYYY-MM` |
| Active members at month end | `GET /api/commissions/reports/active?period=YYYY-MM` |
| Total active, including Kingdom Direct | `GET /api/commissions/reports/totals?period=YYYY-MM` |
| Commission statement | `GET /api/commissions/reports/statement?period=YYYY-MM` |

Saved counts are used once a close for that month is approved. Otherwise the active report is live. Lists are paged (`page`, `pageSize`, default 25, max 100).

The three older sponsor reports on Fundraising → Sponsors are unchanged. They are still gross, refunds, and net. They do not compute the $2.

Org portal, Organization → Reporting → Commissions: `GET /api/portal/org/commissions`. The organization id is the signed-in portal user’s org. Amounts and paid status only (`paid_on` included). No reference and no bank fields. The 10% line on that card stays “outside this app.”

## Staff endpoints

All under `/api/commissions`. 404 when Home Org is off.

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/closes` | manage or approve |
| POST | `/closes` `{ period }` | manage. 201. Returns the existing draft if one is open |
| GET | `/closes/:id` and `?format=csv` | manage or approve. CSV does not mark exported |
| GET | `/closes/:id/export.csv` | manage. Approved closes become exported |
| POST | `/closes/:id/refresh` | manage |
| POST | `/closes/:id/approve` | approve |
| POST | `/closes/:id/payments` | manage. `sponsor_org_id`, optional `amount_cents`, `paid_on`, `method`, `reference` |
| POST | `/closes/:id/preview-payout` | manage |
| POST | `/backfill` | manage. Dry-run unless `dry_run` or `dryRun` is explicitly false |
| GET | `/gaps` | manage |

CLI backfill, dry-run unless `--apply`. It uses the process environment for the database and does not load dotenv:

```bash
cd server
node scripts/backfill-commissions.js
node scripts/backfill-commissions.js --apply
```

## Staging test data

`tools/commission-sim.js` inserts manual payments labeled `COMMISSION TEST` (`external_txn_id` prefix `COMMISSION-TEST-`, gateway `manual`) and then calls the same ledger functions. It does not call a gateway and it does not delete rows. It runs only when both guards are set. The reviewer runs it against staging. It was not run in this change.

```bash
STAGING_SIM=1 node tools/commission-sim.js --staging
```

`DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, and `DB_PORT` must already be in the environment.

Scenarios: new yearly, three monthly payments in one year, renewal inside 60 days, a gap past 60 days, a full refund inside 30 days, a full refund outside the window, Kingdom Direct, self-sponsored staff, a complimentary tier, and a $0 payment.

## Tables

`subscriptions.sponsor_org_id`, `sponsor_locked_at`, `sponsor_source`. `payments.voided_at`.

`membership_years`, `membership_events`, `commission_closes`, `commission_entries`, `commission_close_lines`, `commission_payments`, `commission_active_counts`, `commission_payout_dry_runs`.

Indexes used by the close and the reports include `idx_commission_entries_period_sponsor`, `idx_commission_entries_sponsor_period`, `idx_membership_years_sponsor_start`, and `idx_membership_years_kind_start`.

Triggers, when the database user can create them, block UPDATE and DELETE on `membership_events`, block DELETE on `commission_entries`, and allow UPDATE of an entry only to set `close_id` from NULL. If `TRIGGER` privilege is missing, migration 008 logs a warning and continues. The service never updates or deletes events, and it sets `close_id` only where it is still null. Draft lines and active counts are not trigger-locked, so a draft can be refreshed. Activity rows use `entity_type = organization`. The activities enum was not widened.

## Open questions for Steve

1. Q2 gap. Default is more than 60 days after `year_end` counts as a new membership. Day 60 is still a renewal.
2. Q5 window. Default is a full refund within 30 Central calendar days of the earning payment. A void is treated as a full reversal.
3. Q6 exclusions. Default excludes comped, net $0, and self-sponsored staff, including an org viewer and the primary contact or card editor. Comped and $0 do not open a year. Self-sponsored opens a year with no $2.
4. Partial refunds do not claw back the $2.
5. Single-admin approval. If no other user has `commissions.approve` or the admin role, the creator may approve, and the close stores a warning.
6. Backfill of historical payments uses Home Org history at payment time for each year, otherwise the current Home Org. It does not rewrite a locked stamp or an existing year. It is dry-run until someone passes `--apply` or `dry_run: false`.
7. Close timing. Staff can draft any month by hand. The cron (1st of the month, 6:00 AM Central, previous month) stays off unless `COMMISSIONS_CRON_ENABLED=1`.
8. Approving out of month order can attach earlier open entries to a later close as earlier months not yet closed (`prior_unclosed_cents`). Refresh drafts and approve in order.
9. No proration. The design is $2 once per membership year.
10. Kingdom Direct, the default Home Org, and an organization named Kingdom Connections earn nothing.
11. Triggers may be skipped when the database user lacks `TRIGGER` privilege. The service still treats the ledger as append-only.
