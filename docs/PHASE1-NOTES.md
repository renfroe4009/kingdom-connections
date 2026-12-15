# Phase 1 — Home Org and Kingdom Partners

Phase 1 adds a Home Org on each contact, a Kingdom Partner profile on an organization, an append-only history of Home Org changes, signup links, admin assignment (contact, bulk, CSV), automatic `Partner: <name>` tags, a Members Sponsor column, and a feature flag. Phase 1 itself does not add commissions, membership-year crediting, sponsor stamping on subscriptions, grants, or channels. Round 10 (client `2.10.2`) adds the $2 sponsor commission, membership years, and the sponsor stamp on subscriptions. See `docs/COMMISSIONS.md`. Grants, channels, and the 10% sponsor share are still not built. There is no separate partner login. Kingdom Partner tools are a section of the existing customer portal when the portal user’s contact is linked to that organization.

`contacts.organization_id` is unchanged. It is still the billing / portal / mobile organization. Home Org is `contacts.home_org_id`. Null means Kingdom Direct.

## Feature flag

- Settings key: `feature.home_org`
- Stored in `settings.value_json` as `{"enabled": true}` or `{"enabled": false}`
- The migration does **not** insert this row. A missing row stays off, except on staging (below).
- `HOME_ORG_ENABLED` overrides everything: `1` / `true` / `on` / `yes` forces on; `0` / `false` / `off` / `no` forces off.
- If the env var is unset and the settings row is missing, the flag is on only when `APP_ENV`, `RAILWAY_ENVIRONMENT_NAME`, or `VERCEL_ENV` contains `staging` (case-insensitive). `RAILWAY_ENVIRONMENT` is not used.
- `homeOrgReady()` requires `contacts.home_org_id` and `partner_profiles.is_public`. If the flag is on before both migrations have run, the feature stays off. The check is cached for about 15 seconds.
- There is no settings-screen toggle.

Turn the row on or off without editing SQL by hand:

```bash
cd server
node scripts/migrate.js --enable-home-org
node scripts/migrate.js --disable-home-org
```

Those flags upsert `feature.home_org` after applying pending migrations. They read `server/.env` the same way the other `scripts/ensure-*.js` scripts do (`DB_HOST`, `DB_USER`, `DB_NAME`, and optional `--host --port --user --password --database`).

With the flag off, new write endpoints return `404 { "error": "Not found" }`. Contact, member, import, portal, and membership SQL and screens stay as they were. `GET /api/partners/feature` still returns `{ "enabled": false, "key": "feature.home_org" }` for any logged-in user. `GET /api/partners/public/resolve` returns `{ "enabled": false, "found": false }` instead of 404.

## Migrations

```bash
cd server
npm run db:migrate
# same thing:
node scripts/migrate.js
```

Safe to run on every deploy. It creates `schema_migrations` if needed, skips names already recorded, then runs `up()`. MySQL commits DDL on its own, so a partial failure is finished by running the script again. `up()` is idempotent (`CREATE TABLE IF NOT EXISTS`, information_schema-guarded `ADD COLUMN`). No drops, no destructive alters.

Do not boot the server to migrate. `src/index.js` does not run migrations.

| Name | What it adds |
| --- | --- |
| `001_home_org_foundation` | Contact columns, partner tables, history, signup links, `partners.read` / `partners.write` |
| `002_sponsor_directory` | Directory fields, default Home Org flag, `default_org` source. Does not create an organization or turn the flag on |
| `003_org_portal_sponsors` | `card_editor_contact_id`, `org_portal_roles`, report indexes, `portal.impersonate` for admin only |
| `004_org_feed_follows` | `org_follows`, `org_posts`, feed indexes, `activities.entity_type` value `org_post` |
| `005_org_feed_interactions` | Amens, comments, prayer requests, per-org moderation, KC comment mode, nullable post moderation columns, `activities.entity_type` values `org_comment` and `prayer_request` |

Fresh installs: `db/schema.sql` already contains the final tables and records `001_home_org_foundation`, `002_sponsor_directory`, `003_org_portal_sponsors`, `004_org_feed_follows`, and `005_org_feed_interactions` in `schema_migrations`. `db/seed.sql` grants the new permissions (ids 31, 32, and 33). The seed does not turn the flag on.

### Tables and columns

`contacts` (nullable additions):

- `home_org_id` int unsigned NULL, FK `organizations.id` ON DELETE SET NULL, index `idx_contacts_home_org`
- `home_org_set_at` datetime NULL
- `home_org_source` enum `signup_link`, `code`, `admin`, `import`, `migration`, `self_select`, `default_org`

`partner_profiles` (PK `organization_id`, FK CASCADE):

- `status` enum `invited`, `active`, `paused`, `ended` (default `invited`)
- `slug` varchar(80) unique, `signup_code` varchar(32) unique
- `program_start_date` date, `requires_review` tinyint default 1
- `primary_contact_id` (FK contacts SET NULL), `primary_contact_name`, `primary_contact_title`
- `agreement_signed_at` date, `w9_received_at` date
- `payment_method_note` varchar(255) — a note such as "Check". Bank routing and account numbers are rejected.
- `is_public` tinyint default 0 — include this partner on the public Sponsors directory
- `public_description` varchar(500) — short directory text
- `logo_url` varchar(500) — https URL or a site path such as `/uploads/...`
- `is_default_home_org` tinyint default 0 — the Home Org used when a member joins and does not choose a sponsor. Only one row should be 1. Public signup uses it only when that partner is `active`
- `card_editor_contact_id` int unsigned NULL, FK contacts SET NULL. Who may edit the public card from the portal. Null means the primary contact

