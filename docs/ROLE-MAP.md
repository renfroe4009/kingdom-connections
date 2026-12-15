# Role map — dashboards after Home Org round 3

There is one customer portal (`/portal`). Kingdom Partner tools are an extra **Organization** section on that portal. They are not a second login. Staff keep the admin app (`/admin`). `feature.home_org` off hides the new screens and returns 404 from the new write and report endpoints.

Phase A (member feed and follow), Phase B (amens, comments, prayer requests, moderation), Phase C (class progress, badges, and event RSVPs), Round 9 (reports, in-dashboard notifications, Submit-to-KC, and a host-side LMS org-only check), and Round 10 (the $2 sponsor commission) are built. Do not rewrite the vendored LMS to be per-org. The full cohort project (one cohort per Home Org, seat sync, org authoring) is not built. See `docs/LEARNING-REPORT.md`. The $2 rules are in `docs/COMMISSIONS.md`. The 10% sponsor share is still outside the app.

Two different organization links exist on a contact:

| Column | Meaning |
| --- | --- |
| `contacts.organization_id` | Billing, portal, and mobile organization. Linking a portal user to an org writes this column. |
| `contacts.home_org_id` | The member’s sponsor (Home Org). Null is Kingdom Direct. Org member lists use this column. |

A portal user is `users.contact_id` plus the portal role. Their org tools use the contact’s `organization_id`, and only when that organization has a `partner_profiles` row.

## KC staff admin

Role `admin`. `can()` and `requirePermission` both treat admin as allowed. View-as also checks the admin role itself.

Dashboard: `/admin/dashboard` (nonprofit or sales preference). Fundraising is the top-nav **Fundraising** module. **Sponsors** (`/admin/fundraising/sponsors`) and **Posts** (`/admin/fundraising/feed`) are both a tab on that module and a left-sidebar item under Fundraising. Each needs `partners.read` and the flag. **Commissions** (`/admin/fundraising/commissions`) is the same kind of tab and sidebar item. It needs `commissions.manage` or `commissions.approve`, and the flag. The sidebar link is active only on that exact route. Portal Users stays in the user menu (Settings), not the Fundraising sidebar. View-as is a button, not a page.

What they can do:

- Open every Kingdom Partner: name, status, public, default, member count, link to the organization page.
- Run the three read-only sponsor reports and export CSV. Membership revenue is gross, refunds, and net, attributed by each member’s current Home Org. Those three reports do not calculate the $2 or the 10% share.
- Draft, approve, export, and mark paid the monthly $2 commission close. Preview payout does not send money. See `docs/COMMISSIONS.md`. Paying the sponsor is still outside the app.
- Approve Home Org changes on a contact, a bulk selection, or a CSV import (`partners.write`). Decided by Steve, Dec 15 2026. An org admin does not approve that change.
- Edit the Kingdom Partner card, including who may edit the public card and each linked portal user’s org role (`admin` or `viewer`).
- Link or unlink a portal user to an organization at Settings → Portal Users. That updates `contacts.organization_id` only, and the portal user must already have a contact.
- **View as user** on Portal Users, a contact, and an organization. Permission `portal.impersonate`. 15-minute read-only portal session. Banner: Viewing as &lt;name&gt; - Exit.
- Publish a Kingdom Connections post (prayer, class, or announcement) that every member sees. See every org’s posts. Hide or unhide any post (`partners.write`). The hide is an activity row and overrides the org. Staff do not rewrite an org post’s text in this phase.

Data:

- `GET /api/partners/sponsors`, `GET /api/partners/reports/members`, `GET /api/partners/reports/signups`, `GET /api/partners/reports/revenue`
- `GET` and `POST /api/commissions/closes`, `POST /api/commissions/closes/:id/approve`, `POST /api/commissions/closes/:id/payments`, `GET /api/commissions/reports/statement` (and the other `/api/commissions/reports/*` paths)
- `GET` and `PUT /api/partners/:organizationId` and `PUT /api/partners/:organizationId/portal-users/:userId`
- `GET /api/portal/admin/users`, `PATCH /api/portal/admin/users/:id/organization`
- `POST /api/portal/admin/view-as/:userId`, `POST /api/portal/view-as/stop`
- `GET` and `POST /api/partners/posts`, `PATCH /api/partners/posts/:id` (global posts only), `POST /api/partners/posts/:id/hide`, `POST /api/partners/posts/image`
- Tables: `partner_profiles`, `partner_signup_links`, `org_portal_roles`, `contacts`, `home_org_history`, `payments` joined through membership invoices and subscriptions

