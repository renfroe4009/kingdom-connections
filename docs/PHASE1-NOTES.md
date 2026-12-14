# Phase 1 — Home Org and Kingdom Partners

Phase 1 adds a Home Org on each contact, a Kingdom Partner profile on an organization, an append-only history of Home Org changes, signup links, admin assignment (contact, bulk, CSV), automatic `Partner: <name>` tags, a Members Sponsor column, and a feature flag. It does not add commissions, membership-year crediting, sponsor stamping on subscriptions, grants, channels, a partner dashboard, or partner logins.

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

Fresh installs: `db/schema.sql` already contains the final tables and records `001_home_org_foundation` in `schema_migrations`. `db/seed.sql` grants the new permissions (ids 31 and 32). The seed does not turn the flag on.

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

Not granted to sales or portal. Not added to the MFA-mandatory list. Admin still bypasses `requirePermission` on the server and `can()` in the client; the rows are inserted anyway. The migration inserts by key. The seed uses ids 31 and 32 for a fresh database whose permission list ends at `notes.read` (30).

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
| GET | `/api/contacts/:id/home-org` | `contacts.read` | 404 |
| PATCH | `/api/contacts/:id/home-org` | `partners.write` | 404 |
| POST | `/api/contacts/home-org/bulk` | `partners.write` | 404 |
| POST | `/api/import/csv` | `import.csv`; `partners.write` when a `home_org` column is mapped and the flag is on | `home_org` mapping ignored |
| GET | `/api/contacts`, `/api/contacts/:id` | `contacts.read` | same SQL as before |
| GET | `/api/membership/admin` | `membership.read` | same SQL as before |
| GET | `/api/membership/admin/summary` | `membership.read` | no `by_sponsor` field |
| POST | `/api/portal/register` | public | `partner` / `code` ignored |
| POST | `/api/membership/public/signup` | public | ignored |
| POST | `/api/membership/public/signup-saved` | portal user | ignored |
| POST | `/api/membership/public/signup-intent` | public | payload unchanged when `partner`, `code`, and `sponsor` are absent |
| POST | `/api/payments/public/vault-ach/:intentId` | existing ACH completion | reads `partner` / `code` from the intent only after a captured charge |

Public resolve returns `{ enabled, found, name, slug, default_tier_slug }` (and `reason` when the flag is on but the partner is missing, inactive, or expired). `slug` is there so the Give widget can pre-select that partner. It does not return codes, notes, or dates.

`GET /api/partners/public/options` returns `{ enabled, default_name, rows: [{ name, slug, city }] }` for active partners only. `default_name` is the active default Home Org’s name, or null. `GET /api/partners/public/directory` returns `{ enabled, rows: [{ name, city, description, logo_url, signup_path }] }` for active partners with `is_public = 1`. `signup_path` is `/join?partner=<slug>`. Neither list returns signup codes, notes, dates, W-9, contacts, or internal ids. Search `q` matches name, city, and (directory only) the short description. Each list is capped at 500.

Scoped staff (manager) must own both the contact and the target organization. Admin and readonly are unrestricted. Import does not add a new scope beyond the existing import permission, plus `partners.write` for a Home Org column.

## Behavior defaults

- No Home Org is allowed. The label is Kingdom Direct.
- Only a Kingdom Connections admin (`partners.write`) changes Home Org. Future membership years crediting the new org is not this phase.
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

`activities.entity_type` is still `contact` or `organization`. The enum was not changed.

## Where to click

Flag off: these controls are not rendered.