`org_portal_roles` (one row per portal user per organization):

- `organization_id` FK CASCADE, `user_id` FK CASCADE, unique together
- `role` enum `admin` or `viewer` (default `viewer`)
- `updated_by` FK users SET NULL

Indexes added for these lists: `idx_home_org_history_org_changed (to_org_id, changed_at)`, `idx_contacts_home_org_name (home_org_id, last_name, first_name)`, `idx_pay_received (received_at)`, `idx_sub_membership_contact (membership_tier_id, contact_id)`.

`partner_signup_links`:

- `organization_id` FK CASCADE, `code` unique, `label`, `is_active`, `expires_at`
- `default_tier_id` FK `membership_tiers` SET NULL, `use_count`
- Links are disabled, not deleted, so `use_count` stays.

`home_org_history` (append-only; no update or delete endpoint):

- `contact_id` FK CASCADE, `from_org_id`, `to_org_id`, `changed_by` (users SET NULL)
- `source` (same enum as `contacts.home_org_source`, including `default_org`), `reason` varchar(500), `changed_at`

`schema_migrations`: `id`, `name` varchar(190) unique, `applied_at`.

### Permissions

| Key | Roles |
| --- | --- |
| `partners.read` | admin, manager, readonly |
| `partners.write` | admin |
| `portal.impersonate` | admin only |

Not granted to sales or portal. Not added to the MFA-mandatory list. Admin still bypasses `requirePermission` on the server and `can()` in the client; the rows are inserted anyway. View-as also requires the admin role in code, so granting `portal.impersonate` to another role does not open it. The migration inserts by key. The seed uses ids 31, 32, and 33.

## Endpoints

| Method | Path | Permission | Flag off |
| --- | --- | --- | --- |
| GET | `/api/partners/feature` | any logged-in user | `{ enabled: false }` |
| GET | `/api/partners/public/resolve?partner=&code=` | public, 60/15 min per IP | `{ enabled: false, found: false }` |
| GET | `/api/partners/public/options?q=` | public, same limiter | `{ enabled: false, default_name: null, rows: [] }` |
| GET | `/api/partners/public/directory?q=` | public, same limiter | `{ enabled: false, rows: [] }` |
| GET | `/api/partners` | `partners.read` | 404 |
| GET | `/api/partners/options` | any of `partners.read`, `contacts.read`, `membership.read` | 404 |
| GET | `/api/partners/:organizationId` | `partners.read` | 404 |
| PUT | `/api/partners/:organizationId` | `partners.write` | 404 |
| POST | `/api/partners/:organizationId/links` | `partners.write` | 404 |
| PATCH | `/api/partners/:organizationId/links/:linkId` | `partners.write` | 404 |
| GET | `/api/partners/sponsors` | `partners.read` | 404 |
| GET | `/api/partners/reports/members` | `partners.read` | 404 |
| GET | `/api/partners/reports/signups?from=&to=` | `partners.read` | 404 |
| GET | `/api/partners/reports/revenue?from=&to=` | `partners.read` | 404 |
| GET | `/api/partners/:organizationId/portal-users` | `partners.read` | 404 |
| PUT | `/api/partners/:organizationId/portal-users/:userId` | `partners.write` | 404 |
| GET | `/api/portal/admin/users` | `portal.manage` | still lists users; adds `organization_id` and paging |
| PATCH | `/api/portal/admin/users/:id/organization` | `portal.manage` | 404 |
| GET | `/api/portal/org` | linked portal user | 404 |
| GET | `/api/portal/org/members` | linked portal user | 404 |
| GET | `/api/portal/org/reports` | linked portal user | 404 |
| GET | `/api/portal/org/activity` | linked portal user | 404 |
| PATCH | `/api/portal/org/card` | org admin or designated editor | 404 |
| POST | `/api/portal/org/card/logo` | org admin or designated editor | 404 |
| GET | `/api/portal/org/users` | linked portal user | 404 |
| PUT | `/api/portal/org/users/:userId` | org admin | 404 |
| POST | `/api/portal/admin/view-as/:userId` | `portal.impersonate` and the admin role | 404 |
| POST | `/api/portal/view-as/stop` | the view-as session | 400 when it is not a view-as session |
| GET | `/api/contacts/:id/home-org` | `contacts.read` | 404 |
| PATCH | `/api/contacts/:id/home-org` | `partners.write` | 404 |
| POST | `/api/contacts/home-org/bulk` | `partners.write` | 404 |
| POST | `/api/import/csv` | `import.csv`; `partners.write` when a `home_org` column is mapped and the flag is on | `home_org` mapping ignored |
| GET | `/api/contacts`, `/api/contacts/:id` | `contacts.read` | same SQL as before |
| GET | `/api/membership/admin` | `membership.read` | same SQL as before |
| GET | `/api/membership/admin/summary` | `membership.read` | no `by_sponsor` field |
| POST | `/api/portal/register` | public | `partner` / `code` / `sponsor` ignored |
| POST | `/api/membership/public/signup` | public | ignored |
| POST | `/api/membership/public/signup-saved` | portal user | ignored |
| POST | `/api/membership/public/signup-intent` | public | payload unchanged when `partner`, `code`, and `sponsor` are absent |
| POST | `/api/payments/public/vault-ach/:intentId` | existing ACH completion | reads `partner` / `code` from the intent only after a captured charge |