Staff **Impersonate** on Users (`POST /api/users/:id/impersonate`, permission `users.impersonate`) is a different, write-capable session. It is unchanged.

## Org admin

A portal user whose contact’s `organization_id` is a Kingdom Partner, and whose org role is `admin`. The designated card editor (`card_editor_contact_id`, or the primary contact when that is empty) is an admin when no `org_portal_roles` row exists.

Dashboard: the normal portal dashboard, plus a Sponsor summary, plus **Organization** (`/portal/organization`).

What they can do:

- See members whose Home Org is this org (name, email, phone, tier, status, join date, renewal date). Search, filter, CSV. Copy the sign-up link. They cannot create a paid membership or take a payment.
- See reports: members by status and tier, new and lapsed by month, sign-ups via their links, membership gross / refunds / net for a date range, CSV. Organization → Reporting → Commissions lists this org’s monthly $2 statements and paid status. Amounts only. No bank data. The 10% share stays labeled manual, outside the app.
- Edit only the public logo and short description. The preview matches the directory card. Saves are public immediately and logged as `partner_card_updated`.
- Copy sign-up links. They cannot create links.
- Set other linked portal users to org admin or viewer.

The server ignores any organization id in the request. Other orgs’ members are not returned. Banking and payment details are not in these payloads.

Data: `GET /api/portal/org`, `/org/members`, `/org/reports`, `/org/commissions`, `/org/activity`, `/org/users`; `PATCH /api/portal/org/card`; `POST /api/portal/org/card/logo`; `PUT /api/portal/org/users/:userId`.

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
- The 10% sponsor share is outside the app. The $2 credit is calculated in Round 10. Paying it is a CSV plus “marked paid,” not a transfer inside the app.

## How Learning works today

This is the report the content ask asked for before any org content tools are built. Nothing in this section is a design to implement inside the vendored module.

Learning is the vendored LMS at `server/vendor/kcc-lms`, mounted as staff `/api/lms` and learner `/api/portal/lms`. The host adds pricing, certificates, assignment submissions, and curriculum drafts around it. There is no `organization_id` on any LMS table.

Content types the module actually stores:

| Piece | What it is |
| --- | --- |
| Course | `draft`, `published`, or `archived`. Title, subtitle, summary, description, cover image, level (`foundation`, `intermediate`, `advanced`), language, audience, outcomes, prerequisites, topics, estimated minutes. Slug is unique across the whole database. `created_by` is a contact id string, or `staff:<users.id>` when the staff user has no contact. |
| Module | Ordered sections of one course. |
| Lesson | `video`, `reading`, or `assignment`. Body is markdown or HTML. A lesson has its own published flag. Video is a stored file (`video/mp4`, `video/webm`, up to 1 GB) played from a URL. Attachments are PDF or image, 50 MB. |
| Quiz | One per lesson. Questions and options. Optional question bank (`lms_quizzes.draw_size`, `lms_quiz_draws`) deals a subset. |
| Cohort | `planned`, `active`, or `archived`. Members are contact ids (`lms_cohort_members.user_id`). A course reaches learners only through `lms_cohort_courses`. |
| Progress | `lms_lesson_progress` (`in_progress` or `completed`, seconds watched). Quiz attempts in `lms_quiz_attempts`. Assignment text in host table `lms_lesson_submissions`. |
| Certificate | Host table `lms_certificates`. One per course and contact, issued when progress hits 100%. Not a badge catalog. |
| Price | Host table `lms_course_pricing`. Paid signup can create a “Self-Enrolled” cohort and release the course to it. |

Authors today are KC staff. `/api/lms` requires `lms.read` or `lms.write` and always calls the module as LMS role `admin`. Portal `/api/portal/lms` always calls it as `learner`. An org admin has no authoring path. Publishing (`setCourseStatus`) is admin-only inside the module and makes the course visible to every cohort it is already released to. A course is created as a draft.

Scoping today is cohort membership, not Home Org. A learner opens lessons only when their contact is in a cohort that has the course. The catalogue (`browseCatalogue`, and `/api/lms-checkout/courses`) lists every published course on purpose, with no org filter. Staff `GET /api/lms/courses` lists every course. Cohorts are not tied to `organizations` or to `contacts.home_org_id`.

