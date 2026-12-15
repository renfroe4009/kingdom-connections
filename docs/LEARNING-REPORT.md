# Learning module — how it works, and org-scoped classes

No LMS code was changed for this note. Phase A does not enroll anyone. A feed item of type `class` is a post with an optional link (a video or a course URL). It is not a course, a cohort seat, or progress.

## What exists today

The module is the vendored package `server/vendor/kcc-lms`. The host wraps it. Staff use `/api/lms` (`server/src/routes/lms.js`) with `lms.read` / `lms.write`. Every staff call is built as the module role `admin`. The module’s own instructor role is not exposed. A staff viewer id is `contacts.id` when the user has a contact, otherwise `staff:<users.id>` (`server/src/lms/runtime.js`). That staff marker is only stored on `lms_courses.created_by`.

Learners use `/api/portal/lms` (`server/src/routes/lmsPortal.js`) and the portal pages under `/portal/learning`. The viewer is always role `learner`, and the id is `req.user.contact_id`. There is no org-admin authoring path.

The vendor schema (`server/vendor/kcc-lms/src/schema/mysql.ts`) has no `organization_id` and no Home Org column. A search of `server/vendor/kcc-lms` finds none.

### Content types

| Piece | What it is |
| --- | --- |
| Course | `draft`, `published`, or `archived`. Globally unique `slug`. Title, summary, description, cover, level (`foundation`, `intermediate`, `advanced`), language, topics, outcomes. `created_by` is `char(36)`. |
| Module | Ordered sections of one course. |
| Lesson | `video`, `reading`, or `assignment`. Body is markdown or HTML. Its own published flag. Video is a stored file. |
| Quiz | One per lesson. Optional question bank draws a subset. |
| Cohort | `planned`, `active`, or `archived`. Globally unique slug. Members are contact ids (`lms_cohort_members.user_id`, varchar, no FK to `users`). |
| Release | `lms_cohort_courses` is how a course reaches a cohort (`available_from`, position). |
| Progress | `lms_lesson_progress` (`in_progress` or `completed`, seconds watched). Quiz attempts in `lms_quiz_attempts`. Assignment text is the host table `lms_lesson_submissions`. |
| Certificate | Host table `lms_certificates`. One per course and contact, issued at 100% completion. Not a badge catalog. |
| Price | Host table `lms_course_pricing` (`free`, or a one-time / recurring price). Not a vendor table. |

Uploads on the staff routes: video is `video/mp4` or `video/webm`, up to 1 GB. Attachments are PDF, JPEG, PNG, or WEBP, up to 50 MB. Both are checked against the file bytes before storage.

### Who authors

KC staff, from `/admin/lms` (Courses, Cohorts, Enrollments, Marking, Gradebook). Creating a course leaves it a draft. Publishing (`setCourseStatus`) is an admin action inside the module and makes the course visible to every cohort it is already released to. An org admin cannot create, edit, or publish a course. A member only reads and submits as a learner.

### How access is scoped

Entitlement is cohort membership plus a course release: the contact is in `lms_cohort_members` for a cohort that has the course in `lms_cohort_courses`. It is not `contacts.home_org_id` and not `contacts.organization_id`.

`browseCatalogue` (`server/vendor/kcc-lms/src/services/catalogue.ts`) is deliberately not entitlement-gated. It lists published courses so someone can see the offer before they are enrolled. Lesson bodies stay behind entitlement. Staff `GET /api/lms/courses` lists every course. Cohorts are not tied to organizations.

Pricing is the host’s self-enroll path. The first time a course is marked paid, `PUT /api/lms/courses/:id/pricing` creates a cohort named `{course title} — Self-Enrolled`, releases the course to it, and stores that cohort on `lms_course_pricing`. Checkout and renewal then add the buyer’s contact to that cohort. That seat is a purchase, not a Home Org.

## Can org-scoped classes reuse this without a rewrite?

**The vendored module does not need a rewrite, and it should not get one.** Putting `organization_id` on courses, splitting slug uniqueness per org, and teaching catalogue, authoring, and entitlement about Home Org would be a change inside the pinned package. That is a rewrite. Do not do it.

**A host-side reuse is possible, and it is not a small config change.** It is also not this phase. The shape that avoids a vendor rewrite:

1. A host side table, course id → organization id (and maybe “KC global”). The vendor course row stays as it is. Slugs stay globally unique, so two orgs cannot both own `prayer-101` unless the host prefixes the slug.
2. One cohort per Home Org (created by host code, status `active`), not one cohort per member. Seats are `lms_cohort_members` rows whose contact ids are `contacts.home_org_id = that org`. When Home Org changes, the host moves the seat. Followers do not get a seat. Kingdom Direct (`home_org_id` null) does not.
3. Release the org’s courses only to that cohort (`releaseCourse` / `lms_cohort_courses`). Staff `/api/lms` can still see every course.
4. New portal routes for an org admin that check the side table, then call the existing create, edit, and publish functions as `admin`. Do not point org admins at `/api/lms` as it stands: that role sees and can change every course.
5. Learner routes stay `/api/portal/lms`, but catalogue and “my courses” for an org class have to be filtered with the side table before or after the existing calls. `browseCatalogue` will keep advertising every published course until the host stops sending org courses through it, or filters them out. Publishing an org course without that filter puts it on the public catalogue.
6. Progress, quizzes, submissions, and certificates stay the tables they are. A feed badge later would read `lms_certificates`. It would not add a second progress table.