Public resolve returns `{ enabled, found, name, slug, default_tier_slug }` (and `reason` when the flag is on but the partner is missing, inactive, or expired). `slug` is there so the Give widget can pre-select that partner. It does not return codes, notes, or dates.

`GET /api/partners/public/options` returns `{ enabled, default_name, rows: [{ name, slug, city }] }` for active partners only. `default_name` is the active default Home Org’s name, or null. `GET /api/partners/public/directory` returns `{ enabled, rows: [{ name, city, description, logo_url, signup_path }] }` for active partners with `is_public = 1`. `signup_path` is `/join?partner=<slug>`. Neither list returns signup codes, notes, dates, W-9, contacts, or internal ids. Search `q` matches name, city, and (directory only) the short description. Each list is capped at 500.

Scoped staff (manager) must own both the contact and the target organization. Admin and readonly are unrestricted. Import does not add a new scope beyond the existing import permission, plus `partners.write` for a Home Org column.

## Behavior defaults

- No Home Org is allowed. The label is Kingdom Direct.
- Decided by Steve, Dec 15 2026. Kingdom Connections staff approve Home Org changes. Only a Kingdom Connections admin (`partners.write`) sets or clears Home Org. An org admin does not. The next membership year credits the new org. See `docs/COMMISSIONS.md`.
- Admin assignment allows `active` or `paused` partners. `invited` and `ended` cannot be newly assigned. Null clears to Kingdom Direct and removes `Partner: ` tags.
- Public signup (`/join?partner=slug` or a code) uses mode `if_empty`. A null Home Org is set. The same org increments that link's `use_count` and does not write another history row. A different existing Home Org is left alone and does not increment `use_count`.
- Only an `active` partner with an active, unexpired link attributes a signup. Slug resolves as source `signup_link`. A code resolves as source `code`.
- Creating a profile generates a slug from the organization name, an 8-character code from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, and a default link (that code, label "Default", active).
- CSV `home_org` is a virtual column (link code, then profile code, then slug, then exact partner name). It never writes `organization_id`. `organization_match_field` still sets the billing org. An empty cell or "Kingdom Direct" leaves Home Org null and writes no history. Unknown or ambiguous values fail that row. `dry_run=1` writes no contacts and no `csv_import_jobs`.
- Dry-run response: `{ dry_run, total, would_succeed, would_fail, errors, rows }`. Commit response stays `{ ok, job_id, total, success, failed, errors }` plus `home_org_assigned`.
- Tag name is `Partner: <org name>`, color `#2E6B4F`, truncated to 64 characters. Other `Partner: ` tags on that contact are removed. Unrelated tags stay.
- Naming: "Kingdom Partner" for the organization, "Partner tier" for giving levels. Calendar year and Central time are the naming default only; this phase has no money period.
- Agreement and W-9 are dates (`YYYY-MM-DD`) only. `payment_method_note` and any bank-like field name are rejected when they contain routing/account wording or 8 or more digits.

## Activity log

Written with the existing `logActivity` after the database change (best-effort):

- contact `home_org_changed`
- organization `home_org_member_assigned` and `home_org_member_removed`
- organization `partner_profile_created`, `partner_profile_updated`
- organization `partner_signup_link_created`, `partner_signup_link_updated`
- organization `partner_card_updated`, `org_portal_role_updated`, `portal_user_org_linked`, `portal_user_org_unlinked` (these four are required writes; a logging failure fails the request)
- user `portal_view_as_start`, `portal_view_as_stop` (actor, portal user, and time in the meta)

Phase 1 and the org portal write `contact`, `organization`, or `user`. Phase A adds `org_post` for hide and unhide. Phase B adds `org_comment` and `prayer_request`. See the Phase A and Phase B sections.

## Where to click

Flag off: these controls are not rendered.

