# Role map — dashboards after Home Org round 3

There is one customer portal (`/portal`). Kingdom Partner tools are an extra **Organization** section on that portal. They are not a second login. Staff keep the admin app (`/admin`). `feature.home_org` off hides the new screens and returns 404 from the new write and report endpoints.

Owner decisions from 14 Dec and the phased plan (not built) are at the end of this file. The Learning section is a stop-and-report: do not rewrite the vendored LMS to be per-org.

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

Org classes can still be added later as host code, if the owner accepts that shape: a side table of course id to organization, a cohort per Home Org whose seats follow `contacts.home_org_id`, and portal routes that check the side table before they call the existing create, edit, and publish functions. Followers do not get those seats. Global slugs stay global. Staff `/api/lms` stays the place that can see every course. That host gate is not a small config change, and it waits on an explicit yes. Prayers, announcements, the feed, and follow do not wait on it.

## Owner decisions recorded 14 Dec

Not built. These are the rules the phases below have to keep.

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

Plan only. Do not build this from this document until the open questions below are answered, and do not build org classes until the host-gate choice in the Learning section is accepted.

Scale for all of it: hundreds of orgs and tens of thousands of members. Lists are paged on the server, the same way org member lists already are. Feeds use a cursor, the same idea as `GET /api/portal/org/activity` (`id` descending, limit capped), but ordered by `published_at` then `id` so a new post cannot be skipped or repeated. Do not use OFFSET on the feed. Do not write one feed row per member. Do not put Amen clicks in `activities`.

Indexes the new tables need, in addition to the Home Org indexes that already exist (`idx_contacts_home_org`, `idx_contacts_home_org_name`, partner and signup-link org keys):

- Follows: unique `(contact_id, organization_id)`, and `(organization_id)` so the follower count does not scan members.
- Posts: `(organization_id, published_at, id)` and a global-scope key on `(scope, published_at, id)`. The member query is “this home org, these followed org ids, and KC global”, not a join of every member to every post.
- Comments and reports: `(post_id, id)` and `(organization_id, status, id)`.
- Amens: unique `(post_id, contact_id)`.
- Submissions and the org queue: `(organization_id, status, id)` plus `(status, id)` for the KC-wide queue.
- Notifications: `(user_id, id)`.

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

### Phase A — feed and follow

Reuse:

- `partner_profiles.is_public` for which orgs can be followed. The public directory already lists those orgs.
- `contacts.home_org_id` as the one sponsor. Following never changes it and never writes `home_org_history`.
- Org name and `partner_profiles.logo_url` as the source label.
- The portal shell (`/portal`). One feed, not a second site.

New:

- `org_follows`. Follow and unfollow. The server refuses a follow of an org that is not a public Kingdom Partner, and refuses any member list, email, or phone for a followed org.
- `GET` the member feed: published Home Org posts, KC global posts, and (see open questions) posts from followed public orgs. Newest first. Each row has a source label and a type. Filter by type. Cursor in, cursor out. Hidden, draft, and pending-approval rows are absent.
- On the org portal, a follower count. The payload has the number only.

Not in this phase: Amen, comments, prayer requests, moderation settings, notifications, RSVPs, progress badges, or the Submit button’s review UI beyond what the content track needs to store a status. Classes do not appear as feed cards until the class decision is yes. An empty course filter is fine.

Role effects:

| Role | Effect |
| --- | --- |
| KC staff | No follow list of people. They already see every partner. Hide from the content track removes a row from every feed. |
| Org admin | Sees the same member feed their members see for that org, plus status on their own unpublished and hidden rows in the org tools. Sees follower count. Does not see who follows. Member list stays name, email, phone, and status for Home Org contacts only. |
| Org viewer | Same read of the org feed and the same count. Cannot follow on behalf of the org. |
| Member | One Home Org. May follow other public orgs. Feed is sponsor content plus KC global content. Follow grants no credit and no access to that org’s members, reports, or card editor. |
| Donor-only | May follow public orgs. No Home Org feed when `home_org_id` is null. `GET /api/portal/org` stays 403. |

### Phase B — interactions and per-org moderation

Reuse:

- Org admin vs viewer from `org_portal_roles` and the designated card editor rule. The card-editor exception stays about the public card. It does not become a content admin by itself.
- `logActivity(..., required: true)` for queue decisions, hides, and settings changes.
- The session org id, never a client-supplied org id, on the org queue.

New:

- Amen: one per member per post.
- Comments on a post.
- Member prayer requests, separate from an org-authored prayer post. Default audience is the Home Org, not followers and not the KC library. The member can instead share it to that org’s feed. Sharing still does not leave the org.
- Report on a post or comment. The report is a queue row. It does not hide the item by itself.
- `org_moderation_settings`, one row per org. Three switches, each auto-publish or needs approval: member comments, member prayer requests, posts by viewer-role staff. Defaults: comments auto, prayers approval, viewer posts auto. Missing row means those defaults.
- Org admin queue for items waiting on that org. KC hide sits above an approval: a hidden item stays off the member feed even if the org approved it. KC library submissions ignore these switches and always wait for KC staff.
- In-dashboard notifications only. New rows for the recipient. No email and no SMS from this work. The public site does not render this feed.