There is no announcements product. `social_posts` is outbound social scheduling. CMS pages and the blog are the public website. The only “announcement” copy in the app is a knowledge-base note about a sticky page block. Prayers are not a content type. Lesson kinds are video, reading, and assignment.

**Stop here for classes.** Making the vendored module itself org-scoped means an organization column, per-org slug rules, and authoring and catalogue checks inside `server/vendor/kcc-lms`. That is a rewrite of a pinned module. Do not do it.

The full org-class project is still host code, not a vendor rewrite: a side table of course id to organization, a cohort per Home Org whose seats follow `contacts.home_org_id`, and portal routes that check the side table before they call the existing create, edit, and publish functions. Followers do not get those seats. Global slugs stay global. Staff `/api/lms` stays the place that can see every course. That full project (cohort, seat sync, org authoring) is not built.

Round 9 did add a narrower host check. `lms_org_course_access` marks a published LMS course as org-only for a Home Org. Host routes, in front of the vendor and in front of payment, allow enroll and open only for that org’s Home Org members and for KC staff. Everyone else gets “This course is only for Home Org members of &lt;Org name&gt;.” The public catalogue hides those courses. Flag off, or the table missing, leaves every existing path open. There is still no cohort per Home Org and no org authoring.

## Owner decisions recorded 14 Dec

Phase A, Phase B, Phase C, and Round 9 are built. These are the rules the phases keep.

Content, from the 3:48 and 3:50 notes:

- Org tools cover prayers, classes and courses, and announcements. Reuse Learning for classes. There is no announcements feature to reuse.
- Org admins create, edit, and unpublish content for their own Home Org members. Members see that org’s content and Kingdom Connections global content. KC staff see, edit, and hide any item, and the hide is logged. Uploads are images, PDF, and video links, with size limits. In the dashboard only.
- “Submit to Kingdom Connections” is an approval queue: approve, reject with a note, or edit before approving. Approved items join the KC global library and are credited to the org. The org sees the status. The action is logged.

Answers at 3:59:

1. A member has one sponsor (Home Org) and may follow other public orgs. A follow gives no credit and no data access.
2. An org post to its own members is live right away. KC can hide anything.
3. Sponsors see member name, email, phone, and status. Followers are a count only.
4. The feed is interactive: Amen likes, comments, and member prayer requests (org-only by default, or shared to that org’s feed). Learning progress and completion badges. Event RSVPs. Moderation is org admins on their own content and KC on everything. A Report button files a queue item and is logged. Notifications stay in the dashboard.

Moderation settings at 4:00, part of phase B:

- Each org chooses auto-publish or org approval for member comments, member prayer requests, and posts by org viewer-role staff.
- Defaults: comments auto, prayers need approval, viewer-role staff posts auto.
- The org admin queue is that org only. KC can hide or override above the org, and that is logged. A submission to the KC library always needs KC approval, including when the org’s own settings say auto.

Phases named by the owner: (A) feed and follow, (B) interactions, including those settings, (C) Learning progress and RSVPs. Content tools and the Submit-to-KC queue are the other track.

## Phased plan

Phase A, Phase B, Phase C, and Round 9 are built. A feed card of type `class` is a post with an optional link. It is not an LMS course. Phase C can hide that post from followers (`members_only`). It does not enroll anyone. Round 9 can mark an LMS course org-only; that check is separate from the class post.

Scale for all of it: hundreds of orgs and tens of thousands of members. Lists are paged on the server, the same way org member lists already are. Feeds use a cursor, the same idea as `GET /api/portal/org/activity` (`id` descending, limit capped), but ordered by `published_at` then `id` so a new post cannot be skipped or repeated. Do not use OFFSET on the feed. Do not write one feed row per member. Do not put Amen clicks in `activities`.

Indexes the new tables need, in addition to the Home Org indexes that already exist (`idx_contacts_home_org`, `idx_contacts_home_org_name`, partner and signup-link org keys):