- Organization page: **Kingdom Partner** card under the title. Create or edit the profile, copy `/join?partner=<slug>`, add or disable signup links, see use counts. **Show on the public Sponsors page**, **Short description**, **Logo** (Choose from Library or paste a URL), and **Default Home Org** are on that same card. City on the directory is the organization’s **City** (Edit → City → Save), not a partner field.
- Contact page: **Home Org** card under Details. Set Kingdom Direct or a partner, optional reason, history list. It is not in the Edit contact modal.
- Contacts list: **Home Org** column and filter, and **Set Home Org** on the bulk bar (needs `partners.write`).
- Members (`/admin/membership`): **Sponsor** column, sponsor filter, **Export** of the loaded rows, **By Sponsor** on the summary, and **Set Home Org** for selected members who have a contact. Rows with no contact are skipped.
- CSV Import: map a column to `home_org` when the flag is on. **Preview** is a dry run. **Run Import** commits. The result line uses `success` / `failed` (and `would_succeed` / `would_fail` for a preview).
- Public `/join?partner=<slug>` or `?code=<code>` on the give widget preselects that partner in **Sponsor organization (optional)** and preselects `default_tier_slug` when resolve finds an active partner. The member can change or clear the sponsor. Membership signup sends `sponsor` (the slug, or `""` when cleared) along with `partner` / `code`. A different slug wins (`self_select`, and the original link’s `use_count` does not increase). The same slug keeps the link or code source and counts the use. An empty sponsor assigns the active default Home Org (`default_org`) and does not count the link. If no active default is set, Home Org stays null (Kingdom Direct). Nothing creates that default organization. Donations in the give widget are unchanged and do not send `sponsor`. Portal register (`/portal/register`) uses the same picker when the flag is on, including a `?partner=` or `?code=` pre-fill. A blank sponsor is sent as `""` and uses the default Home Org. Flag off: the picker is hidden and `sponsor` is not sent.
- Fundraising top nav and the left sidebar under Fundraising: **Sponsors** and **Posts**. Both need `partners.read` and the flag. The sidebar item is active on that exact route. Sponsors lists and the three read-only reports hide ended partners until the status filter is Ended. The same status is sent with the on-screen report and the CSV. Each sponsor row links to the organization page. Posts publishes Kingdom Connections items and hides any post. Portal Users stays in the user menu. View-as stays a button on Portal Users, a contact, and an organization.
- Organization page, Kingdom Partner card: **Primary contact record**, **Who may edit the sponsor card** (blank = primary contact), and **Organization portal users** (org admin or viewer). The person needs a portal login whose contact is linked to this organization (Settings → Portal Users).
- Settings → Portal Users: Organization column, **Link org** / **Unlink** (writes `contacts.organization_id`, not Home Org), and **View as user**. The same **View as user** button is on a contact page when that contact has a portal login, and on an organization page when a linked portal user exists.
- Customer portal, **Organization**: members, posts, queue (org admins), reporting, and settings (card, moderation, copy-only sign-up links, org roles). It appears only for a portal user linked to a Kingdom Partner. A viewer can look and can submit a post. An org admin can edit the logo and description, change roles, set moderation, and approve the queue. The public directory updates as soon as they save. A missing logo shows `/assets/sponsors/placeholder.svg`.
- View-as banner on the portal: **Viewing as &lt;name&gt; - Exit**. The session lasts 15 minutes, cannot save or pay, and payment responses are masked to the last 4. Start and stop are activity rows `portal_view_as_start` and `portal_view_as_stop`.

Client version is `2.9.6`.

## Tests

```bash
cd server
node tests/home-org.test.js          # always, no database
node tests/org-feed.test.js          # follow, feed, hide, flag off, ended sponsors
node tests/org-feed-phase-b.test.js  # amens, comments, prayers, moderation
node tests/org-feed-phase-c.test.js  # progress, badges, RSVPs, org isolation
node tests/org-feed-phase-d.test.js  # reports, notifications, library, LMS check, view-as
node tests/commissions.test.js       # $2 year, clawback, close, org isolation, payout flag off
node tests/org-portal.test.js        # portal picker builder, reports, card edit, view-as
node tests/invoices.test.js          # existing invoice tests
node scripts/check-sql-safety.js
node --check src/index.js
# optional, only when you point it at a database yourself.
# This file does not load dotenv:
# RUN_DB_TESTS=1 DB_HOST=127.0.0.1 DB_USER=root DB_NAME=localcrm node tests/home-org.db.test.js

cd client
npm run build
```

`home-org.test.js` covers assignment and history, `organization_id` left unchanged, tag sync, signup slug vs code, flag off, no overwrite of a different Home Org, same-org use count without a new history row, import dry run vs commit, bank-note rejection, a repeatable migration with no `DROP` / `DELETE FROM` (including `003_org_portal_sponsors`), default-org fallback (including a paused default, which is not used), a picker choice overriding the link, the portal registration body (blank sponsor kept, omitted sponsor left off), keeping the pre-selected sponsor on the link, and the public directory returning only active public partners with safe fields.

`org-portal.test.js` covers report math, report permission and flag off, designated card edit versus a non-designated viewer, rejected extra fields and logo URL, upload type and size limits, org member isolation, org admin versus viewer, portal user link and unlink, view-as permission, the read-only session, start and stop activity, and masked card and bank fields.

## Sponsor picker and Sponsors directory

Migration: `002_sponsor_directory`.

New public endpoints (same 60/15 min IP limiter as resolve):

- `GET /api/partners/public/options?q=` — active partners for the Give widget dropdown. Fields: `name`, `slug`, `city`, plus `default_name`.
- `GET /api/partners/public/directory?q=` — active and public partners. Fields: `name`, `city`, `description`, `logo_url`, `signup_path`.

Membership signup (`POST /api/membership/public/signup`, `signup-saved`, and `signup-intent`, including the ACH completion that reads the intent) accepts `sponsor`. Absent `sponsor` keeps the Phase 1 link/code behavior. `sponsor: ""` uses the default Home Org. A slug assigns that active partner. General donations do not send it. Portal register sends `sponsor` the same way when the flag is on.

Sources: `self_select` when the member picks a different org than the link. `default_org` when they leave the picker empty and an active default exists. History is the same append-only `home_org_history` row as other Phase 1 writes, mode `if_empty` (an existing different Home Org is left alone).

### Mark the default Home Org (Kingdom Connections)

Do this only after that organization exists and is a Kingdom Partner. Neither the migration nor the app creates it.