What that costs: the side table and its migration, a job or write-path that keeps cohort seats aligned with Home Org (assignment, import, signup, and a later sponsor change), org-admin screens that are not the staff Learning console, and a catalogue filter so an org course is not offered to every member. Paid self-enroll (`{title} — Self-Enrolled`) must not be reused as the Home Org cohort, or a purchase and a sponsorship would share one roster.

### Risks

- A missed catalogue filter publishes an org’s lessons to every member who can open Learning.
- Forgetting to drop a seat when Home Org changes leaves the old org’s lessons available. Forgetting to add one hides the new org’s class.
- Global slugs collide if two orgs use the same title and the host does not prefix.
- Staff `admin` context can already edit any course. An org route that calls the same functions without the side-table check can edit another org’s course.
- Followers, if added to the cohort by mistake, get the lessons. Follow is not enrollment.
- The 1 GB video upload and the certificate issuer are staff/host behavior. Giving them to org admins without a size and quota check is a storage and cost risk.
- Vendor upgrades assume the package schema. A column added inside `server/vendor/kcc-lms` will fight the next pin. The side table will not.

**Answer:** org-scoped classes can reuse the current LMS without rewriting the vendor. The full shape is one cohort per Home Org, seat sync, org authoring, and a host gate in front of the existing calls. That full project is not a setting. Round 9 built only the access check: a host table and host routes that refuse enroll and open. It did not build the cohort, the seat sync, or org authoring.

## What Phase C did

Phase C did not change `server/vendor/kcc-lms` and did not add the host-gate.

The small check that shipped is `org_posts.members_only` on a class post (default 0). When it is 1 and the post belongs to an org, the member feed shows that class to Home Org members only. Followers do not see it and cannot mark progress on it. Kingdom Connections classes ignore the flag. It does not touch cohorts, seats, or the catalogue.

LMS course progress is still read only by the existing learner routes. `GET /api/portal/lms/courses` (what `/portal/learning` already lists) is the enrolled-course view, including percent complete. The feed and My learning do not call `myCourses()`. That function, through `server/src/lms/runtime.js`, boots a second MySQL pool. A class post is not an enrollment, so its Started / Completed state lives in `org_post_progress` instead.

## What Round 9 did (2.9.6)

The vendor package was not edited. No `organization_id` was added to a vendor table. `loadRuntime()` is still not called from the feed.

The check that shipped is host table `lms_org_course_access` (`organization_id`, `course_id`). An org admin marks a course from Organization → Settings (`/api/portal/org/lms-access`). KC staff do the same from Posts → Learning (`/api/partners/lms-access`). A course with at least one row is org-only. Home Org members of a listed org, and KC staff, can enroll and open it. Anyone else gets `This course is only for Home Org members of <Org name>.` KC staff means a session role `admin` or `manager`, or permission `lms.read`, `lms.write`, `partners.read`, or `partners.write`. View-as is not staff. Flag off, or the table missing, allows every existing path.

Enforcement runs in the host routes before the vendor call and before a charge:

- Portal course, lesson, quiz, progress, submissions, and certificate routes call `assertSlug`, `assertLesson`, or `assertQuiz`.
- Portal catalogue, my courses, and the transcript drop org-only rows the person cannot take. A transcript does not list those titles.
- Public `/api/lms-checkout/courses` omits every org-only course. Public course detail returns 403 when any access row exists, including for a member. Members use the portal.
- Card signup, saved-card signup, and the ACH completion check the contact before the charge. An unknown email on the intent step is treated as public and is refused when the course is org-only.
- Staff `POST /api/lms/cohorts/:id/members` refuses a contact whose Home Org is not on the list for an org-only course on that cohort. A KC staff contact is allowed.

What did not ship, and what it would take:

1. The side table shipped, as an access list. It does not create cohorts.
2. One cohort per Home Org, and a write-path that moves `lms_cohort_members` when Home Org changes (assignment, import, signup, and a later sponsor change). Followers stay off that roster. Kingdom Direct stays off it. Do not reuse the paid `{title} — Self-Enrolled` cohort.
3. Releasing the org’s courses only to that cohort (`lms_cohort_courses`). Today an org-only course can still sit on any cohort the staff release it to. The host blocks the person at enroll and open. It does not rewrite the release.
4. Org-admin authoring that calls the existing create, edit, and publish functions after the side-table check. Do not send org admins to `/api/lms`. That role can change every course. This was not built.
5. The catalogue filter shipped on the host responses listed above. `browseCatalogue` inside the vendor still returns every published course. The host drops org-only rows afterward, so a page can be short and the vendor total can still count hidden rows.
6. Progress, quizzes, submissions, and certificates stay the tables they are. No second progress table was added.

Until steps 2–4 are built, marking a course org-only limits who can enroll and open it. It does not give the org a cohort, a roster that follows Home Org, or a way to author the course.