- Follows: unique `(contact_id, organization_id)`, and `(organization_id)` so the follower count does not scan members.
- Posts: `(organization_id, published_at, id)` and a global-scope key on `(scope, published_at, id)`. The member query is “this home org, these followed org ids, and KC global”, not a join of every member to every post.
- Comments: `(post_id, status, created_at, id)` and `(organization_id, status, created_at, id)`.
- Reports: `(item_type, item_id, status)` and `(organization_id, status, created_at)`. One open report per user per item is `open_slot` (1 while open, NULL when closed) on `(reporter_user_id, item_type, item_id, open_slot)`.
- Amens: unique `(post_id, user_id)`.
- Library submissions: `(status, created_at)` and `(organization_id, created_at)`.
- Notifications: `(user_id, read_at, id)` for the unread count and the newest-first page.

`contacts.organization_id` stays the portal org link. `contacts.home_org_id` stays the sponsor. Follow does not write either column.

Audit of hide, approve, reject, and settings changes goes through `logActivity` with `required: true`. `activities.entity_type` is an enum, so a new value is a real migration, the same kind of change as adding `role`. High-volume feed events do not go there.

`feature.home_org` off keeps returning 404 from these routes, matching the sponsor work already shipped.

### Content tools and Submit to Kingdom Connections

Reuse:

- Media library (`media_files`, `POST /api/website/media/upload`, public `GET /api/website/media/file/...`) for images and PDF. Allowed types and the 50 MB cap already live in `server/src/routes/media.js`, with magic-byte checks. Sponsor card logos stay on their own 2 MB route and are not this uploader.
- `activities` for the logged hide, approve, and reject.
- Learning only for classes, and only after the host-gate yes. Progress, certificates, and cohorts stay the tables they are. Do not store a prayer or an announcement as a course.
- Org role checks already used by `/api/portal/org`: the server takes the org from the session, not from the body.

New:

- Posts for prayers and announcements, scoped to one organization or marked KC global. Status covers draft, published, unpublished by the org, and hidden by KC. Video on these posts is a link, not the 1 GB LMS video upload.
- A submission row for “Submit to Kingdom Connections”: pending, approved, or rejected, with the reviewer note. Approval creates the KC global item and stores the credited org. The org’s own post stays the org post. Rejection does not unpublish the org post.
- KC staff screens for the queue (approve, reject with note, edit the global copy before it goes live) and a hide control. Org screens show the submission status.

Not reused: `social_posts`, CMS, the blog, `events`.

Role effects:

| Role | Effect |
| --- | --- |
| KC staff | See and edit any post. Hide any item. The member feed drops it. The org still sees it as hidden by KC. Approve, reject with a note, or edit before approving a library submission. All of those are logged. |
| Org admin | Create, edit, and unpublish prayers and announcements for their own Home Org. Live to those members immediately. Submit an item to KC and see pending, approved, or rejected. Cannot open another org’s posts or queue. |
| Org viewer | No queue and no moderation settings. Whether they can post at all is phase B (default auto-publish). |
| Member | Sees published Home Org items and KC global items in the feed once phase A exists. Does not see drafts, rejected notes meant for the org, or KC-hidden items. |
| Donor-only | No org tools. KC global items only if they use the member feed. No sponsor posts when `home_org_id` is null. |

### Phase A — feed and follow (shipped)

Migration `004_org_feed_follows`. Tables `org_follows` and `org_posts`. `activities.entity_type` includes `org_post`. Flag off: these routes return 404.

Member feed: `GET /api/portal/feed?type=&cursor=&limit=` mixes the Home Org’s published posts, Kingdom Connections global posts, and followed public orgs’ published posts. Newest `published_at`, then `id`. Cursor is base64url of `YYYY-MM-DD HH:MM:SS|id`. A full last page has `next_cursor` null. Type is `prayer`, `class`, or `announcement`. Each row is labeled with the org name or `Kingdom Connections`, and the type. Hidden and unpublished rows are absent. A member does not see posts from an org that is not their Home Org and not followed. The response has no email, phone, or organization id.

Follow: `GET /api/portal/follows`, `POST /api/portal/follows` `{ slug }`, `DELETE /api/portal/follows/:slug`. Public active Kingdom Partners only. Refuses the member’s own Home Org. Does not write `contacts.home_org_id` or `home_org_history`. The org sees `follower_count` only. The member’s follow list is name, slug, city, and logo. Buttons are on the public Sponsors card (slug read from `signup_path`) and on the member portal. A logged-out visitor does not call the follow API. View-as cannot follow.