On the organization page (flag on):

1. Open **Organizations** and the Kingdom Connections organization.
2. On the **Kingdom Partner** card, set **Status** to `active` (signup ignores a default that is not active).
3. Check **Default Home Org**.
4. Click **Save partner profile**. Checking it clears the flag on every other partner.

Or, after migrations, with the partner slug you already created:

```bash
cd server
node scripts/migrate.js --set-default-home-org kingdom-connections
```

That looks up the slug. If there is no partner with that slug, it stops and creates nothing.

### Add the Sponsors page and menu link

The directory is the builder block **Sponsors** (`SponsorsDirectoryBlock`). Flag off: the live page renders nothing; the editor shows “Sponsors directory is hidden on the live page until Home Org is turned on.”

1. Admin sidebar → **Website** → **Pages**.
2. Click **+ New Page**.
3. Click the **Blank** template.
4. Set **Page Title** to `Sponsors` (slug becomes `sponsors`; change the slug if you want a different URL).
5. Click **Create from Template →**. The builder opens.
6. In the left toolbox, under **Features**, click **Sponsors** (or search `Sponsors`). It lands in the selected section.
7. Optional: select the block and edit **Heading**, **Intro**, **Button label**, and **Columns** in the right settings.
8. In the top bar, set the status dropdown to **Published**.
9. Click **Save**.
10. The page is `/{slug}` (for the steps above, `/sponsors`).

Menu link:

1. Admin sidebar → **Website** → **Header & Footer**.
2. Open the **Navigation** tab.
3. Click **+ Add Link**.
4. Set the new row’s label to `Sponsors` and its URL to `/sponsors`.
5. Click **Save Changes** at the bottom of the page.
6. Refresh the public site.

Each card’s **Join with this sponsor** button goes to `/join?partner=<slug>`, which opens the Give widget with that sponsor pre-selected when the partner is active and its signup link is still open.

Before a partner appears: on their organization, Kingdom Partner card, check **Show on the public Sponsors page**, fill **Short description** and **Logo**, save, and set **City** with **Edit** → **City** → **Save**. Status must be `active`. Partners stay hidden until **Show on the public Sponsors page** is checked.

## Organization portal (round 3)

There is no second login. A Kingdom Partner uses the same `/portal` account. The server decides the organization from `users.contact_id` → `contacts.organization_id`. A request cannot name a different org. That organization must have a `partner_profiles` row. `contacts.home_org_id` is the member’s sponsor and does not grant this access.

Who may edit the public card: `partner_profiles.card_editor_contact_id`, or `primary_contact_id` when that is null. With no `org_portal_roles` row, that person is an org admin and every other linked portal user is a viewer. An explicit `admin` or `viewer` row wins for role management. The designated editor can still edit the logo and description if a viewer row is stored for them. Only an org admin changes roles. Staff set the same role from the Kingdom Partner card (`partners.write`).

Portal card saves accept only `public_description` and `logo_url`. Any other field is a 400. The logo upload allows JPEG, PNG, WEBP, and GIF up to 2 MB, checks the file bytes, and stores the file the same way as other media (`media_files` plus the storage driver). Description is plain text, tags stripped, 500 characters. Each save writes `partner_card_updated`.

Member lists are contacts whose Home Org is this org. They show name, email, phone, tier, status, join date, and renewal date. They do not include card or bank numbers. Adding a member is copying the partner sign-up link. The older reports still attribute membership money by the member’s current Home Org and do not calculate a share. Organization → Reporting → Commissions shows this org’s monthly $2 statements (amounts and paid status only). See `docs/COMMISSIONS.md`. The 10% share stays manual.

Staff reports live on Fundraising → Sponsors. `?format=csv` on each report. Revenue is gross (captured and refunded membership payments), refunds (`refund_amount`, or the full amount when a refunded row has none), and net. Failed, voided, and pending payments are excluded. New sign-ups are `home_org_history` rows that set a sponsor in the date range.

View-as is separate from staff **Impersonate** (`users.impersonate`), which can still change records. View-as is a 15-minute token with `portal_view_as: true`. Writes other than `POST /api/portal/view-as/stop` return 403. JSON responses mask card and account numbers to `••••` plus the last 4, keep expiry as month/year, and omit routing numbers, CVV, and payment or vault tokens. The response never includes a password.

## Deferred

Not built, and no tables were added for them:

- The 10% sponsor share and org grants. Staff still work the 10% share out by hand. The $2 commission is built in Round 10 (`docs/COMMISSIONS.md`). Paying that $2 is a CSV plus “marked paid,” not a gateway transfer.
- Grants, channels, a separate partner login, LMS cohorts. Round 10 adds nullable `subscriptions.sponsor_org_id`, `sponsor_locked_at`, and `sponsor_source`.
- Partner invite email. Join-form and portal-register sponsor choice use `self_select` or `default_org`. There is still no picker on a contact’s own profile.
- Creating sign-up links stays on the staff Kingdom Partner card. The org portal can copy them.
- Organizations that are not Kingdom Partners keep today’s invoice and document portal. They do not get the member list.
- The Sponsors directory does not hide a public partner whose signup links are all disabled. The button still uses `/join?partner=<slug>`; the widget pre-selects that sponsor only when public resolve succeeds
- Public sponsor lists are capped at 500 rows. Staff and org lists are paged.
- One Home Org per member. Orgs see name, email, phone, and status. No comments.
- Saved segments beyond the three sponsor reports
- Mobile API `home_org_id` (the mobile payload is unchanged)
- Widening `tags.name`