- Organization page: **Kingdom Partner** card under the title. Create or edit the profile, copy `/join?partner=<slug>`, add or disable signup links, see use counts. **Show on the public Sponsors page**, **Short description**, **Logo** (Choose from Library or paste a URL), and **Default Home Org** are on that same card. City on the directory is the organization’s **City** (Edit → City → Save), not a partner field.
- Contact page: **Home Org** card under Details. Set Kingdom Direct or a partner, optional reason, history list. It is not in the Edit contact modal.
- Contacts list: **Home Org** column and filter, and **Set Home Org** on the bulk bar (needs `partners.write`).
- Members (`/admin/membership`): **Sponsor** column, sponsor filter, **Export** of the loaded rows, **By Sponsor** on the summary, and **Set Home Org** for selected members who have a contact. Rows with no contact are skipped.
- CSV Import: map a column to `home_org` when the flag is on. **Preview** is a dry run. **Run Import** commits. The result line uses `success` / `failed` (and `would_succeed` / `would_fail` for a preview).
- Public `/join?partner=<slug>` or `?code=<code>` on the give widget preselects that partner in **Sponsor organization (optional)** and preselects `default_tier_slug` when resolve finds an active partner. The member can change or clear the sponsor. Membership signup sends `sponsor` (the slug, or `""` when cleared) along with `partner` / `code`. A different slug wins (`self_select`, and the original link’s `use_count` does not increase). The same slug keeps the link or code source and counts the use. An empty sponsor assigns the active default Home Org (`default_org`) and does not count the link. If no active default is set, Home Org stays null (Kingdom Direct). Nothing creates that default organization. Donations in the give widget are unchanged and do not send `sponsor`. Portal register is unchanged: it still sends only `partner` / `code` after resolve, with no picker and no default fallback. A missing or rejected partner does not change a request that has no `sponsor` field.

Client version is `2.9.1`.

## Tests

```bash
cd server
node tests/home-org.test.js          # always, no database
node tests/invoices.test.js          # existing invoice tests
node scripts/check-sql-safety.js
node --check src/index.js
# optional, only when you point it at a database yourself.
# This file does not load dotenv:
# RUN_DB_TESTS=1 DB_HOST=127.0.0.1 DB_USER=root DB_NAME=localcrm node tests/home-org.db.test.js

cd client
npm run build
```

`home-org.test.js` covers assignment and history, `organization_id` left unchanged, tag sync, signup slug vs code, flag off, no overwrite of a different Home Org, same-org use count without a new history row, import dry run vs commit, bank-note rejection, a repeatable migration with no `DROP` / `DELETE FROM`, default-org fallback (including a paused default, which is not used), a picker choice overriding the link, keeping the pre-selected sponsor on the link, and the public directory returning only active public partners with safe fields.

## Sponsor picker and Sponsors directory

Migration: `002_sponsor_directory`.

New public endpoints (same 60/15 min IP limiter as resolve):

- `GET /api/partners/public/options?q=` — active partners for the Give widget dropdown. Fields: `name`, `slug`, `city`, plus `default_name`.
- `GET /api/partners/public/directory?q=` — active and public partners. Fields: `name`, `city`, `description`, `logo_url`, `signup_path`.

Membership signup (`POST /api/membership/public/signup`, `signup-saved`, and `signup-intent`, including the ACH completion that reads the intent) accepts `sponsor`. Absent `sponsor` keeps the Phase 1 link/code behavior. `sponsor: ""` uses the default Home Org. A slug assigns that active partner. General donations do not send it. Portal register does not send it.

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

## Deferred

Not built, and no tables were added for them:

- Commissions, membership years, sponsor columns on subscriptions, grants, channels, partner dashboard, `partner_org_users`, LMS cohorts
- Partner invite email. Join-form sponsor choice uses `self_select`; there is still no picker on portal register or on a contact’s own profile
- The Sponsors directory does not hide a public partner whose signup links are all disabled. The button still uses `/join?partner=<slug>`; the widget pre-selects that sponsor only when public resolve succeeds
- Public sponsor lists are capped at 500 rows
- Saved segments or reports
- Mobile API `home_org_id` (the mobile payload is unchanged)
- Widening `tags.name`
- Running migrations automatically on server boot
- A visible settings toggle
- Charging, email, or SMS changes. Signup attribution runs only after a successful portal registration or a captured membership charge, and a failure there does not fail the signup or the payment