Org posts: `GET|POST /api/portal/org/posts`, `PATCH /api/portal/org/posts/:id`, `POST /api/portal/org/posts/image`. The org id comes from the portal user’s link. An org admin (explicit, or the designated card editor when no role row exists) publishes immediately. Phase A shipped viewers as read-only. Phase B lets a viewer-role org user submit posts (see Phase B). A designated card editor who was set to viewer does not become an org admin. Viewers can read the org’s list, including unpublished and hidden status. Image: JPEG, PNG, WEBP, GIF, 8 MB, magic-byte check, stored in `media_files`. The post’s `image_url` must be one of those files. Link is http(s) or a site path. PDF is not accepted on these posts. Video is a link.

KC staff: `GET /api/partners/posts` (`partners.read`), `POST /api/partners/posts` and `PATCH /api/partners/posts/:id` for global posts (`partners.write`), `POST /api/partners/posts/:id/hide` `{ hidden }` for any post. Hide and unhide call `logActivity` with `entity_type` `org_post`, `required: true`. Unhide restores the org’s published state. Hide does not change `published_at`. Republish sets `published_at` to now.

Click paths (flag on): member portal dashboard shows the feed and Following. Public `/sponsors` card has Follow. Organization portal → Posts. Admin Fundraising sidebar and tabs → Sponsors (default status is not ended; choose Ended to see ended partners; the three reports use the same filter) and Posts.

Reuse:

- `partner_profiles.is_public` for which orgs can be followed. The public directory already lists those orgs.
- `contacts.home_org_id` as the one sponsor. Following never changes it and never writes `home_org_history`.
- Org name and `partner_profiles.logo_url` as the source label.
- The portal shell (`/portal`). One feed, not a second site.

New:

- `org_follows`. Follow and unfollow. The server refuses a follow of an org that is not a public Kingdom Partner, and refuses any member list, email, or phone for a followed org.
- `GET` the member feed: published Home Org posts, KC global posts, and posts from followed public orgs. Newest first. Each row has a source label and a type. Filter by type. Cursor in, cursor out. Hidden and unpublished rows are absent.
- On the org portal, a follower count. The payload has the number only.

Not in this phase: Amen, comments, prayer requests, moderation settings, notifications, RSVPs, progress badges, or the Submit-to-KC queue. A class on the feed is a post of type `class` with an optional link, not an LMS enrollment.

Role effects:

| Role | Effect |
| --- | --- |
| KC staff | No follow list of people. They already see every partner. Hide from the content track removes a row from every feed. |
| Org admin | Sees the same member feed their members see for that org, plus status on their own unpublished and hidden rows in the org tools. Sees follower count. Does not see who follows. Member list stays name, email, phone, and status for Home Org contacts only. |
| Org viewer | Reads the org’s posts and the follower count. Cannot publish, edit, or unpublish in this phase. Cannot follow on behalf of the org. |
| Member | One Home Org. May follow other public orgs. Feed is the sponsor, followed public orgs, and KC global posts. Follow grants no credit and no access to that org’s members, reports, or card editor. |
| Donor-only | May follow public orgs. No Home Org feed when `home_org_id` is null. `GET /api/portal/org` stays 403. |

### Phase B — interactions and per-org moderation (shipped)

Migration `005_org_feed_interactions`. Tables `org_post_amens` (unique `post_id, user_id`), `org_post_comments`, `prayer_requests`, `org_moderation_settings`, and `kc_feed_settings`. `org_posts` gains nullable `moderation_status`, `moderation_note`, `reviewed_by`, and `reviewed_at`. `activities.entity_type` adds `org_comment` and `prayer_request`. No drops. Flag off: these routes return 404.

Times stay UTC on the server and are returned as ISO strings with `Z`. The portal and admin screens show America/Chicago, for example `Dec 14, 2026, 5:30 PM CT`. A post link is clickable only for `http` and `https` (`rel="noopener noreferrer"`, new tab).

Amen: one per member per post, toggled. The feed returns `amen_count` and `amened` from one grouped query per page. Amen clicks are not written to `activities`.

Comments: plain text, tags stripped, 1000 characters. The author can delete their own. The post shows the latest comments with the author’s display name and Central time, then Show more. Published comments are visible to anyone who can see the post. The author also sees their own pending or rejected comment. A comment on a followed org’s post is moderated by that org. That org’s queue has the display name and the text. It does not receive email, phone, or a contact or user id. Comments on Kingdom Connections posts use `kc_feed_settings.comment_mode` (default auto) and are not in any org queue.