## Phase A — member feed and follow

Migration `004_org_feed_follows` (runner name, idempotent, no drops). `db/schema.sql` includes `org_follows`, `org_posts`, and the migration name.

`org_follows`: one row per contact and organization (`uq_org_follows_contact_org`), plus `idx_org_follows_org` for the follower count. Follow never writes `contacts.home_org_id` or `home_org_history`.

`org_posts`: `scope` `org` or `global`, `post_type` `prayer` | `class` | `announcement`, plain-text title and body, optional `image_url` and `link_url`, `org_status` `published` | `unpublished`, `kc_hidden`. Indexes `idx_org_posts_org_feed (organization_id, org_status, kc_hidden, published_at, id)` and `idx_org_posts_scope_feed (scope, org_status, kc_hidden, published_at, id)`. The member feed does not write one row per member and does not use OFFSET. Each branch reads `limit + 1` with a cursor, then the server merges.

`activities.entity_type` gains `org_post`. Hide and unhide are `org_post_hidden` and `org_post_unhidden`, `required: true`. Feed reads are not logged.

Flag off: the routes below return `404 { "error": "Not found" }`. The member dashboard does not show the feed. Sponsors and Posts stay out of the Fundraising tabs and the sidebar.

| Method | Path | Who | Flag off |
| --- | --- | --- | --- |
| GET | `/api/portal/feed?type=&cursor=&limit=` | portal user | 404 |
| GET | `/api/portal/follows?page=&pageSize=` | portal user | 404 |
| POST | `/api/portal/follows` `{ slug }` | portal user with a contact | 404 |
| DELETE | `/api/portal/follows/:slug` | portal user with a contact | 404 |
| GET | `/api/portal/org/posts` | linked org portal user | 404 |
| POST | `/api/portal/org/posts` | org admin | 404 |
| PATCH | `/api/portal/org/posts/:id` | org admin, own org only | 404 |
| POST | `/api/portal/org/posts/image` | org admin | 404 |
| GET | `/api/partners/posts` | `partners.read` | 404 |
| POST | `/api/partners/posts` | `partners.write`, global | 404 |
| PATCH | `/api/partners/posts/:id` | `partners.write`, global only | 404 |
| POST | `/api/partners/posts/:id/hide` `{ hidden }` | `partners.write`, any post, logged | 404 |
| POST | `/api/partners/posts/image` | `partners.write` | 404 |

`GET /api/portal/org` also returns `can_post` and `counts.follower_count`. The count is the only follower fact an org receives.

Staff sponsor list and the three sponsor reports default to partners whose status is not `ended`. `?status=ended` (or invited, active, paused) selects that status. Kingdom Direct stays on the members and revenue reports when no specific status is selected, and is omitted when one is. Rows are not deleted.

Images on a post: JPEG, PNG, WEBP, GIF, 8 MB, magic bytes, stored like other media (`media_files`). The saved `image_url` must match a `media_files.file_url`. A link is `http`, `https`, or a site path. A class post is that link, not an LMS enrollment.

### Where to click (flag on)

- Member portal dashboard: the feed (source and type, filter, Load more) and **Following**.
- Public `/sponsors`: **Follow** / **Unfollow** on a card when the visitor is a portal member. Logged-out visitors are not sent to the follow API. Your own Home Org is labeled and cannot be followed. View-as hides the button.
- Portal **Organization** → **Posts**. Admins publish, edit, and unpublish. Viewers read. The header shows the follower count.
- Admin **Fundraising** sidebar and the tab strip: **Sponsors** (default **Not ended**) and **Posts** (global publish, hide / unhide). `partners.read` to open, `partners.write` to publish or hide.

Sponsor card logos on `/sponsors` and on the portal card preview use a padded box with the whole image contained and centered.

Client version is `2.9.6`.

```bash
cd server
node tests/org-feed.test.js
node tests/org-feed-phase-b.test.js
node tests/org-feed-phase-c.test.js
```

## Phase B — amens, comments, prayer requests, moderation

Migration `005_org_feed_interactions` (runner name, idempotent, no drops). `db/schema.sql` includes the new tables and the migration name.

Feed and post times stay UTC in MySQL and are returned as ISO strings with `Z`. Screens format them in America/Chicago (`Dec 14, 2026, 5:30 PM CT`, or `Today, 5:30 PM CT`). Post links render as links only for `http` and `https`.

Amen and published-comment counts for a feed page are two grouped queries, not one query per post. The member feed stays cursor-based. Prayer requests are a separate table merged into that cursor for the member’s Home Org only.

