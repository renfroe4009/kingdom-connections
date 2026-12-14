# Role map — dashboards after Home Org round 3

There is one customer portal (`/portal`). Kingdom Partner tools are an extra **Organization** section on that portal. They are not a second login. Staff keep the admin app (`/admin`). `feature.home_org` off hides the new screens and returns 404 from the new write and report endpoints.

Two different organization links exist on a contact:

| Column | Meaning |
| --- | --- |
| `contacts.organization_id` | Billing, portal, and mobile organization. Linking a portal user to an org writes this column. |
| `contacts.home_org_id` | The member’s sponsor (Home Org). Null is Kingdom Direct. Org member lists use this column. |

A portal user is `users.contact_id` plus the portal role. Their org tools use the contact’s `organization_id`, and only when that organization has a `partner_profiles` row.

## KC staff admin

Role `admin`. `can()` and `requirePermission` both treat admin as allowed. View-as also checks the admin role itself.

Dashboard: `/admin/dashboard` (nonprofit or sales preference). Fundraising is the top-nav **Fundraising** module. **Sponsors** is a tab on that module (`/admin/fundraising/sponsors`), not a sidebar item. It needs `partners.read` and the flag.

What they can do:

- Open every Kingdom Partner: name, status, public, default, member count, link to the organization page.
- Run the three read-only reports and export CSV. Membership revenue is gross, refunds, and net, attributed by each member’s current Home Org. No share or payout is calculated.
- Edit the Kingdom Partner card, including who may edit the public card and each linked portal user’s org role (`admin` or `viewer`).
- Link or unlink a portal user to an organization at Settings → Portal Users. That updates `contacts.organization_id` only, and the portal user must already have a contact.
- **View as user** on Portal Users, a contact, and an organization. Permission `portal.impersonate`. 15-minute read-only portal session. Banner: Viewing as &lt;name&gt; - Exit.

Data:

- `GET /api/partners/sponsors`, `GET /api/partners/reports/members`, `GET /api/partners/reports/signups`, `GET /api/partners/reports/revenue`
- `GET` and `PUT /api/partners/:organizationId` and `PUT /api/partners/:organizationId/portal-users/:userId`
- `GET /api/portal/admin/users`, `PATCH /api/portal/admin/users/:id/organization`
- `POST /api/portal/admin/view-as/:userId`, `POST /api/portal/view-as/stop`
- Tables: `partner_profiles`, `partner_signup_links`, `org_portal_roles`, `contacts`, `home_org_history`, `payments` joined through membership invoices and subscriptions

Staff **Impersonate** on Users (`POST /api/users/:id/impersonate`, permission `users.impersonate`) is a different, write-capable session. It is unchanged.

## Org admin

A portal user whose contact’s `organization_id` is a Kingdom Partner, and whose org role is `admin`. The designated card editor (`card_editor_contact_id`, or the primary contact when that is empty) is an admin when no `org_portal_roles` row exists.

Dashboard: the normal portal dashboard, plus a Sponsor summary, plus **Organization** (`/portal/organization`).

What they can do:

- See members whose Home Org is this org (name, email, phone, tier, status, join date, renewal date). Search, filter, CSV. Copy the sign-up link. They cannot create a paid membership or take a payment.
- See reports: members by status and tier, new and lapsed by month, sign-ups via their links, membership gross / refunds / net for a date range, CSV. The $2 per member per year credit is labeled coming soon and is not calculated.
- Edit only the public logo and short description. The preview matches the directory card. Saves are public immediately and logged as `partner_card_updated`.
- Copy sign-up links. They cannot create links.
- Set other linked portal users to org admin or viewer.

The server ignores any organization id in the request. Other orgs’ members are not returned. Banking and payment details are not in these payloads.

Data: `GET /api/portal/org`, `/org/members`, `/org/reports`, `/org/activity`, `/org/users`; `PATCH /api/portal/org/card`; `POST /api/portal/org/card/logo`; `PUT /api/portal/org/users/:userId`.

## Org viewer

Same link as an org admin, with role `viewer` (explicit row, or any linked portal user who is not the designated editor).

They see the same Organization pages and can export and copy links. They cannot save the card, upload a logo, or change roles. A designated editor who was explicitly set to viewer can still edit the card, and still cannot change roles.

## Member

A contact with a Home Org, and usually a portal login of their own. Their dashboard is **My Giving**, **My Membership**, invoices, events, and profile (`/portal/*`). They do not see another organization’s member list unless their own contact is linked to that Kingdom Partner as staff of the org.

Joining with a sponsor happens on `/join` (Give widget) or `/portal/register`. Blank sponsor uses the active default Home Org and writes `home_org_history` with source `default_org`. A chosen slug writes `self_select` unless it matches the link they arrived with.

Data for their own membership: `GET /api/portal/membership`, `GET /api/portal/me`. Home Org assignment: `POST /api/portal/register` and the public membership signup endpoints.

## Donor-only

A portal user, or a public donor, with giving history and no Kingdom Partner org link. Dashboard is the same portal home without **Organization** (`GET /api/portal/org` is 403). Giving is `GET /api/portal/donations` and `GET /api/portal/giving` on the client. Donations do not send `sponsor` and do not change Home Org.

A donor who is not a portal user has no dashboard. Staff see them on the contact record.

## Gaps already in the app

- `organization_id` and `home_org_id` are easy to confuse. The portal org link is the first. The sponsor member list is the second. Linking a portal user does not move anyone’s Home Org.
- One portal login covers the person and, when linked, their organization. There is no separate org password.
- The primary contact on the Kingdom Partner card is not given a login by itself. Staff still invite them from Portal Users and link the contact to the organization.
- An admin who opens `/portal` without View as uses the admin’s own contact, which is often empty. Use **View as user**.
- The member list is Home Org contacts. A contact can appear before they have a paid membership, with tier and status blank.
- Public sponsor search is capped at 500. Staff and org lists are paged on the server. The org activity feed uses a cursor (`id` descending).
- View-as masks payment JSON. The normal portal session still receives the fields those endpoints already return (last 4 and expiry on saved methods). Full account numbers are not added by this work.
- The 10% sponsor share and the $2 per member per year credit are outside the app.