Prayer requests go to the member’s Home Org. No Home Org returns `You need a Home Org before you can submit a prayer request.` Org only (the default) is visible to that org’s admins and is not queued. Share to the org feed appears on the Home Org members’ feed after moderation, labeled as a prayer request. Followers do not see it. It is not a KC library item.

Moderation settings, one row per org, edited by an org admin: member comments (default auto), shared prayer requests (default needs approval), posts by viewer-role org users (default auto). A missing row uses those defaults. Viewer-role users can create posts. They publish or wait on the queue. They cannot edit someone else’s post, open the queue, or change settings. An org admin, including a designated card editor with no explicit role row, still edits posts and the queue. KC hide stays off the member feed even after an org approval.

The org Queue tab lists pending comments, shared prayer requests, and viewer posts for that org. Approve or reject (optional note), paged, and logged with `required: true`. KC staff can read the queue across orgs and approve or reject, and can hide or unhide any post, comment, or prayer request. Hide and unhide are logged (`org_comment_hidden`, `org_comment_unhidden`, `prayer_request_hidden`, `prayer_request_unhidden`, plus the Phase A post actions). View-as stays read-only.

Not in this phase: the Report button, notifications, the Submit-to-KC library queue, Learning progress and badges, RSVPs, and email or SMS. The $2 commission was added in Round 10 (`docs/COMMISSIONS.md`).

Role effects:

| Role | Effect |
| --- | --- |
| KC staff | Hide or restore any post, comment, or prayer request. The hide wins over an org approval and is logged. Read and decide the pending queue for every org. Set Kingdom Connections comment moderation. |
| Org admin | The three moderation switches. Queue for their org only. See org-only prayer requests. Cannot open another org’s queue. |
| Org viewer | Can submit a post. It is live, or it waits, based on the viewer-post switch (default auto). Cannot edit another author’s post, open the queue, or change settings. |
| Member | Amen and comment on posts in their feed. Submit a prayer request to their Home Org, or see a clear message when they have none. See their own requests and status. |
| Donor-only | Same interactions on Kingdom Connections posts and on orgs they follow. No org queue. No prayer request without a Home Org. |

### Phase C — Learning progress and RSVPs

Built. Migration `006_org_feed_learning` (additive, idempotent, no drops). A class on the feed is still a post. Progress is `org_post_progress` (`started` or `completed`), not an LMS enrollment and not `lms_lesson_progress`. Badges are the fixed list in `server/src/services/orgLearning.js`, stored in `org_learning_badges`. There is no badge editor. An event is a post of type `event` (start, optional end, location, optional link). The screen takes and shows America/Chicago. The database stores UTC. RSVP is `org_post_rsvps` (`yes`, `maybe`, `no`). It is not `event_registrations`, and it does not send email or SMS. Progress and RSVP are not activity rows. View-as can read and cannot write.

A member who can see a class marks Started or Completed, and can step back or clear. Completing awards each badge once: “First class completed”, “5 classes completed” (five distinct completed class posts), and “Completed a &lt;Org&gt; class” when that post’s scope is the org. A Kingdom Connections class counts toward the first and the five, and does not get an org badge. Badges stay if the member steps back or clears. LMS course percent stays on `/portal/learning` from `GET /api/portal/lms/courses`. The feed does not call `myCourses()`, because that opens a second MySQL pool. See `docs/LEARNING-REPORT.md`.

A class post may be marked Home Org members only (`members_only`, default off). Followers then do not see it. Home Org members still do. That flag does not enroll anyone. Round 9 adds a separate LMS check: a course listed in `lms_org_course_access` can be opened or enrolled only by that Home Org’s members and by KC staff. The one-cohort-per-Home-Org project was not built.

Org admins, and viewers because Reporting is already visible to a linked portal user, open Organization → Reporting → Learning. Counts and the paged list (name, class, status, Central time) are Home Org members of that org. Followers are not included. Organization → Posts lists attendees for an event. A Home Org member shows name, email, and phone, as on the member list. A follower who RSVPs shows name only.

KC staff see completion counts on Posts → Learning (every org, and Kingdom Connections classes) and RSVP counts on the posts table. The attendee list for any event is name, RSVP, and time.