| Method | Path | Who |
| --- | --- | --- |
| POST | `/api/portal/posts/:id/amen` | member who can see the post. Body `{ amened }` optional; omit to toggle |
| GET | `/api/portal/posts/:id/comments?cursor=&limit=` | same audience. Latest first, then a cursor |
| POST | `/api/portal/posts/:id/comments` `{ body }` | same audience |
| DELETE | `/api/portal/posts/:id/comments/:commentId` | the comment’s author |
| GET | `/api/portal/prayer-requests` | the member’s own requests |
| POST | `/api/portal/prayer-requests` `{ body, visibility }` | member with a Home Org. `org_only` (default) or `org_feed` |
| GET, PUT | `/api/portal/org/moderation` | org admin. Three switches |
| GET | `/api/portal/org/queue` | org admin. Pending comments, shared prayers, viewer posts |
| GET | `/api/portal/org/prayer-requests` | org admin. Includes org-only requests |
| POST | `/api/portal/org/queue/:kind/:id/approve` and `/reject` | org admin. `kind` is `comment`, `prayer_request`, or `post` |
| GET | `/api/partners/comments` and `POST /api/partners/comments/:id/hide` | `partners.read` / `partners.write` |
| GET | `/api/partners/prayer-requests` and `POST /api/partners/prayer-requests/:id/hide` | same |
| GET | `/api/partners/queue` and `POST /api/partners/queue/:kind/:id/approve` or `/reject` | staff, every org |
| GET, PUT | `/api/partners/moderation` `{ comment_mode }` | Kingdom Connections comments on global posts |

`POST /api/portal/org/posts` is now allowed for an org viewer as well as an org admin. A viewer’s post is live, or `moderation_status` `pending`, based on that org’s viewer-post setting. View-as still cannot write. Flag off: 404.

### Where to click (flag on)

- Member portal dashboard: feed times in Central, Amen, comments, and a prayer request box. View-as can read and cannot submit.
- Portal **Organization** → **Posts** for viewers and admins. **Queue** (with a count) for org admins. **Settings** → **Moderation** for org admins.
- Admin **Posts**: Posts, Comments, Prayer requests, and Queue, plus the Kingdom Connections comment setting. Hide and unhide are logged.

## Phase C — class progress, badges, and event RSVPs

Client version is `2.9.6`. Migration `006_org_feed_learning` (runner name, idempotent, no drops). `db/schema.sql` includes the new columns, `event` on `post_type`, the three tables, and the migration name.

`org_posts` gains nullable `event_starts_at`, `event_ends_at`, and `event_location`, plus `members_only` (default 0). `post_type` adds `event`. New tables: `org_post_progress` (unique user + post, index post + status), `org_learning_badges` (unique user + badge key), `org_post_rsvps` (unique post + user, index post + response). Routes stay behind `feature.home_org` and return 404 when it is off.

Event start and end are typed as Central Time (a zone-less datetime) and stored UTC. Screens show Central Time. A class post is still not an LMS enrollment. My learning lists class-post progress. Enrolled LMS courses stay on the same Learning page from `/api/portal/lms/courses`. No email or SMS. Progress and RSVP are not written to `activities`. View-as can open the read routes and cannot POST progress or an RSVP.

| Method | Path | Who |
| --- | --- | --- |
| POST | `/api/portal/posts/:id/progress` `{ status }` | member who can see the class. `started`, `completed`, or `null` to clear |
| POST | `/api/portal/posts/:id/rsvp` `{ response }` | member who can see the event. `yes`, `maybe`, `no`, or `null` to clear. 400 when the event is past |
| GET | `/api/portal/learning` | that member’s class progress, completion times, and badges |
| GET | `/api/portal/org/learning?page=&pageSize=` | linked org admin or viewer. Home Org members of that org only |
| GET | `/api/portal/org/posts/:id/rsvps?page=&pageSize=` | linked org admin or viewer. Members include email and phone. Followers are name only |
| GET | `/api/partners/learning?page=&pageSize=` | `partners.read`. Completion counts for every class post |
| GET | `/api/partners/posts/:id/rsvps?page=&pageSize=` | `partners.read`. Name, RSVP, and time for any event |

### Where to click (flag on)

- Member portal dashboard: feed filters **Prayers**, **Classes**, **Announcements**, **Events**, and **Prayer requests**. A class has Started / Completed. An event has Yes / Maybe / No, counts, and Past when RSVP is closed. The **My learning** card shows status, Central completion time, and the badge count.
- Portal **Learning** (`/portal/learning`): the same My learning list above the existing LMS courses.
- Portal **Organization** → **Posts**: event fields, the Home Org members only checkbox on a class, started/completed or RSVP counts, and **Attendees**. **Reporting** → **Learning** for class counts and the member progress list.
- Admin **Posts**: an Activity column, **Attendees** on an event, and a **Learning** tab. The Kingdom Connections composer does not offer members only.

## Round 9 — reports, notifications, Submit-to-KC, LMS org-only check

Client version is `2.9.6`. Migration `007_org_feed_moderation` (runner name, idempotent, no drops). `db/schema.sql` adds nullable `org_posts.credit_organization_id`, `content_reports`, `dashboard_notifications`, `org_library_submissions`, `lms_org_course_access`, the activity entity types `content_report` and `library_submission`, and the migration name. Indexes: reports `(item_type, item_id, status)` and `(organization_id, status, created_at)`; notifications `(user_id, read_at, id)`; library `(status, created_at)` and `(organization_id, created_at)`. New routes 404 until `feature.home_org` is on and those tables exist. Notification writes inside older actions are skipped when the tables are missing, so those actions still succeed. No email, SMS, or push. View-as can GET and cannot POST a report, a read mark, or a library submission.