Role effects:

| Role | Effect |
| --- | --- |
| KC staff | Moderate every org. Hide or restore, logged. See the report queue for every org. Cannot be blocked by an org setting. Library submissions stay on the KC queue only. |
| Org admin | Settings for the three switches. Queue for their org: approve or reject comments, prayers, and viewer posts that the settings hold back. Moderate their own org’s content. Reports on their content land in their queue. No other org. |
| Org viewer | Can post when the viewer-post switch is auto (the default), or the post waits on an org admin when it is set to approval. Cannot open the queue or change settings. |
| Member | Amen, comment, and file a prayer request or a report. Comments appear immediately unless the org requires approval. Prayer requests wait unless the org switched them to auto. Notifications appear in the dashboard. |
| Donor-only | Same interactions on KC global items and on orgs they follow, if the feed includes follows. No org queue. |

### Phase C — Learning progress and RSVPs

Reuse, do not copy:

- Progress and completion already live in `lms_lesson_progress`, quiz attempts, `lms_lesson_submissions`, and `lms_certificates`. The learner reads them at `/api/portal/lms` (`/portal/learning`). The module already emits `lesson.completed` and `course.completed` into the automation notifier. A feed badge reads the certificate row. It does not create a second progress table.
- Events already live in `events`, `event_ticket_types`, `event_registrations` (`registered`, `cancelled`, `waitlisted`), and `event_tickets`. The portal page is `/portal/events` via `GET /api/portal/event-registrations`. `events` has no `organization_id`. RSVP in this phase is that registration, shown from the feed when the item points at an existing event. Free and paid registration stay the flows in `server/src/routes/events.js`.

New:

- Feed cards that point at a course the member is entitled to, or at a certificate they earned, with the source label of KC or the credited org. Completing a course can write an in-dashboard notification (phase B’s table) and a feed line. Followers do not become cohort members and do not see another org’s lessons.
- An RSVP control on an event card that creates or reuses an `event_registrations` row. No new events module and no org-owned events in this phase.

Role effects:

| Role | Effect |
| --- | --- |
| KC staff | Unchanged Learning console (`/api/lms`). Hiding a course card uses the same hide as other feed items. Certificates remain the completion record. |
| Org admin | Sees their members’ progress only if the class host-gate exists and the course is scoped to their org. They do not see followers’ learning, because followers are not enrolled. No new event admin. |
| Org viewer | Read-only where the admin can see progress. |
| Member | Progress and badges for courses they are entitled to. RSVP writes their own registration. |
| Donor-only | KC courses they are already entitled to, and RSVP on events they can already register for. Follow does not enroll them. |

## Open questions

1. Followed orgs on the feed. The 3:48 note says the feed mixes the sponsor org and KC content. The 3:59 answer adds follow, with no credit and no data access. This plan puts followed public orgs’ published posts on the same feed, with a source label. Confirm that, or keep follow as a directory action until a later phase.
2. Kingdom Direct and donor-only. Null `home_org_id` means no sponsor posts. This plan still lets that person follow public orgs and see KC global items. Confirm.
3. Classes. Accept the host-side scope (side table, one cohort per Home Org, portal checks before the existing LMS calls), or leave classes out until a separate LMS project? The vendored module stays as it is either way.
4. Org viewers. This plan lets them create posts (default auto-publish) and bars them from the queue and the settings. The designated card editor who was set to viewer does not gain content admin. Confirm.
5. Video. Org posts store a video link. Image and PDF uploads stay on the media library rules (types already allowed, 50 MB, magic-byte check). Org authors do not get the LMS 1 GB video upload. Confirm, and say if org uploads need a tighter cap.
6. Prayer-request audience. “Org-only” here means Home Org members and that org’s admins, not followers and not the KC library. “Shared to the org feed” stays inside the org. KC staff can still see and hide it. Confirm.
7. Who sees Amens and comments. This plan uses the same audience as the post. Confirm followers should see them on a followed org’s post.
8. RSVP. This plan reuses ticket registration on existing KC events. There is no second RSVP flag, and orgs do not create events in these phases. Confirm.
9. Badges. This plan treats a completion badge as the existing certificate (issued at 100%), not a new badge catalog. Confirm.
10. Which actions write an in-dashboard notification. Proposed: comment or Amen on your post, your prayer or viewer post approved or rejected, your library submission approved or rejected, your item hidden by KC, course completed. No email or SMS. Confirm the list.
11. Hide and unpublish. Org unpublish is the org’s switch. KC hide is separate and wins on the member feed. Each actor can reverse their own action. Both are logged. Confirm, including whether a KC edit-before-approve changes the org’s original post (this plan leaves the org post as the org wrote it and edits the global copy only).
12. “Credited to the org” is the source label (org name and logo) on the KC library item. It is not the 10% share or the $2 credit. Confirm.
13. A portal user does not follow their own Home Org. They cannot follow an org that is not public. Confirm.
14. A report notifies the org queue and the KC queue and does not auto-hide. Confirm.