An event is past when its end, or its start if there is no end, is at or before now. The card says Past and RSVP returns 400. Creating a past event is allowed.

Indexes: progress unique `(user_id, post_id)` and `(post_id, status)`; badges unique `(user_id, badge_key)`; RSVPs unique `(post_id, user_id)` and `(post_id, response)`. A feed page loads progress and RSVP counts in grouped queries, the same way amens are counted.

Role effects:

| Role | Effect |
| --- | --- |
| KC staff | Publish global events and classes. Learning counts every completion. Attendee list is name, RSVP, and time. |
| Org admin | Post events and classes, including members-only classes. Read Learning and the attendee list described above. |
| Org viewer | Same read of Reporting and attendees. Can submit an event or class under the existing viewer-post setting. |
| Member | Progress, badges, and RSVP on items in their feed. My learning on the dashboard and on Learning. |
| Donor-only | The same on Kingdom Connections posts and on orgs they follow. No org report. Follow does not enroll them in an LMS course. |

Email and SMS are not part of this phase. Reports, in-dashboard notifications, Submit-to-KC, and the narrow LMS org-only check shipped in Round 9.

### Round 9 — reports, notifications, Submit-to-KC, LMS org-only check

Built. Client `2.9.6`. Migration `007_org_feed_moderation` (additive, idempotent, no drops, nullable `org_posts.credit_organization_id`, guarded like 001–006). New tables: `content_reports`, `dashboard_notifications`, `org_library_submissions`, `lms_org_course_access`. `activities.entity_type` adds `content_report` and `library_submission`. Routes 404 until `feature.home_org` is on and the tables exist. Older routes keep working before the migration. View-as can read and cannot report, mark a notification read, or submit.

A member or org user can report a post, comment, or shared prayer request they can see. Reasons are spam, inappropriate, or other (other needs a note). One open report per user per item. An org item goes to that org’s Queue → Reports and always to the KC staff queue. A Kingdom Connections item goes to staff only. Dismiss closes that report. Hide on an org’s own item unpublishes the post or rejects the comment or prayer, and does not set `kc_hidden`. KC hide uses the existing hide and is logged. Hiding closes every open report on that item. Moderators see the open count and the reporter. A follower is name only. A Home Org member on an org report includes email and phone. A global report to staff includes name and email, not phone. Logged: `report_created`, `report_dismissed`, `report_actioned`.

Notifications are in the dashboard only. The bell is in the portal header and, for someone with `partners.read`, in the admin header. It hides when the list returns 404. Times are America/Chicago. Mark one, mark all, and a click follows `link_path`. Rows are written in the same request as the action. Nothing deletes them on a schedule.

An org admin can submit one of their own published posts (class, announcement, event, or prayer) to Kingdom Connections. It always waits for KC, even when that org auto-publishes. Staff approve (and may edit title, body, and link in that same step) or reject with a note. Approval inserts a new global post, `organization_id` null, credited with `credit_organization_id`. The feed still says Kingdom Connections and adds “From &lt;Org name&gt;”. That credit is a label. It is not the 10% share and it is not money. The org’s original post stays. The org sees pending, approved, or rejected, plus the note, on Organization → Posts. Logged: `library_submitted`, `library_approved`, `library_rejected`.

LMS: see `docs/LEARNING-REPORT.md`. An org admin (Organization → Settings) or KC staff (Posts → Learning) can mark a course org-only. The vendor package is not edited.

Role effects:

| Role | Effect |
| --- | --- |
| KC staff | Reports and the library queue on Posts. Dismiss or KC-hide. Approve, edit, or reject a submission. Mark or clear org-only courses. Bell for `partners.read`. |
| Org admin | Reports section on their queue. Dismiss or hide their own item. Submit a published post. See submission status. Mark org-only courses for their org. Bell, including queue and report notices. |
| Org viewer | Can report items they can see. Cannot open the queue, submit to Kingdom Connections, or mark a course. |
| Member | Report a post, comment, or shared prayer they can see. Bell for decisions, comments on their org posts, RSVPs on their events, and badges. |
| Donor-only | Same report and bell on Kingdom Connections items and on orgs they follow. No org queue and no library submit. |

### Round 10 — $2 sponsor commission

Built. Client `2.10.2`. Migration `008_commissions`. Full rules and the open questions for Steve are in `docs/COMMISSIONS.md`.