| Method | Path | Who |
| --- | --- | --- |
| POST | `/api/portal/reports` `{ item_type, item_id, reason, note }` | member who can see the post, comment, or shared prayer. `other` needs a note. 409 if that user already has an open report |
| GET | `/api/portal/org/queue?section=reports` | org admin. Open reports on that org’s items |
| POST | `/api/portal/org/queue/report/:id/dismiss` and `/hide` | org admin. Hide unpublishes their post or rejects their comment or prayer. It does not set `kc_hidden` |
| GET | `/api/portal/notifications?limit=&cursor=` | that user. Newest first. 404 before migration 007, which hides the bell |
| POST | `/api/portal/notifications/:id/read` and `/notifications/read-all` | that user. View-as is 403 |
| POST | `/api/portal/org/posts/:id/library` | org admin, own published post. Always pending. 409 if one is already waiting. 400 if it was already approved |
| GET, POST, DELETE | `/api/portal/org/lms-access` | org admin. Body `{ course_id }` |
| GET | `/api/partners/queue?section=reports` | `partners.read`. Org reports and Kingdom Connections reports |
| POST | `/api/partners/queue/report/:id/dismiss` and `/hide` | `partners.write`. Hide uses the existing KC hide and closes every open report on the item |
| GET, POST | `/api/partners/notifications`, `/notifications/read-all`, `/notifications/:id/read` | `partners.read` |
| GET | `/api/partners/library?status=` | `partners.read`. Default `pending` |
| POST | `/api/partners/library/:id/approve` `{ title?, body?, link_url? }` | `partners.write`. One step edits the global copy, then approves |
| POST | `/api/partners/library/:id/reject` `{ note }` | `partners.write`. Note required |
| GET, POST, DELETE | `/api/partners/lms-access` | `partners.read` / `partners.write`. Body or query includes `organization_id` |

There is no `GET /api/partners/reports` (that name stays the sponsor report) and no `POST /api/portal/org/reports`.

Notification clicks: member decisions and comments go to `/portal/dashboard`; badges to `/portal/learning`; an org queue item to `/portal/organization?tab=queue`; an org report to `?tab=queue&section=reports`; an RSVP on an org event to `/portal/organization?tab=posts`; an RSVP on a Kingdom Connections event to `/admin/fundraising/feed`; a staff report to `/admin/fundraising/feed?tab=queue&section=reports`; a library submission to `?tab=library`; a library decision to `/portal/organization?tab=posts`.

An approved library item is a new global post. The source name stays Kingdom Connections. `source.credit` is `From <Org name>`. The org’s post is unchanged. Credit is not a payment.

### Where to click (flag on, after migration 007)

- Portal header: the bell (unread count, newest first, Central time, mark one, mark all).
- Member dashboard feed: **Report** on a post, a comment, and a shared prayer request.
- Portal **Organization** → **Posts**: **Submit to Kingdom Connections**, then pending / approved / rejected and the note. → **Queue**: **Waiting** and **Reports** (dismiss or hide). → **Settings**: org-only LMS courses, for an org admin.
- Admin **Posts**: **Queue** → **Reports**, **Library** (edit, approve, reject), and on **Learning** the org-only course card. A credited post shows Kingdom Connections and “From &lt;Org&gt;”. The admin header bell shows for `partners.read`.

The LMS org-only check is host-side. `server/vendor/kcc-lms` is unchanged. What is still not built is one cohort per Home Org, seat sync, and org authoring. See `docs/LEARNING-REPORT.md`.

## Round 10 — $2 sponsor commission

Client version is `2.10.2`. Migration `008_commissions` (runner name, idempotent, no drops, nullable sponsor columns and `payments.voided_at`). New tables: `membership_years`, `membership_events`, `commission_closes`, `commission_entries`, `commission_close_lines`, `commission_payments`, `commission_active_counts`, `commission_payout_dry_runs`. Permissions `commissions.manage` and `commissions.approve` (admin role, MFA required). `commissions.payouts_enabled` is inserted as false. Routes 404 until `feature.home_org` is on. The cron stays off unless `COMMISSIONS_CRON_ENABLED=1`. Version 2.10.2 does not add a migration.

The $2 is a credit Kingdom Connections owes the sponsor, once per membership year, in America/Chicago. It is not a charge. Full rules, endpoints, and the open questions are in `docs/COMMISSIONS.md`. The 10% share is still outside the app.

Decided by Steve, Dec 15 2026. A Home Org switch leaves the open membership year with the org that earned it. The next year, including a renewal, credits the new Home Org. The subscription stamp stays the original sponsor. Existing years, entries, closes, and payments stay as they are.

Decided by Steve, Dec 15 2026. Kingdom Connections staff approve Home Org changes. Org admins do not. That decision is not an open question.

### Where to click (flag on, after migration 008)

- Admin Fundraising sidebar and Fundraising tabs: **Commissions** (`/admin/fundraising/commissions`). Draft a Central month, approve, export CSV, mark paid, preview payout (no money moves).
- Portal **Organization** → **Reporting** → **Commissions**. That org’s statements only.

## Not changed in these phases

- Running migrations automatically on server boot
- A visible settings toggle
- Charging, email, or SMS changes. Signup attribution runs only after a successful portal registration or a captured membership charge, and a failure there does not fail the signup or the payment
- A primary contact is not given a portal login automatically. Until Settings → Portal Users links that contact, and that contact’s organization is this org, they cannot open the sponsor section.
