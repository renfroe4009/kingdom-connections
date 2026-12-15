/**
 * Round 9: reports, in-dashboard notifications, Submit-to-KC, LMS org-only check.
 * No database and no dotenv. Run: node tests/org-feed-phase-d.test.js
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');

const ROOT = path.resolve(__dirname, '..', '..');
const PEOPLE = {
  5: { contact_name: 'Ada Member', user_name: 'Ada User', email: 'ada@example.com', phone: '555-0100', home_org_id: 10 },
  6: { contact_name: 'Bea Hope', user_name: 'Bea User', email: 'bea@example.com', phone: '555-0200', home_org_id: 20 },
  7: { contact_name: 'Sam Follower', user_name: 'Sam User', email: 'secret@example.com', phone: '999-0000', home_org_id: 99 },
  8: { contact_name: 'Hope Admin', user_name: 'Hope User', email: 'hope-admin@example.com', phone: '555-0800', home_org_id: 20 },
  9: { contact_name: 'Pat Admin', user_name: 'Pat User', email: 'pat@example.com', phone: '555-0900', home_org_id: 10 },
};
const ORG_ADMINS = { 10: [9], 20: [8] };
const KC_STAFF = [1];
const ROUND9_TABLES = ['content_reports', 'dashboard_notifications', 'org_library_submissions', 'lms_org_course_access'];

const state = {
  user: null,
  access: null,
  actor: null,
  posts: [],
  follows: [],
  partners: [],
  comments: [],
  prayers: [],
  reports: [],
  notifications: [],
  submissions: [],
  progress: [],
  badges: [],
  rsvps: [],
  settings: {},
  lmsAccess: [],
  lmsCourses: [],
  homes: {},
  staffContacts: new Set(),
  activities: [],
  queries: [],
  tables: false,
  missingLms: false,
  nextId: 100,
};

function reset() {
  state.user = null;
  state.access = null;
  state.actor = null;
  state.posts = [];
  state.follows = [];
  state.partners = [
    { organization_id: 10, is_public: 1, status: 'active', slug: 'grace', name: 'Grace' },
    { organization_id: 20, is_public: 1, status: 'active', slug: 'hope', name: 'Hope' },
  ];
  state.comments = [];
  state.prayers = [];
  state.reports = [];
  state.notifications = [];
  state.submissions = [];
  state.progress = [];
  state.badges = [];
  state.rsvps = [];
  state.settings = {};
  state.lmsAccess = [];
  state.lmsCourses = [{ id: 'course-grace', title: 'Grace course', slug: 'grace-course', status: 'published' }];
  state.homes = { 1005: 10, 1006: 20, 1007: 99 };
  state.staffContacts = new Set();
  state.activities = [];
  state.queries = [];
  state.tables = false;
  state.missingLms = false;
  state.nextId = 100;
  delete process.env.HOME_ORG_ENABLED;
}

function norm(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

function orgName(id) {
  if (Number(id) === 10) return 'Grace';
  if (Number(id) === 20) return 'Hope';
  return null;
}

function person(userId) {
  return PEOPLE[Number(userId)] || {
    contact_name: 'Member', user_name: 'Member', email: null, phone: null, home_org_id: null,
  };
}

function findPost(id) {
  return state.posts.find((row) => Number(row.id) === Number(id)) || null;
}

function findComment(id) {
  return state.comments.find((row) => Number(row.id) === Number(id)) || null;
}

function findPrayer(id) {
  return state.prayers.find((row) => Number(row.id) === Number(id)) || null;
}

function findReport(id) {
  return state.reports.find((row) => Number(row.id) === Number(id)) || null;
}

function withCredit(row) {
  if (!row) return row;
  if (row.credit_org_name || row.credit_organization_id == null) return row;
  return { ...row, credit_org_name: orgName(row.credit_organization_id) };
}

function commentView(row) {
  const post = findPost(row.post_id);
  return {
    ...row,
    post_title: post ? post.title : null,
    post_scope: post ? post.scope : null,
    post_created_by: post ? post.created_by : null,
    organization_name: row.organization_id == null ? 'Kingdom Connections' : orgName(row.organization_id),
  };
}

function reportView(row) {
  const who = person(row.reporter_user_id);
  let title = null;
  let text = '';
  if (row.item_type === 'post') {
    const post = findPost(row.item_id);
    title = post ? post.title : null;
    text = post ? post.body : '';
  } else if (row.item_type === 'comment') {
    const comment = findComment(row.item_id);
    const post = comment ? findPost(comment.post_id) : null;
    title = post ? post.title : null;
    text = comment ? comment.body : '';
  } else {
    const prayer = findPrayer(row.item_id);
    title = 'Prayer request';
    text = prayer ? prayer.body : '';
  }
  const openCount = state.reports.filter((item) => (
    item.item_type === row.item_type && Number(item.item_id) === Number(row.item_id) && item.status === 'open'
  )).length;
  return {
    ...row,
    organization_name: row.organization_id == null ? null : orgName(row.organization_id),
    contact_name: who.contact_name,
    user_name: who.user_name,
    reporter_email: who.email,
    reporter_phone: who.phone,
    reporter_home_org_id: who.home_org_id,
    item_title: title,
    item_text: text,
    open_count: openCount,
  };
}

function userParams(params) {
  return Object.keys(params || {})
    .filter((key) => /^user\d+$/.test(key))
    .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)))
    .map((key) => Number(params[key]));
}

function pushNote(userId, params) {
  const id = state.nextId++;
  state.notifications.push({
    id,
    user_id: Number(userId),
    kind: params.kind,
    title: params.title,
    body: params.body || null,
    link_path: params.linkPath || null,
    entity_type: params.entityType || null,
    entity_id: params.entityId == null ? null : Number(params.entityId),
    dedupe_key: params.dedupeKey || null,
    read_at: null,
    created_at: '2026-12-14 18:00:00',
  });
  return id;
}

async function mockQuery(sql, params) {
  const s = norm(sql);
  const p = params && !Array.isArray(params) ? params : {};
  state.queries.push(s);
  if (state.missingLms && /lms-(course-|access-list|access-grant|access-revoke|lesson-|quiz-|cohort-|org-access|org-only-ids)/.test(s)) {
    const err = new Error("Table 'railway.lms_courses' doesn't exist");
    err.code = 'ER_NO_SUCH_TABLE';
    err.errno = 1146;
    throw err;
  }
  if (s.includes('round9-tables')) {
    return [state.tables ? ROUND9_TABLES.map((name) => ({ name })) : []];
  }
  if (s.includes('information_schema') && (s.includes('home_org_id') || s.includes('is_public'))) return [[{ ok: 1 }]];
  if (s.includes('information_schema')) return [[]];
  if (s.includes('FROM settings')) return [[]];
  if (s.includes('org-portal-access')) return [state.access ? [state.access] : []];
  if (s.includes('feed-actor')) return [state.actor ? [state.actor] : []];
  if (s.includes('member-follow-ids')) {
    const rows = state.follows.filter((row) => Number(row.contact_id) === Number(p.contactId));
    return [rows.map((row) => ({ organization_id: row.organization_id }))];
  }
  if (s.includes('feed-author') || s.includes('report-reporter')) {
    const who = person(p.id);
    return [[{ ...who }]];
  }
  if (s.includes('org-admin-users')) {
    const ids = ORG_ADMINS[Number(p.orgId)] || [];
    return [ids.map((id) => ({ id }))];
  }
  if (s.includes('kc-staff-users')) return [KC_STAFF.map((id) => ({ id }))];
  if (s.includes('org-moderation') && !s.includes('upsert')) {
    const row = state.settings[Number(p.id)];
    return [row ? [row] : []];
  }
  if (s.includes('kc-moderation') && !s.includes('upsert')) return [[]];
  if (s.includes('member-feed') || s.includes('org-post-list') || s.includes('staff-posts')) {
    return [state.posts.map(withCredit)];
  }
  if (s.includes('report-comment') || s.includes('comment-by-id') || s.includes('queue-comment') || s.includes('comment-one')) {
    const row = findComment(p.id);
    return [row ? [commentView(row)] : []];
  }
  if (s.includes('report-prayer') || s.includes('queue-prayer')) {
    const row = findPrayer(p.id);
    return [row ? [{ ...row, organization_name: orgName(row.organization_id) }] : []];
  }
  if (s.includes('queue-post')) {
    const row = findPost(p.id);
    return [row ? [{ ...withCredit(row), author_name: person(row.created_by).contact_name, organization_name: orgName(row.organization_id) }] : []];
  }
  if (s.includes('WHERE p.id = :id')) {
    const row = findPost(p.id);
    return [row ? [withCredit(row)] : []];
  }
  if (s.includes('report-open-one')) {
    const open = state.reports.find((row) => (
      Number(row.reporter_user_id) === Number(p.userId)
      && row.item_type === p.itemType
      && Number(row.item_id) === Number(p.itemId)
      && row.status === 'open'
    ));
    return [open ? [{ id: open.id }] : []];
  }
  if (s.includes('report-one')) {
    const row = findReport(p.id);
    return [row ? [row] : []];
  }
  if (s.includes('report-list-count')) {
    const rows = state.reports.filter((row) => row.status === 'open' && (p.orgId == null || Number(row.organization_id) === Number(p.orgId)));
    return [[{ n: rows.length }]];
  }
  if (s.includes('report-list')) {
    let rows = state.reports.filter((row) => row.status === 'open');
    if (s.includes('r.organization_id = :orgId')) rows = rows.filter((row) => Number(row.organization_id) === Number(p.orgId));
    return [rows.map(reportView)];
  }
  if (s.includes('report-open-count')) {
    const n = state.reports.filter((row) => Number(row.organization_id) === Number(p.orgId) && row.status === 'open').length;
    return [[{ n }]];
  }
  if (s.includes('org-queue-count')) return [[{ n: 0 }]];
  if (s.includes('org-queue-page')) return [[]];
  if (s.includes('notif-open-dedupe')) {
    const existing = state.notifications
      .filter((row) => Number(row.user_id) === Number(p.userId) && row.dedupe_key === p.dedupeKey && row.read_at == null)
      .sort((a, b) => b.id - a.id)[0];
    return [existing ? [{ id: existing.id }] : []];
  }
  if (s.includes('notif-unread')) {
    const n = state.notifications.filter((row) => Number(row.user_id) === Number(p.userId) && row.read_at == null).length;
    return [[{ n }]];
  }
  if (s.includes('notif-page')) {
    let rows = state.notifications.filter((row) => Number(row.user_id) === Number(p.userId));
    if (p.cursorId) rows = rows.filter((row) => Number(row.id) < Number(p.cursorId));
    rows.sort((a, b) => b.id - a.id);
    return [rows];
  }
  if (s.includes('library-one')) {
    const row = state.submissions.find((item) => Number(item.id) === Number(p.id));
    return [row ? [{ ...row, organization_name: orgName(row.organization_id) }] : []];
  }
  if (s.includes('library-open')) {
    const matches = state.submissions
      .filter((row) => Number(row.source_post_id) === Number(p.postId) && (row.status === 'pending' || row.status === 'approved'))
      .sort((a, b) => b.id - a.id);
    return [matches[0] ? [{ id: matches[0].id, status: matches[0].status }] : []];
  }
  if (s.includes('library-count')) {
    const n = state.submissions.filter((row) => row.status === p.status).length;
    return [[{ n }]];
  }
  if (s.includes('library-list')) {
    const rows = state.submissions
      .filter((row) => row.status === p.status)
      .map((row) => ({ ...row, organization_name: orgName(row.organization_id) }));
    return [rows];
  }
  if (s.includes('library-latest')) {
    const ids = Object.keys(p).filter((key) => /^post\d+$/.test(key)).map((key) => Number(p[key]));
    const rows = [];
    ids.forEach((id) => {
      const matches = state.submissions.filter((row) => Number(row.source_post_id) === id);
      if (!matches.length) return;
      const latest = matches.reduce((best, row) => (row.id > best.id ? row : best));
      rows.push({
        source_post_id: id,
        id: latest.id,
        status: latest.status,
        review_note: latest.review_note,
        kc_post_id: latest.kc_post_id,
      });
    });
    return [rows];
  }
  if (s.includes('progress-one')) {
    const row = state.progress.find((item) => Number(item.post_id) === Number(p.postId) && Number(item.user_id) === Number(p.userId));
    return [row ? [row] : []];
  }
  if (s.includes('progress-count')) {
    const n = state.progress.filter((item) => {
      const post = findPost(item.post_id);
      return Number(item.user_id) === Number(p.userId) && item.status === 'completed' && post && post.post_type === 'class';
    }).length;
    return [[{ n }]];
  }
  if (s.includes('learning-badges')) {
    return [state.badges.filter((item) => Number(item.user_id) === Number(p.userId))];
  }
  if (s.includes('rsvp-counts')) {
    const ids = Object.keys(p).filter((key) => /^post\d+$/.test(key)).map((key) => Number(p[key]));
    const grouped = ids.map((id) => {
      const rows = state.rsvps.filter((item) => Number(item.post_id) === id);
      const mine = rows.find((item) => Number(item.user_id) === Number(p.userId));
      return {
        post_id: id,
        yes_count: rows.filter((item) => item.response === 'yes').length,
        maybe_count: rows.filter((item) => item.response === 'maybe').length,
        no_count: rows.filter((item) => item.response === 'no').length,
        mine: mine ? mine.response : null,
      };
    });
    return [grouped];
  }
  if (s.includes('lms-org-access')) {
    const ids = Object.keys(p).filter((key) => /^course\d+$/.test(key)).map((key) => String(p[key]));
    return [state.lmsAccess.filter((row) => ids.includes(String(row.course_id)))];
  }
  if (s.includes('lms-home-org')) {
    const home = state.homes[Number(p.id)];
    return [home == null ? [] : [{ home_org_id: home }]];
  }
  if (s.includes('lms-contact-staff')) {
    return [state.staffContacts.has(Number(p.contactId)) ? [{ id: 1 }] : []];
  }
  if (s.includes('lms-org-only-ids')) {
    return [[...new Set(state.lmsAccess.map((row) => row.course_id))].map((course_id) => ({ course_id }))];
  }
  if (s.includes('lms-course-slug')) {
    const course = state.lmsCourses.find((row) => row.slug === p.slug);
    return [course ? [{ id: course.id }] : []];
  }
  if (s.includes('lms-lesson-course')) return [[{ course_id: 'course-grace' }]];
  if (s.includes('lms-quiz-course')) return [[{ course_id: 'course-grace' }]];
  if (s.includes('lms-cohort-courses')) return [[{ course_id: 'course-grace' }]];
  if (s.includes('lms-access-list')) {
    return [state.lmsAccess.filter((row) => Number(row.organization_id) === Number(p.orgId)).map((row) => ({
      course_id: row.course_id,
      created_at: '2026-12-14 18:00:00',
      title: 'Grace course',
      slug: 'grace-course',
    }))];
  }
  if (s.includes('lms-course-picker')) return [state.lmsCourses];
  if (s.includes('lms-course-one')) {
    const course = state.lmsCourses.find((row) => row.id === p.id);
    return [course ? [{ id: course.id, title: course.title }] : []];
  }
  if (s.includes('org-follower-count')) return [[{ n: 0 }]];
  if (s.startsWith('SELECT COUNT') && s.includes('FROM org_posts')) {
    const orgId = p.orgId == null ? null : Number(p.orgId);
    const total = state.posts.filter((row) => {
      if (orgId != null && Number(row.organization_id) !== orgId) return false;
      if (s.includes("scope = 'org'") && row.scope !== 'org') return false;
      return true;
    }).length;
    return [[{ total }]];
  }
  if (s.startsWith('SELECT COUNT')) return [[{ total: 0 }]];
  if (s.includes('report-insert')) {
    const id = state.nextId++;
    state.reports.push({
      id,
      item_type: p.itemType,
      item_id: Number(p.itemId),
      organization_id: p.organizationId == null ? null : Number(p.organizationId),
      reporter_user_id: Number(p.userId),
      reason: p.reason,
      note: p.note || null,
      status: 'open',
      open_slot: 1,
      created_at: '2026-12-14 18:00:00',
    });
    return [{ insertId: id }];
  }
  if (s.includes('library-post-insert')) {
    const id = state.nextId++;
    state.posts.push({
      id,
      organization_id: null,
      scope: 'global',
      post_type: p.postType,
      title: p.title,
      body: p.body,
      link_url: p.linkUrl || null,
      image_url: p.imageUrl || null,
      event_starts_at: p.eventStartsAt || null,
      event_ends_at: p.eventEndsAt || null,
      event_location: p.eventLocation || null,
      members_only: 0,
      org_status: 'published',
      kc_hidden: 0,
      moderation_status: null,
      published_at: '2026-12-14 18:05:00',
      created_by: Number(p.userId),
      credit_organization_id: Number(p.creditOrganizationId),
      credit_org_name: orgName(p.creditOrganizationId),
      organization_name: null,
      is_public: 1,
      partner_status: 'active',
    });
    return [{ insertId: id }];
  }
  if (s.includes('org-post-insert')) {
    const id = state.nextId++;
    state.posts.push({
      id,
      organization_id: p.organizationId == null ? null : Number(p.organizationId),
      scope: p.scope,
      post_type: p.postType,
      title: p.title,
      body: p.body,
      link_url: p.linkUrl || null,
      org_status: 'published',
      kc_hidden: 0,
      moderation_status: p.moderationStatus || null,
      published_at: '2026-12-14 18:00:00',
      organization_name: orgName(p.organizationId) || 'Kingdom Connections',
      is_public: 1,
      partner_status: 'active',
      created_by: Number(p.userId),
      event_starts_at: p.eventStartsAt || null,
    });
    return [{ insertId: id }];
  }
  if (s.includes('library-insert')) {
    const id = state.nextId++;
    state.submissions.push({
      id,
      organization_id: Number(p.organizationId),
      source_post_id: Number(p.postId),
      submitted_by: Number(p.userId),
      post_type: p.postType,
      title: p.title,
      body: p.body,
      link_url: p.linkUrl || null,
      image_url: p.imageUrl || null,
      event_starts_at: p.eventStartsAt || null,
      event_ends_at: p.eventEndsAt || null,
      event_location: p.eventLocation || null,
      status: 'pending',
      review_note: null,
      kc_post_id: null,
      created_at: '2026-12-14 18:00:00',
      reviewed_at: null,
    });
    return [{ insertId: id }];
  }
  if (s.includes('comment-insert')) {
    const id = state.nextId++;
    state.comments.push({
      id,
      post_id: Number(p.postId),
      organization_id: p.organizationId == null ? null : Number(p.organizationId),
      user_id: Number(p.userId),
      author_name: p.authorName,
      body: p.body,
      status: p.status,
      kc_hidden: 0,
      review_note: null,
      created_at: '2026-12-14 18:00:00',
    });
    return [{ insertId: id }];
  }
  if (s.includes('prayer-insert')) {
    const id = state.nextId++;
    state.prayers.push({
      id,
      organization_id: Number(p.organizationId),
      user_id: Number(p.userId),
      author_name: p.authorName,
      body: p.body,
      visibility: p.visibility,
      status: p.status,
      kc_hidden: 0,
      review_note: null,
      created_at: '2026-12-14 18:00:00',
    });
    return [{ insertId: id }];
  }
  if (s.includes('dashboard-notification')) {
    const ids = userParams(p);
    ids.forEach((userId) => pushNote(userId, p));
    return [{ insertId: state.nextId }];
  }
  if (s.includes('badge-insert')) {
    const existing = state.badges.find((item) => Number(item.user_id) === Number(p.userId) && item.badge_key === p.badgeKey);
    if (existing) return [{ affectedRows: 0 }];
    state.badges.push({
      id: state.nextId++,
      user_id: Number(p.userId),
      badge_key: p.badgeKey,
      organization_id: p.organizationId,
      label: p.label,
      earned_at: '2026-06-01 15:00:00',
    });
    return [{ affectedRows: 1 }];
  }
  if (s.includes('progress-upsert')) {
    const existing = state.progress.find((item) => Number(item.post_id) === Number(p.postId) && Number(item.user_id) === Number(p.userId));
    if (existing) {
      existing.status = p.status;
      existing.completed_at = p.completedAt;
    } else {
      state.progress.push({
        post_id: Number(p.postId),
        user_id: Number(p.userId),
        status: p.status,
        started_at: p.startedAt,
        completed_at: p.completedAt,
      });
    }
    return [{ affectedRows: 1 }];
  }
  if (s.includes('rsvp-upsert')) {
    const existing = state.rsvps.find((item) => Number(item.post_id) === Number(p.postId) && Number(item.user_id) === Number(p.userId));
    if (existing) existing.response = p.response;
    else state.rsvps.push({ post_id: Number(p.postId), user_id: Number(p.userId), response: p.response });
    return [{ affectedRows: 1 }];
  }
  if (s.includes('rsvp-clear')) {
    state.rsvps = state.rsvps.filter((item) => !(Number(item.post_id) === Number(p.postId) && Number(item.user_id) === Number(p.userId)));
    return [{ affectedRows: 1 }];
  }
  if (s.includes('lms-access-grant')) {
    const existing = state.lmsAccess.find((row) => Number(row.organization_id) === Number(p.orgId) && row.course_id === p.courseId);
    if (!existing) {
      state.lmsAccess.push({ organization_id: Number(p.orgId), course_id: p.courseId, name: orgName(p.orgId) || 'Grace' });
    }
    return [{ affectedRows: 1 }];
  }
  if (s.includes('report-close')) {
    const row = findReport(p.id);
    if (row && row.status === 'open') {
      row.status = p.status;
      row.open_slot = null;
      row.action_taken = p.action;
    }
    return [{ affectedRows: row ? 1 : 0 }];
  }
  if (s.includes('report-action-siblings')) {
    state.reports.forEach((row) => {
      if (row.item_type === p.itemType && Number(row.item_id) === Number(p.itemId) && row.status === 'open') {
        row.status = 'actioned';
        row.open_slot = null;
        row.action_taken = p.action;
      }
    });
    return [{ affectedRows: 1 }];
  }
  if (s.includes('report-org-hide-post')) {
    const post = state.posts.find((row) => Number(row.id) === Number(p.id) && Number(row.organization_id) === Number(p.orgId) && row.scope === 'org');
    if (post) post.org_status = 'unpublished';
    return [{ affectedRows: post ? 1 : 0 }];
  }
  if (s.includes('report-org-hide-comment')) {
    const comment = findComment(p.id);
    if (comment && Number(comment.organization_id) === Number(p.orgId)) comment.status = 'rejected';
    return [{ affectedRows: 1 }];
  }
  if (s.includes('report-org-hide-prayer')) {
    const prayer = findPrayer(p.id);
    if (prayer && Number(prayer.organization_id) === Number(p.orgId)) prayer.status = 'rejected';
    return [{ affectedRows: 1 }];
  }
  if (s.includes('org-post-hide')) {
    const post = findPost(p.id);
    if (post) post.kc_hidden = Number(p.hidden);
    return [{ affectedRows: post ? 1 : 0 }];
  }
  if (s.includes('comment-hide')) {
    const comment = findComment(p.id);
    if (comment) comment.kc_hidden = Number(p.hidden);
    return [{ affectedRows: comment ? 1 : 0 }];
  }
  if (s.includes('queue-comment-review')) {
    const comment = findComment(p.id);
    if (comment && comment.status === 'pending') {
      comment.status = p.status;
      comment.review_note = p.note;
    }
    return [{ affectedRows: 1 }];
  }
  if (s.includes('queue-prayer-review')) {
    const prayer = findPrayer(p.id);
    if (prayer && prayer.status === 'pending') {
      prayer.status = p.status;
      prayer.review_note = p.note;
    }
    return [{ affectedRows: 1 }];
  }
  if (s.includes('queue-post-review')) {
    const post = findPost(p.id);
    if (post && post.moderation_status === 'pending') {
      post.moderation_status = p.moderationStatus;
      post.moderation_note = p.note;
      post.org_status = p.orgStatus;
    }
    return [{ affectedRows: 1 }];
  }
  if (s.includes('library-review')) {
    const row = state.submissions.find((item) => Number(item.id) === Number(p.id) && item.status === 'pending');
    if (row && s.includes("status = 'approved'")) {
      row.status = 'approved';
      row.review_note = null;
      row.kc_post_id = Number(p.kcPostId);
      row.title = p.title;
      row.body = p.body;
      row.link_url = p.linkUrl || null;
    } else if (row) {
      row.status = 'rejected';
      row.review_note = p.note;
    }
    return [{ affectedRows: row ? 1 : 0 }];
  }
  if (s.includes('notif-bump')) {
    const row = state.notifications.find((item) => Number(item.id) === Number(p.id) && Number(item.user_id) === Number(p.userId) && item.read_at == null);
    if (row) {
      row.title = p.title;
      row.body = p.body;
      row.link_path = p.linkPath;
      row.created_at = '2026-12-14 19:00:00';
    }
    return [{ affectedRows: row ? 1 : 0 }];
  }
  if (s.includes('notif-read-all')) {
    state.notifications.forEach((row) => {
      if (Number(row.user_id) === Number(p.userId) && row.read_at == null) row.read_at = '2026-12-14 20:00:00';
    });
    return [{ affectedRows: 1 }];
  }
  if (s.includes('notif-read')) {
    const row = state.notifications.find((item) => Number(item.id) === Number(p.id) && Number(item.user_id) === Number(p.userId) && item.read_at == null);
    if (row) row.read_at = '2026-12-14 20:00:00';
    return [{ affectedRows: row ? 1 : 0 }];
  }
  if (s.includes('lms-access-revoke')) {
    state.lmsAccess = state.lmsAccess.filter((row) => !(Number(row.organization_id) === Number(p.orgId) && row.course_id === p.courseId));
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith('SELECT')) return [[]];
  if (s.startsWith('INSERT')) return [{ insertId: state.nextId++ }];
  if (s.startsWith('DELETE')) return [{ affectedRows: 1 }];
  return [{ affectedRows: 1 }];
}

function mockModule(id, exports) {
  const resolved = require.resolve(id);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

const serverSrc = path.resolve(__dirname, '..', 'src');
mockModule(path.join(serverSrc, 'db.js'), { db: { query: mockQuery } });
mockModule(path.join(serverSrc, 'services', 'activity.js'), {
  logActivity: async (entry) => { state.activities.push(entry); },
});
mockModule(path.join(serverSrc, 'middleware', 'auth.js'), {
  requireAuth: (req, _res, next) => {
    if (!state.user) return _res.status(401).json({ error: 'Unauthenticated' });
    req.user = state.user;
    next();
  },
  requirePermission: (perm) => (req, res, next) => {
    if (req.user?.roles?.includes('admin')) return next();
    if (req.user?.permissions?.includes(perm)) return next();
    return res.status(403).json({ error: 'Forbidden' });
  },
});

const homeOrg = require(path.join(serverSrc, 'services', 'homeOrg.js'));
const round9 = require(path.join(serverSrc, 'services', 'orgRound9.js'));
const feed = require(path.join(serverSrc, 'services', 'orgFeed.js'));
const lmsAccess = require(path.join(serverSrc, 'services', 'lmsOrgAccess.js'));
const orgFeedRoutes = require(path.join(serverSrc, 'routes', 'orgFeed.js'));

const app = express();
app.use(express.json());
app.use('/api/partners', orgFeedRoutes.staffRouter);
app.use('/api/portal', orgFeedRoutes.portalRouter);
app.use((err, _req, res, _next) => {
  if (err?.issues) return res.status(400).json({ error: 'Validation failed', issues: err.issues });
  res.status(err.status || 500).json({ error: err.message });
});

const results = [];
async function test(name, fn) {
  reset();
  homeOrg.resetHomeOrgCache();
  round9.resetRound9Cache();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`  FAIL  ${name}\n        ${err.message}`);
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assert failed'); }
function assertEq(actual, expected, msg) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${msg || 'assertEq'}: expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`);
  }
}
function assertStatus(res, code, msg) {
  if (res.status !== code) {
    throw new Error(`${msg}: expected ${code} got ${res.status} ${JSON.stringify(res.body)}`);
  }
}

function schemaColumns(schemaSql, table) {
  const match = schemaSql.match(new RegExp(`CREATE TABLE \`${table}\` \\(([\\s\\S]*?)\\n\\) ENGINE`));
  if (!match) throw new Error(`schema is missing ${table}`);
  const columns = new Set();
  for (const line of match[1].split('\n')) {
    const col = line.match(/^\s*`([a-zA-Z0-9_]+)`/);
    if (col) columns.add(col[1]);
  }
  if (!columns.size) throw new Error(`schema parsed no columns for ${table}`);
  return columns;
}

function enableTables() {
  process.env.HOME_ORG_ENABLED = '1';
  state.tables = true;
  homeOrg.resetHomeOrgCache();
  round9.resetRound9Cache();
}

function seeAs(userId, homeOrgId) {
  state.user = { id: userId, roles: ['portal'], permissions: [], contact_id: 1000 + Number(userId) };
  state.access = null;
  state.actor = {
    contact_id: 1000 + Number(userId),
    home_org_id: homeOrgId,
    home_name: orgName(homeOrgId) || 'Other',
    home_slug: 'org',
  };
}

function staff() {
  state.user = { id: 1, roles: ['admin'], permissions: ['partners.read', 'partners.write'] };
  state.access = null;
}

function linkOrg(role, orgId = 10) {
  state.access = {
    user_id: state.user.id,
    contact_id: state.actor ? state.actor.contact_id : 50,
    organization_id: orgId,
    partner_organization_id: orgId,
    primary_contact_id: 1,
    card_editor_contact_id: null,
    org_role: role,
  };
}

function addPost(fields) {
  const row = {
    id: fields.id || state.nextId++,
    organization_id: Object.prototype.hasOwnProperty.call(fields, 'organization_id') ? fields.organization_id : 10,
    scope: fields.scope || 'org',
    post_type: fields.post_type || 'announcement',
    title: fields.title || 'Update',
    body: fields.body || 'Body',
    org_status: fields.org_status || 'published',
    kc_hidden: fields.kc_hidden || 0,
    moderation_status: fields.moderation_status || null,
    published_at: fields.published_at || '2026-12-14 18:00:00',
    organization_name: fields.organization_name || (fields.scope === 'global' ? 'Kingdom Connections' : orgName(fields.organization_id == null ? 10 : fields.organization_id)),
    is_public: 1,
    partner_status: 'active',
    created_by: fields.created_by || 5,
    link_url: fields.link_url || null,
    image_url: fields.image_url || null,
    members_only: fields.members_only || 0,
    event_starts_at: fields.event_starts_at || null,
    event_ends_at: fields.event_ends_at || null,
    event_location: fields.event_location || null,
    credit_organization_id: fields.credit_organization_id || null,
    credit_org_name: fields.credit_org_name || null,
  };
  state.posts.push(row);
  return row;
}

function notes(userId, kind) {
  return state.notifications.filter((row) => Number(row.user_id) === Number(userId) && (!kind || row.kind === kind));
}

function actions() {
  return state.activities.map((row) => row.action);
}

(async () => {
  await test('schema, migration 007, and version include the round 9 tables', async () => {
    const schema = fs.readFileSync(path.join(ROOT, 'db', 'schema.sql'), 'utf8');
    const migration = fs.readFileSync(path.join(serverSrc, 'migrations', '007_org_feed_moderation.js'), 'utf8');
    const runner = fs.readFileSync(path.join(serverSrc, 'migrations', 'runner.js'), 'utf8');
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'client', 'package.json'), 'utf8'));
    assertEq(pkg.version, '2.10.3', 'client version');
    assert(runner.includes("require('./007_org_feed_moderation')"), 'runner loads 007');
    assert(schema.includes("'007_org_feed_moderation'"), 'schema seed names 007');
    assert(!/\bDROP\s+TABLE\b/i.test(migration) && !/\bDROP\s+COLUMN\b/i.test(migration), 'migration does not drop');
    assert(!/DELETE\s+FROM/i.test(migration), 'migration does not delete rows');
    assert(migration.includes('feature.home_org') || migration.includes('same guard as 001-006'), 'migration stays behind the home org flag');
    assert(migration.includes('credit_organization_id'), 'nullable credit column');
    ['idx_content_reports_item', 'idx_content_reports_org_status', 'idx_dashboard_notifications_user_read', 'idx_org_library_status_created', 'idx_org_library_org_created'].forEach((name) => {
      assert(schema.includes(name), `schema index ${name}`);
      assert(migration.includes(name), `migration index ${name}`);
    });
    const reports = schemaColumns(schema, 'content_reports');
    ['item_type', 'item_id', 'organization_id', 'reporter_user_id', 'reason', 'note', 'status', 'open_slot', 'created_at'].forEach((col) => {
      assert(reports.has(col), `content_reports.${col}`);
    });
    const notesCols = schemaColumns(schema, 'dashboard_notifications');
    ['user_id', 'read_at', 'id', 'kind', 'title', 'body', 'link_path', 'dedupe_key'].forEach((col) => {
      assert(notesCols.has(col), `dashboard_notifications.${col}`);
    });
    const libraryCols = schemaColumns(schema, 'org_library_submissions');
    ['organization_id', 'source_post_id', 'status', 'created_at', 'review_note', 'kc_post_id', 'submitted_by'].forEach((col) => {
      assert(libraryCols.has(col), `org_library_submissions.${col}`);
    });
    const accessCols = schemaColumns(schema, 'lms_org_course_access');
    assert(accessCols.has('organization_id') && accessCols.has('course_id'), 'lms access columns');
    assert(schemaColumns(schema, 'org_posts').has('credit_organization_id'), 'org_posts credit column');
    assert(schema.includes("'content_report'") && schema.includes("'library_submission'"), 'activity entity types');
    const activities = schema.match(/CREATE TABLE `activities` \([\s\S]*?\) ENGINE/);
    assert(activities && activities[0].includes("'content_report'") && activities[0].includes("'library_submission'"), 'activities enum');
    const notifySrc = fs.readFileSync(path.join(serverSrc, 'services', 'orgNotifications.js'), 'utf8');
    assert(!/nodemailer|twilio|sendMail|sendSms|web-push/i.test(notifySrc), 'notifications stay in-app');
    assert(!fs.readFileSync(path.join(serverSrc, 'routes', 'orgFeed.js'), 'utf8').includes("get('/reports'"), 'no sponsor-report path collision');
  });

  await test('a credited global post keeps the Kingdom Connections name and adds From org', async () => {
    const item = feed.shapeFeedItem({
      id: 3,
      scope: 'global',
      post_type: 'announcement',
      title: 'Shared',
      body: 'Hello',
      org_status: 'published',
      kc_hidden: 0,
      published_at: '2026-12-14 18:00:00',
      credit_org_name: 'Grace',
      organization_name: null,
    });
    assertEq(item.source.name, 'Kingdom Connections', 'source name');
    assertEq(item.source.kind, 'kingdom_connections', 'source kind');
    assertEq(item.source.credit, 'From Grace', 'credit label');
    assert(!Object.prototype.hasOwnProperty.call(item, 'open_count'), 'members do not see a report count');
  });

  await test('reports route to the org and to KC, and a hide is org-level', async () => {
    enableTables();
    const post = addPost({ id: 11, title: 'Grace news', body: 'Come Sunday', created_by: 9 });
    const globalPost = addPost({
      id: 12, title: 'KC news', body: 'For everyone', scope: 'global', organization_id: null, created_by: 1,
    });
    const comment = {
      id: 70, post_id: post.id, organization_id: 10, user_id: 6, body: 'See you there', status: 'published', kc_hidden: 0, created_at: '2026-12-14 18:00:00',
    };
    state.comments.push(comment);
    state.prayers.push({
      id: 80, organization_id: 10, user_id: 5, body: 'Pray for rain', visibility: 'org_feed', status: 'published', kc_hidden: 0,
    });

    seeAs(5, 10);
    const missingNote = await request(app).post('/api/portal/reports').send({ item_type: 'post', item_id: post.id, reason: 'other' });
    assertStatus(missingNote, 400, 'other needs a note');
    const created = await request(app).post('/api/portal/reports').send({
      item_type: 'post', item_id: post.id, reason: 'other', note: 'Please look',
    });
    assertStatus(created, 201, 'member report');
    assertEq(created.body.status, 'open', 'open');
    assert(actions().includes('report_created'), 'report_created');
    const again = await request(app).post('/api/portal/reports').send({ item_type: 'post', item_id: post.id, reason: 'spam' });
    assertStatus(again, 409, 'one open report');

    seeAs(6, 20);
    const hidden = await request(app).post('/api/portal/reports').send({ item_type: 'post', item_id: post.id, reason: 'spam' });
    assertStatus(hidden, 404, 'another org cannot see it');
    seeAs(7, 99);
    state.follows.push({ contact_id: 1007, organization_id: 10 });
    const follower = await request(app).post('/api/portal/reports').send({ item_type: 'post', item_id: post.id, reason: 'spam' });
    assertStatus(follower, 201, 'follower can report a post they see');

    seeAs(9, 10);
    linkOrg('admin', 10);
    const orgQueue = await request(app).get('/api/portal/org/queue?section=reports');
    assertStatus(orgQueue, 200, 'org reports');
    assertEq(orgQueue.body.total, 2, 'two open reports');
    const memberRow = orgQueue.body.rows.find((row) => row.reporter_name === 'Ada Member');
    const followerRow = orgQueue.body.rows.find((row) => row.reporter_name === 'Sam Follower');
    assertEq(memberRow.reporter_email, 'ada@example.com', 'home member email');
    assertEq(memberRow.reporter_phone, '555-0100', 'home member phone');
    assertEq(memberRow.open_count, 2, 'open count for moderators');
    assertEq(followerRow.reporter_kind, 'follower', 'follower kind');
    assert(!Object.prototype.hasOwnProperty.call(followerRow, 'reporter_email'), 'follower email hidden');
    assert(!Object.prototype.hasOwnProperty.call(followerRow, 'reporter_phone'), 'follower phone hidden');
    assert(!JSON.stringify(followerRow).includes('secret@example.com'), 'follower email value hidden');

    seeAs(8, 20);
    linkOrg('admin', 20);
    const otherQueue = await request(app).get('/api/portal/org/queue?section=reports');
    assertStatus(otherQueue, 200, 'other org queue');
    assertEq(otherQueue.body.total, 0, 'other org sees none');
    const otherDismiss = await request(app).post(`/api/portal/org/queue/report/${created.body.id}/dismiss`);
    assertStatus(otherDismiss, 404, 'other org cannot dismiss');

    staff();
    const staffQueue = await request(app).get('/api/partners/queue?section=reports');
    assertStatus(staffQueue, 200, 'staff reports');
    assert(staffQueue.body.rows.some((row) => row.id === created.body.id), 'staff sees the org report');

    seeAs(5, 10);
    const commentReport = await request(app).post('/api/portal/reports').send({ item_type: 'comment', item_id: comment.id, reason: 'spam' });
    assertStatus(commentReport, 201, 'comment report');
    const prayerReport = await request(app).post('/api/portal/reports').send({ item_type: 'prayer_request', item_id: 80, reason: 'spam' });
    assertStatus(prayerReport, 201, 'prayer report');
    seeAs(6, 20);
    const prayerOutsider = await request(app).post('/api/portal/reports').send({ item_type: 'prayer_request', item_id: 80, reason: 'spam' });
    assertStatus(prayerOutsider, 404, 'other org cannot report the prayer');

    seeAs(9, 10);
    linkOrg('admin', 10);
    const dismissed = await request(app).post(`/api/portal/org/queue/report/${follower.body.id}/dismiss`);
    assertStatus(dismissed, 200, 'dismiss');
    assert(actions().includes('report_dismissed'), 'report_dismissed');
    assertEq(findReport(follower.body.id).status, 'dismissed', 'that report closed');
    assertEq(findReport(created.body.id).status, 'open', 'the other report stays open');

    const hid = await request(app).post(`/api/portal/org/queue/report/${created.body.id}/hide`);
    assertStatus(hid, 200, 'org hide');
    assertEq(findPost(post.id).org_status, 'unpublished', 'org unpublish');
    assertEq(Number(findPost(post.id).kc_hidden), 0, 'org hide does not set kc_hidden');
    assertEq(findReport(created.body.id).status, 'actioned', 'open report actioned');
    assert(actions().includes('report_actioned'), 'report_actioned');
    assert(!actions().includes('org_post_hidden'), 'org hide is not a KC hide');

    seeAs(5, 10);
    const globalReport = await request(app).post('/api/portal/reports').send({ item_type: 'post', item_id: globalPost.id, reason: 'inappropriate' });
    assertStatus(globalReport, 201, 'global report');
    seeAs(9, 10);
    linkOrg('admin', 10);
    const afterGlobal = await request(app).get('/api/portal/org/queue?section=reports');
    assertEq(afterGlobal.body.rows.filter((row) => row.item_id === globalPost.id).length, 0, 'global report stays off the org queue');
    staff();
    const staffGlobal = await request(app).get('/api/partners/queue?section=reports');
    const globalRow = staffGlobal.body.rows.find((row) => row.id === globalReport.body.id);
    assert(globalRow, 'staff sees the global report');
    assertEq(globalRow.reporter_email, 'ada@example.com', 'staff sees reporter email');
    assert(!Object.prototype.hasOwnProperty.call(globalRow, 'reporter_phone'), 'global report has no phone');
    const staffHide = await request(app).post(`/api/partners/queue/report/${globalReport.body.id}/hide`);
    assertStatus(staffHide, 200, 'kc hide');
    assertEq(Number(findPost(globalPost.id).kc_hidden), 1, 'kc_hidden');
    assert(actions().includes('org_post_hidden'), 'kc hide logged');
    assert(actions().filter((action) => action === 'report_actioned').length >= 2, 'kc hide also logs report_actioned');

    seeAs(9, 10);
    linkOrg('admin', 10);
    const commentHide = await request(app).post(`/api/portal/org/queue/report/${commentReport.body.id}/hide`);
    assertStatus(commentHide, 200, 'hide comment');
    assertEq(findComment(comment.id).status, 'rejected', 'org hide rejects the comment');

    const orgNote = notes(9, 'content_report');
    const staffNote = notes(1, 'content_report');
    assert(orgNote.length >= 1, 'org admin notified');
    assert(staffNote.length >= 1, 'kc staff notified');
    assertEq(orgNote[0].link_path, '/portal/organization?tab=queue&section=reports', 'org report link');
    assertEq(staffNote[0].link_path, '/admin/fundraising/feed?tab=queue&section=reports', 'staff report link');
    assertEq(notes(5, 'content_report').length, 0, 'reporter is not notified');
    assert(state.queries.some((sql) => sql.includes('org-admin-users')), 'org admins looked up once per org report');
    assert(state.queries.some((sql) => sql.includes('kc-staff-users')), 'staff looked up for the report');
  });

  await test('view-as cannot report, mark notifications, or submit, and missing tables 404', async () => {
    enableTables();
    const post = addPost({ id: 11, title: 'Grace news', created_by: 9 });
    seeAs(5, 10);
    state.user.portal_view_as = true;
    const report = await request(app).post('/api/portal/reports').send({ item_type: 'post', item_id: post.id, reason: 'spam' });
    assertStatus(report, 403, 'view-as report');
    const marked = await request(app).post('/api/portal/notifications/1/read');
    assertStatus(marked, 403, 'view-as mark read');
    const markedAll = await request(app).post('/api/portal/notifications/read-all');
    assertStatus(markedAll, 403, 'view-as mark all');
    linkOrg('admin', 10);
    const submitted = await request(app).post(`/api/portal/org/posts/${post.id}/library`);
    assertStatus(submitted, 403, 'view-as submit');
    const listed = await request(app).get('/api/portal/notifications');
    assertStatus(listed, 200, 'view-as can read notifications');
    assertEq(state.reports.length, 0, 'no report row');
    assertEq(state.submissions.length, 0, 'no submission');

    state.user.portal_view_as = false;
    state.tables = false;
    round9.resetRound9Cache();
    const off = await request(app).post('/api/portal/reports').send({ item_type: 'post', item_id: post.id, reason: 'spam' });
    assertStatus(off, 404, 'tables missing');
    const bell = await request(app).get('/api/portal/notifications');
    assertStatus(bell, 404, 'bell 404 until the tables exist');
    const comment = await request(app).post(`/api/portal/posts/${post.id}/comments`).send({ body: 'Still works' });
    assertStatus(comment, 201, 'comments still work before migration 007');
    assertEq(state.notifications.length, 0, 'no notification write when the tables are missing');
    const waiting = await request(app).get('/api/portal/org/queue');
    linkOrg('admin', 10);
    const waitingAgain = await request(app).get('/api/portal/org/queue');
    assertStatus(waitingAgain, 200, 'the old queue still answers');
    assertEq(waiting.status === 403 || waitingAgain.status === 200, true, 'queue checked');
  });

  await test('each trigger writes an in-app notification, and read state pages newest first', async () => {
    enableTables();
    const post = addPost({ id: 21, title: 'Sunday note', body: 'Join us', created_by: 5, post_type: 'announcement' });
    const globalPost = addPost({
      id: 22, title: 'KC class', body: 'Watch', scope: 'global', organization_id: null, created_by: 5, post_type: 'class',
    });
    const event = addPost({
      id: 23, title: 'Picnic', body: 'Bring a chair', post_type: 'event', created_by: 5, event_starts_at: '2027-06-01 17:00:00',
    });
    const globalEvent = addPost({
      id: 24, title: 'KC picnic', body: 'Everyone', post_type: 'event', scope: 'global', organization_id: null,
      created_by: 9, event_starts_at: '2027-06-01 17:00:00',
    });

    seeAs(6, 20);
    state.follows.push({ contact_id: 1006, organization_id: 10 });
    const published = await request(app).post(`/api/portal/posts/${post.id}/comments`).send({ body: 'We will be there' });
    assertStatus(published, 201, 'published comment');
    assertEq(notes(5, 'comment_on_post').length, 1, 'author notified');
    assertEq(notes(5, 'comment_on_post')[0].link_path, '/portal/dashboard', 'comment link');
    assertEq(notes(6, 'comment_on_post').length, 0, 'commenter is not notified');
    const globalComment = await request(app).post(`/api/portal/posts/${globalPost.id}/comments`).send({ body: 'Thanks' });
    assertStatus(globalComment, 201, 'global comment');
    assertEq(notes(5, 'comment_on_post').length, 1, 'a global comment does not notify');

    seeAs(5, 10);
    const own = await request(app).post(`/api/portal/posts/${post.id}/comments`).send({ body: 'Author reply' });
    assertStatus(own, 201, 'own comment');
    assertEq(notes(5, 'comment_on_post').length, 1, 'author comment does not notify them');

    state.settings[10] = { comment_mode: 'approval', prayer_mode: 'approval', viewer_post_mode: 'approval' };
    seeAs(6, 20);
    const pending = await request(app).post(`/api/portal/posts/${post.id}/comments`).send({ body: 'Needs a look' });
    assertStatus(pending, 201, 'pending comment');
    assertEq(pending.body.comment.status, 'pending', 'held');
    assertEq(notes(9, 'queue_item').length, 1, 'org admin queue notification');
    assertEq(notes(9, 'queue_item')[0].link_path, '/portal/organization?tab=queue', 'queue link');
    assertEq(notes(6, 'queue_item').length, 0, 'commenter is not the queue recipient');

    seeAs(9, 10);
    linkOrg('admin', 10);
    const approved = await request(app).post(`/api/portal/org/queue/comment/${pending.body.comment.id}/approve`).send({});
    assertStatus(approved, 200, 'approve comment');
    assertEq(notes(6, 'comment_approved').length, 1, 'commenter told it was approved');
    assertEq(notes(6, 'comment_approved')[0].link_path, '/portal/dashboard', 'decision link');
    assertEq(notes(5, 'comment_on_post').length, 2, 'publishing notifies the author');

    seeAs(6, 20);
    const held = await request(app).post(`/api/portal/posts/${post.id}/comments`).send({ body: 'Second look' });
    assertStatus(held, 201, 'second pending');
    seeAs(9, 10);
    linkOrg('admin', 10);
    const rejected = await request(app).post(`/api/portal/org/queue/comment/${held.body.comment.id}/reject`).send({ note: 'Please rewrite' });
    assertStatus(rejected, 200, 'reject comment');
    assertEq(notes(6, 'comment_rejected')[0].body, 'Please rewrite', 'rejection note');

    seeAs(5, 10);
    const prayer = await request(app).post('/api/portal/prayer-requests').send({ body: 'For the picnic', visibility: 'org_feed' });
    assertStatus(prayer, 201, 'prayer');
    assertEq(prayer.body.prayer_request.status, 'pending', 'prayer waits');
    assert(notes(9, 'queue_item').some((row) => row.title.includes('prayer')), 'prayer queue note');
    seeAs(9, 10);
    linkOrg('admin', 10);
    const prayerNo = await request(app).post(`/api/portal/org/queue/prayer_request/${prayer.body.prayer_request.id}/reject`).send({ note: 'Keep it private' });
    assertStatus(prayerNo, 200, 'reject prayer');
    assertEq(notes(5, 'prayer_rejected')[0].body, 'Keep it private', 'prayer note');

    seeAs(6, 10);
    linkOrg('viewer', 10);
    const viewerPost = await request(app).post('/api/portal/org/posts').send({ type: 'announcement', title: 'From a viewer', body: 'Hello org' });
    assertStatus(viewerPost, 201, 'viewer post');
    assertEq(viewerPost.body.post.moderation_status, 'pending', 'viewer post held');
    assert(notes(9, 'queue_item').some((row) => row.entity_type === 'org_post'), 'viewer post queues');
    assertEq(notes(6, 'queue_item').length, 0, 'viewer is excluded');
    seeAs(9, 10);
    linkOrg('admin', 10);
    const postYes = await request(app).post(`/api/portal/org/queue/post/${viewerPost.body.post.id}/approve`).send({ note: 'Welcome' });
    assertStatus(postYes, 200, 'approve post');
    assertEq(notes(6, 'post_approved').length, 1, 'author told the post was approved');
    assertEq(notes(6, 'post_approved')[0].body, 'Welcome', 'post note');

    seeAs(6, 20);
    state.follows.push({ contact_id: 1006, organization_id: 10 });
    const yes = await request(app).post(`/api/portal/posts/${event.id}/rsvp`).send({ response: 'yes' });
    assertStatus(yes, 200, 'rsvp');
    assertEq(notes(5, 'event_rsvp').length, 1, 'one rsvp notification');
    assertEq(notes(5, 'event_rsvp')[0].link_path, '/portal/organization?tab=posts', 'org event link');
    const maybe = await request(app).post(`/api/portal/posts/${event.id}/rsvp`).send({ response: 'maybe' });
    assertStatus(maybe, 200, 'rsvp change');
    assertEq(notes(5, 'event_rsvp').length, 1, 'unread rsvp is updated, not duplicated');
    assertEq(notes(5, 'event_rsvp')[0].created_at, '2026-12-14 19:00:00', 'bump refreshes the time');
    const cleared = await request(app).post(`/api/portal/posts/${event.id}/rsvp`).send({ response: null });
    assertStatus(cleared, 200, 'clear rsvp');
    assertEq(notes(5, 'event_rsvp').length, 1, 'clearing does not add a notification');
    seeAs(5, 10);
    const self = await request(app).post(`/api/portal/posts/${event.id}/rsvp`).send({ response: 'yes' });
    assertStatus(self, 200, 'author rsvp');
    assertEq(notes(5, 'event_rsvp').length, 1, 'author rsvp does not notify them');
    const globalRsvp = await request(app).post(`/api/portal/posts/${globalEvent.id}/rsvp`).send({ response: 'yes' });
    assertStatus(globalRsvp, 200, 'global rsvp');
    assertEq(notes(9, 'event_rsvp')[0].link_path, '/admin/fundraising/feed', 'global event link');

    const klass = addPost({ id: 25, title: 'Grace basics', post_type: 'class', created_by: 9 });
    const done = await request(app).post(`/api/portal/posts/${klass.id}/progress`).send({ status: 'completed' });
    assertStatus(done, 200, 'complete class');
    assertEq(notes(5, 'badge_earned').length, 2, 'first class and org badge');
    assertEq(notes(5, 'badge_earned')[0].link_path, '/portal/learning', 'badge link');
    const repeat = await request(app).post(`/api/portal/posts/${klass.id}/progress`).send({ status: 'completed' });
    assertStatus(repeat, 200, 'repeat complete');
    assertEq(notes(5, 'badge_earned').length, 2, 'a repeat badge insert does not notify');

    const unreadBefore = notes(5).filter((row) => row.read_at == null).length;
    const page = await request(app).get('/api/portal/notifications?limit=2');
    assertStatus(page, 200, 'notification page');
    assertEq(page.body.rows.length, 2, 'page size');
    assert(page.body.rows[0].id > page.body.rows[1].id, 'newest first');
    assertEq(page.body.unread_count, unreadBefore, 'unread count');
    assert(page.body.next_cursor, 'next cursor');
    const one = await request(app).post(`/api/portal/notifications/${page.body.rows[0].id}/read`);
    assertStatus(one, 200, 'mark one');
    assertEq(one.body.unread_count, unreadBefore - 1, 'unread drops by one');
    const rest = await request(app).post('/api/portal/notifications/read-all');
    assertStatus(rest, 200, 'mark all');
    assertEq(rest.body.unread_count, 0, 'none left');
    assertEq(notes(5).filter((row) => row.read_at == null).length, 0, 'stored as read');
  });

  await test('library submit, edit, approve, and reject stay inside the org and credit the label', async () => {
    enableTables();
    const post = addPost({
      id: 31, title: 'Original title', body: 'Original body', link_url: 'https://example.com/old', created_by: 9, post_type: 'announcement',
    });
    const other = addPost({ id: 32, title: 'Class hour', body: 'Bring a notebook', created_by: 9, post_type: 'class' });
    const draft = addPost({ id: 33, title: 'Draft', body: 'Not yet', org_status: 'unpublished', created_by: 9 });

    seeAs(6, 20);
    linkOrg('viewer', 10);
    const viewer = await request(app).post(`/api/portal/org/posts/${post.id}/library`);
    assertStatus(viewer, 403, 'viewer cannot submit');

    seeAs(8, 20);
    linkOrg('admin', 20);
    const wrongOrg = await request(app).post(`/api/portal/org/posts/${post.id}/library`);
    assertStatus(wrongOrg, 404, 'other org cannot submit');

    seeAs(9, 10);
    linkOrg('admin', 10);
    const tooSoon = await request(app).post(`/api/portal/org/posts/${draft.id}/library`);
    assertStatus(tooSoon, 400, 'unpublished cannot be submitted');
    const submitted = await request(app).post(`/api/portal/org/posts/${post.id}/library`);
    assertStatus(submitted, 201, 'submit');
    assertEq(submitted.body.submission.status, 'pending', 'pending');
    assert(actions().includes('library_submitted'), 'library_submitted');
    assertEq(notes(1, 'library_submission').length, 1, 'staff notified');
    assertEq(notes(1, 'library_submission')[0].link_path, '/admin/fundraising/feed?tab=library', 'library link');
    assertEq(notes(9, 'library_submission').length, 0, 'submitter is not the staff notice');
    const duplicate = await request(app).post(`/api/portal/org/posts/${post.id}/library`);
    assertStatus(duplicate, 409, 'one pending submission');

    staff();
    const queue = await request(app).get('/api/partners/library');
    assertStatus(queue, 200, 'library queue');
    assertEq(queue.body.rows.length, 1, 'one pending');
    assertEq(queue.body.rows[0].organization_name, 'Grace', 'org name');
    const noNote = await request(app).post(`/api/partners/library/${submitted.body.submission.id}/reject`).send({});
    assertStatus(noNote, 400, 'reject needs a note');
    const approved = await request(app).post(`/api/partners/library/${submitted.body.submission.id}/approve`).send({
      title: 'Edited title',
      body: 'Edited body',
      link_url: 'https://example.com/new',
    });
    assertStatus(approved, 200, 'approve');
    assertEq(approved.body.submission.status, 'approved', 'approved');
    assertEq(approved.body.submission.title, 'Edited title', 'edited title stored');
    assert(actions().includes('library_approved'), 'library_approved');
    const copy = state.posts.find((row) => row.scope === 'global' && row.title === 'Edited title');
    assert(copy, 'global copy');
    assertEq(copy.organization_id, null, 'global copy has no organization id');
    assertEq(copy.credit_organization_id, 10, 'credit org');
    assertEq(copy.created_by, 9, 'author stays the submitter');
    assertEq(copy.link_url, 'https://example.com/new', 'edited link');
    assertEq(copy.body, 'Edited body', 'edited body');
    assertEq(Number(copy.members_only), 0, 'not members only');
    assertEq(findPost(post.id).title, 'Original title', 'org post is unchanged');
    assertEq(findPost(post.id).scope, 'org', 'org post stays org');
    assert(state.queries.some((sql) => sql.includes('library-post-insert') && sql.includes('credit_organization_id')), 'insert is separate and stores credit');
    assert(!state.queries.some((sql) => sql.includes('library-post-insert') && /commission|share|invoice/i.test(sql)), 'credit is not a money share');
    assertEq(notes(9, 'library_approved').length, 1, 'org admin told it was approved');
    assertEq(notes(9, 'library_approved')[0].link_path, '/portal/organization?tab=posts', 'decision link');

    seeAs(6, 20);
    const feedPage = await request(app).get('/api/portal/feed');
    assertStatus(feedPage, 200, 'member feed');
    const card = feedPage.body.rows.find((row) => row.title === 'Edited title');
    assert(card, 'approved item is on the member feed');
    assertEq(card.source.name, 'Kingdom Connections', 'labeled Kingdom Connections');
    assertEq(card.source.credit, 'From Grace', 'From org credit');
    assert(!Object.prototype.hasOwnProperty.call(card, 'open_count'), 'no report count on the feed');

    seeAs(9, 10);
    linkOrg('admin', 10);
    const posts = await request(app).get('/api/portal/org/posts');
    assertStatus(posts, 200, 'org posts');
    const listed = posts.body.rows.find((row) => row.id === post.id);
    assertEq(listed.library_submission.status, 'approved', 'org sees approved');
    assertEq(listed.library_submission.kc_post_id, copy.id, 'kc post id');
    const again = await request(app).post(`/api/portal/org/posts/${post.id}/library`);
    assertStatus(again, 400, 'already in the library');

    const submittedClass = await request(app).post(`/api/portal/org/posts/${other.id}/library`);
    assertStatus(submittedClass, 201, 'class submit');
    staff();
    const rejected = await request(app).post(`/api/partners/library/${submittedClass.body.submission.id}/reject`).send({ note: 'Needs a shorter title' });
    assertStatus(rejected, 200, 'reject');
    assertEq(rejected.body.submission.status, 'rejected', 'rejected');
    assertEq(rejected.body.submission.review_note, 'Needs a shorter title', 'note');
    assert(actions().includes('library_rejected'), 'library_rejected');
    assertEq(notes(9, 'library_rejected')[0].body, 'Needs a shorter title', 'reject note delivered');
    seeAs(9, 10);
    linkOrg('admin', 10);
    const after = await request(app).get('/api/portal/org/posts');
    const classRow = after.body.rows.find((row) => row.id === other.id);
    assertEq(classRow.library_submission.status, 'rejected', 'org sees rejected');
    assertEq(classRow.library_submission.review_note, 'Needs a shorter title', 'org sees the note');
    const resubmit = await request(app).post(`/api/portal/org/posts/${other.id}/library`);
    assertStatus(resubmit, 201, 'reject allows another submission');
  });

  await test('LMS org-only access is enforced on the host and skipped when round 9 is off', async () => {
    assertEq(lmsAccess.decisionFromRows([], { homeOrgId: 20 }).allowed, true, 'no rows allows');
    assertEq(lmsAccess.decisionFromRows([{ organization_id: 10, name: 'Grace' }], { homeOrgId: 10 }).allowed, true, 'home member');
    const blocked = lmsAccess.decisionFromRows([{ organization_id: 10, name: 'Grace' }], { homeOrgId: 20 });
    assertEq(blocked.allowed, false, 'outsider blocked');
    assertEq(blocked.error, 'This course is only for Home Org members of Grace.', 'message');
    assertEq(lmsAccess.decisionFromRows([{ organization_id: 10, name: 'Grace' }], { staff: true }).allowed, true, 'staff allowed');
    assertEq(lmsAccess.isStaffUser({ roles: ['admin'], portal_view_as: true }), false, 'view-as is not staff');
    assertEq(lmsAccess.isStaffUser({ roles: ['admin'] }), true, 'admin is staff');
    assertEq(lmsAccess.isStaffUser({ roles: ['portal'], permissions: ['partners.read'] }), true, 'partners.read is staff');
    assertEq(lmsAccess.isStaffUser({ roles: ['portal'], permissions: [] }), false, 'member is not staff');

    enableTables();
    state.lmsAccess.push({ course_id: 'course-grace', organization_id: 10, name: 'Grace' });
    await lmsAccess.assertEnrollment({ contactId: 1005, courseId: 'course-grace' });
    let outsider = null;
    try {
      await lmsAccess.assertEnrollment({ contactId: 1006, courseId: 'course-grace' });
    } catch (err) { outsider = err; }
    assertEq(outsider && outsider.status, 403, 'outsider cannot enroll');
    assertEq(outsider.message, 'This course is only for Home Org members of Grace.', 'enroll message');
    await lmsAccess.assertEnrollment({ contactId: 1006, courseId: 'course-grace', staff: true });
    state.staffContacts.add(1006);
    await lmsAccess.assertEnrollment({ contactId: 1006, courseId: 'course-grace' });
    state.staffContacts.delete(1006);
    await lmsAccess.assertEnrollment({ contactId: 1006, courseId: 'course-open' });
    let pub = null;
    try { await lmsAccess.assertPublicCourse('course-grace'); } catch (err) { pub = err; }
    assertEq(pub && pub.status, 403, 'public catalogue hides an org-only course');
    const allowed = await lmsAccess.filterCourseIds(1005, ['course-grace', 'course-open']);
    const denied = await lmsAccess.filterCourseIds(1006, ['course-grace', 'course-open']);
    assertEq([...allowed].sort(), ['course-grace', 'course-open'], 'home member keeps both');
    assertEq([...denied], ['course-open'], 'outsider loses the org course');
    let lesson = null;
    try { await lmsAccess.assertLesson({ lessonId: 'lesson-1', contactId: 1006 }); } catch (err) { lesson = err; }
    assertEq(lesson && lesson.status, 403, 'lesson open is checked');
    let cohort = null;
    try { await lmsAccess.assertCohortEnrollment({ cohortId: 'cohort-1', contactId: 1006 }); } catch (err) { cohort = err; }
    assertEq(cohort && cohort.status, 403, 'staff cohort add is checked');

    seeAs(9, 10);
    linkOrg('admin', 10);
    const granted = await request(app).post('/api/portal/org/lms-access').send({ course_id: 'course-grace' });
    assertStatus(granted, 201, 'org admin can mark a course');
    assert(actions().includes('lms_org_access_granted'), 'grant logged');
    state.user.portal_view_as = true;
    const view = await request(app).post('/api/portal/org/lms-access').send({ course_id: 'course-grace' });
    assertStatus(view, 403, 'view-as cannot grant');

    state.tables = false;
    round9.resetRound9Cache();
    await lmsAccess.assertEnrollment({ contactId: 1006, courseId: 'course-grace' });
    await lmsAccess.assertPublicCourse('course-grace');
    delete process.env.HOME_ORG_ENABLED;
    homeOrg.resetHomeOrgCache();
    round9.resetRound9Cache();
    await lmsAccess.assertEnrollment({ contactId: 1006, courseId: 'course-grace' });

    const portal = fs.readFileSync(path.join(serverSrc, 'routes', 'lmsPortal.js'), 'utf8');
    const checkout = fs.readFileSync(path.join(serverSrc, 'routes', 'lmsCheckout.js'), 'utf8');
    const lmsStaff = fs.readFileSync(path.join(serverSrc, 'routes', 'lms.js'), 'utf8');
    const payments = fs.readFileSync(path.join(serverSrc, 'routes', 'payments.js'), 'utf8');
    assert(portal.includes('assertSlug') && portal.includes('assertLesson') && portal.includes('assertQuiz'), 'portal checks open paths');
    assert(portal.includes('filterCourseIds'), 'portal filters courses');
    assert(checkout.includes('assertPublicCourse') && checkout.includes('assertEnrollment'), 'checkout checks before pay');
    assert(checkout.includes('if (known) await lmsAccess.assertEnrollment'), 'unknown email is not treated as a contact');
    assert(lmsStaff.includes('assertCohortEnrollment'), 'cohort member add is checked');
    const ach = payments.slice(payments.indexOf('async function completeLmsACH'), payments.indexOf('async function completeLmsACH') + 2500);
    assert(ach.indexOf('assertEnrollment') !== -1 && ach.indexOf('assertEnrollment') < ach.indexOf('vaultACHAccount'), 'ACH checks before the charge');
    assert(!fs.existsSync(path.join(serverSrc, 'vendor', 'kcc-lms', 'src', 'org-hack.js')), 'vendor package was not patched with a host file');
    const clientFiles = [
      'client/src/components/ReportButton.jsx',
      'client/src/components/NotificationBell.jsx',
      'client/src/components/MemberFeed.jsx',
      'client/src/admin/components/PortalLayout.jsx',
      'client/src/admin/components/AppLayout.jsx',
      'client/src/components/ModerationQueue.jsx',
      'client/src/admin/pages/portal/OrgPostsPanel.jsx',
      'client/src/admin/pages/FeedAdminPage.jsx',
    ].map((file) => fs.readFileSync(path.join(ROOT, file), 'utf8')).join('\n');
    assert(clientFiles.includes('if (readOnly) return null'), 'report button hides in view-as');
    assert(clientFiles.includes('if (!readOnly && row.unread)'), 'view-as does not mark notifications read');
    assert(clientFiles.includes('apiBase="/portal/notifications"'), 'portal bell');
    assert(clientFiles.includes("can('partners.read')"), 'staff bell is for KC staff');
    assert(clientFiles.includes('Submit to Kingdom Connections'), 'submit button');
    assert(clientFiles.includes("['library', 'Library']"), 'library tab');
  });

  await test('missing LMS tables return an empty list instead of 500', async () => {
    enableTables();
    state.lmsAccess.push({ course_id: 'course-grace', organization_id: 10, name: 'Grace' });
    seeAs(9, 10);
    linkOrg('admin', 10);
    const ready = await request(app).get('/api/portal/org/lms-access');
    assertStatus(ready, 200, 'courses exist');
    assertEq(ready.body.lms_available, true, 'lms is available');
    assertEq(ready.body.rows.length, 1, 'granted course is listed');
    assert(ready.body.courses.length > 0, 'picker has courses');

    state.missingLms = true;
    const portal = await request(app).get('/api/portal/org/lms-access');
    assertStatus(portal, 200, 'portal lms-access missing tables');
    assertEq(portal.body.lms_available, false, 'portal flag');
    assertEq(portal.body.rows, [], 'portal rows empty');
    assertEq(portal.body.courses, [], 'portal courses empty');
    assert(!/Unknown column|ER_NO_SUCH_TABLE|lms_courses/.test(JSON.stringify(portal.body)), 'portal body hides the sql error');

    staff();
    const staffList = await request(app).get('/api/partners/lms-access').query({ organization_id: 10 });
    assertStatus(staffList, 200, 'staff lms-access missing tables');
    assertEq(staffList.body.lms_available, false, 'staff flag');
    assertEq(staffList.body.rows, [], 'staff rows empty');
    assertEq(staffList.body.courses, [], 'staff courses empty');

    await lmsAccess.assertEnrollment({ contactId: 1006, courseId: 'course-grace' });
    await lmsAccess.assertPublicCourse('course-grace');
    await lmsAccess.assertSlug({ slug: 'grace-course', contactId: 1006 });
    await lmsAccess.assertLesson({ lessonId: 'lesson-1', contactId: 1006 });
    await lmsAccess.assertQuiz({ quizId: 'quiz-1', contactId: 1006 });
    await lmsAccess.assertCohortEnrollment({ cohortId: 'cohort-1', contactId: 1006 });
    const allowed = await lmsAccess.filterCourseIds(1006, ['course-grace', 'course-open']);
    assertEq([...allowed].sort(), ['course-grace', 'course-open'], 'missing tables do not restrict');
    const restricted = await lmsAccess.restrictedCourseIds();
    assertEq(restricted.size, 0, 'missing tables have nothing to check');

    const card = fs.readFileSync(path.join(ROOT, 'client/src/components/LmsOrgAccessCard.jsx'), 'utf8');
    assert(card.includes("The Learning module isn't set up on this site yet"), 'settings panel explains the missing module');
    assert(card.includes('lms_available === false'), 'panel reads the flag');
  });

  await test('non-numeric route ids return 400', async () => {
    enableTables();
    seeAs(9, 10);
    linkOrg('admin', 10);
    const bad = [
      ['post', '/api/portal/org/queue/report/abc/dismiss'],
      ['post', '/api/portal/org/queue/report/abc/hide'],
      ['post', '/api/portal/org/queue/comment/nope/approve'],
      ['post', '/api/portal/org/queue/prayer_request/1.5/reject'],
      ['post', '/api/portal/org/queue/post/0/approve'],
      ['post', '/api/partners/queue/comment/NaN/reject'],
      ['post', '/api/partners/queue/report/abc/dismiss'],
      ['post', '/api/partners/queue/report/abc/hide'],
      ['post', '/api/partners/library/abc/approve'],
      ['post', '/api/partners/library/abc/reject'],
      ['post', '/api/portal/notifications/abc/read'],
      ['post', '/api/partners/notifications/xyz/read'],
      ['post', '/api/portal/posts/abc/amen'],
      ['post', '/api/portal/posts/abc/progress'],
      ['post', '/api/portal/posts/abc/rsvp'],
      ['get', '/api/portal/posts/abc/comments'],
      ['post', '/api/portal/posts/abc/comments'],
      ['delete', '/api/portal/posts/12/comments/abc'],
      ['post', '/api/portal/org/posts/abc/library'],
      ['patch', '/api/portal/org/posts/1e2'],
      ['post', '/api/partners/posts/abc/hide'],
      ['post', '/api/partners/comments/abc/hide'],
      ['post', '/api/partners/prayer-requests/-1/hide'],
    ];
    for (const [method, url] of bad) {
      const res = method === 'get'
        ? await request(app).get(url)
        : await request(app)[method](url).send({ hidden: true, note: 'no', status: 'started', response: 'yes', body: 'hi', amened: true });
      assertStatus(res, 400, url);
      assertEq(res.body.error, 'Invalid id', url);
      assert(!/Unknown column|NaN/.test(JSON.stringify(res.body)), `${url} hides sql`);
    }
    const numeric = await request(app).post('/api/portal/org/queue/report/15/dismiss').send({});
    assertStatus(numeric, 404, 'a positive id is looked up');
    assert(numeric.body.error !== 'Invalid id', 'numeric id is not rejected');
  });

  const failed = results.filter((row) => !row.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  if (failed.length) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