The $2 is owed by Kingdom Connections to the sponsor, once per membership year. Kingdom Direct earns nothing. A commission error does not fail a payment. Nothing in this round charges a card or calls a gateway. `commissions.payouts_enabled` stays false. The draft cron stays off unless `COMMISSIONS_CRON_ENABLED=1`.

Decided by Steve, Dec 15 2026. When a member switches Home Org, the new org earns that member’s $2 starting with the next membership year, including a renewal. The year already open stays with the org that earned it. The subscription stamp stays the original sponsor.

Decided by Steve, Dec 15 2026. Kingdom Connections staff approve Home Org changes. Org admins do not. That decision is not an open question.

Role effects:

| Role | Effect |
| --- | --- |
| KC staff | Fundraising → Commissions. Draft, export, mark paid (`commissions.manage`). Approve (`commissions.approve`). Admin has both. MFA required. |
| Org admin | Organization → Reporting → Commissions. Own org’s statements and paid status only. |
| Org viewer | Same read of that Commissions section. |
| Member | No commission screen. Their paid membership can earn their sponsor $2. |
| Donor-only | No commission screen. A donation does not earn the $2. |

## Open questions

1. Followed orgs on the feed. Decided for Phase A: followed public orgs’ published posts are on the same feed, with a source label. Follow still gives no credit and no data access.
2. Kingdom Direct and donor-only. Null `home_org_id` means no sponsor posts. This plan still lets that person follow public orgs and see KC global items. Confirm.
3. Classes. The vendored module stays as it is. Phase C added `members_only` on a class post so followers do not see that post. Round 9 added `lms_org_course_access` and host checks on enroll and open. The rest of the six-step project (one cohort per Home Org, seat sync when Home Org changes, org authoring) is not built.
4. Org viewers. Decided in Phase B. A viewer-role org user can submit posts. The default is auto-publish. The org can switch that to needs approval. They cannot edit another person’s post, open the queue, or change settings. A designated card editor with no role row is still an org admin. An explicit viewer stays a viewer.
5. Video. Phase A stores a video or course link on the post. Images are JPEG, PNG, WEBP, or GIF, 8 MB, magic-byte checked, and must already be a `media_files` URL. PDF is not accepted on these posts. Org authors do not get the LMS 1 GB video upload. A later phase can reopen PDF if the owner wants it.
6. Prayer-request audience. Decided in Phase B. Org only is visible to org admins of the member’s Home Org, not to other members and not to followers. Share to the org feed shows it to Home Org members after moderation. It does not go to followers or the KC library. KC staff can still see and hide it.
7. Who sees Amens and comments. Decided in Phase B. A member can Amen a post they can see, and can read published comments on that post (display name, text, and time). A followed org moderates comments on its posts and receives the display name and the text only. Email, phone, and contact or user ids are not sent to that org.
8. RSVP. Decided in Phase C. Post type `event` stores the start and optional end in UTC (entered in Central Time), a location, and an optional link. Members RSVP yes, maybe, or no on `org_post_rsvps`. This is not ticket registration. Orgs and Kingdom Connections can create these events. No email or SMS.
9. Badges. Decided in Phase C. Completing a class post awards fixed badges in code: first class, five classes, and one per organization. They are not LMS certificates, and there is no badge editor. They stay if the member steps back.
10. In-dashboard notifications. Built in Round 9, in the app only (no email, SMS, or push). A pending comment, prayer request, or viewer post approved or rejected (the note is included); a new published comment on an org post you authored; a new RSVP on an event you authored (one unread row per event); a badge earned; a new org queue item, including a report, for that org’s admins; a new library submission and a new report for KC staff; and the library decision back to the submitting org admin. Amen clicks do not notify.
11. Hide and unpublish. Org unpublish is the org’s switch. KC hide is separate and wins on the member feed. Each actor can reverse their own action. Both are logged. Confirm, including whether a KC edit-before-approve changes the org’s original post (this plan leaves the org post as the org wrote it and edits the global copy only).
12. “Credited to the org” is the source label (org name and logo) on the KC library item. It is not the 10% share and it is not the $2 commission. The $2 statement is separate (`docs/COMMISSIONS.md`). Confirm.
13. A portal user does not follow their own Home Org. They cannot follow an org that is not public. Confirm.
14. A report notifies the org queue and the KC queue and does not auto-hide. Confirm.

