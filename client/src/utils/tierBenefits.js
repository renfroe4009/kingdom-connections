// =============================================================================
// membership_tiers.benefits_json comes in two shapes: the original plain list
// of benefit strings, and { badge, features, cta, image, pinned, price_suffix,
// note } — the object shape the /join Membership block reads. Normalises
// either (or the JSON string a driver may hand back) to the object shape, so
// every reader gets `features` as an array and the other keys pass through.
//
// Card extras (all optional, omitted when absent or blank):
//   price_suffix  plain text shown small after the price, e.g. "/year"
//   note          plain text under the bullets; tags are stripped
//   pinned        true keeps the tier out of skip/limit slices
// =============================================================================

function stripTags(value) {
  return String(value)
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

export function tierPriceSuffix(benefits) {
  const raw = benefits && typeof benefits === 'object' ? benefits.price_suffix : '';
  if (typeof raw !== 'string') return '';
  return stripTags(raw).trim();
}

export function tierNoteText(benefits) {
  const raw = benefits && typeof benefits === 'object' ? benefits.note : '';
  if (typeof raw !== 'string') return '';
  return stripTags(raw).replace(/&nbsp;/gi, ' ').trim();
}

export function parseTierBenefits(value) {
  let parsed = value;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { parsed = null; }
  }
  if (Array.isArray(parsed)) return { features: parsed };
  if (parsed && typeof parsed === 'object') {
    const out = { ...parsed, features: Array.isArray(parsed.features) ? parsed.features : [] };
    const suffix = tierPriceSuffix(out);
    const note = tierNoteText(out);
    if (suffix) out.price_suffix = suffix;
    else delete out.price_suffix;
    if (note) out.note = note;
    else delete out.note;
    return out;
  }
  return { features: [] };
}

export function isPinnedTier(tier) {
  return parseTierBenefits(tier?.benefits_json).pinned === true;
}

function slugKey(tier) {
  return String(tier?.slug || '').trim().toLowerCase();
}

// tierSlugs (comma-separated) shows exactly those tiers, in that order, and
// ignores skip/limit — including pinned tiers named in the list. An empty
// tierSlugs value is positional: drop pinned tiers, then apply skip/limit.
// limit 0 means "everything remaining after skip".
export function selectVisibleTiers(tiers, { skip = 0, limit = 0, tierSlugs = '' } = {}) {
  const list = Array.isArray(tiers) ? tiers : [];
  const wanted = [];
  const seen = new Set();
  for (const part of String(tierSlugs || '').split(',')) {
    const slug = part.trim().toLowerCase();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    wanted.push(slug);
  }
  if (wanted.length) {
    const bySlug = new Map();
    for (const tier of list) {
      const slug = slugKey(tier);
      if (slug && !bySlug.has(slug)) bySlug.set(slug, tier);
    }
    return wanted.map((slug) => bySlug.get(slug)).filter(Boolean);
  }
  const positional = list.filter((tier) => !isPinnedTier(tier));
  const from = Math.max(0, Number(skip) || 0);
  const count = Number(limit) || 0;
  return positional.slice(from, count > 0 ? from + count : undefined);
}

// Give-widget membership tabs use the same positional slice. Pinned tiers are
// appended on the tab that lists them (the first membership tab) so a card
// click can preselect one without shifting Emerald/Diamond/Ruby.
export function tiersForMembershipTab(tiers, tab, { listPinned = false } = {}) {
  const selected = selectVisibleTiers(tiers, {
    skip: tab?.skip,
    limit: tab?.limit,
    tierSlugs: tab?.tierSlugs,
  });
  if (!listPinned || String(tab?.tierSlugs || '').trim()) return selected;
  const seen = new Set(selected.map((tier) => slugKey(tier)));
  const extras = (Array.isArray(tiers) ? tiers : []).filter((tier) => {
    const slug = slugKey(tier);
    return isPinnedTier(tier) && slug && !seen.has(slug);
  });
  return [...selected, ...extras];
}

// Which membership tab owns this slug. Positional tabs win. A pinned tier
// that no positional slice contains belongs to the first skip/limit tab.
export function membershipTabIndexForSlug(tiers, tabs, slug) {
  const list = Array.isArray(tabs) ? tabs : [];
  const want = String(slug || '').trim().toLowerCase();
  if (!want) return -1;
  const positionalHit = list.findIndex((tab) => {
    if (tab?.kind !== 'membership') return false;
    return selectVisibleTiers(tiers, { skip: tab.skip, limit: tab.limit, tierSlugs: tab.tierSlugs })
      .some((tier) => slugKey(tier) === want);
  });
  if (positionalHit !== -1) return positionalHit;
  const tier = (Array.isArray(tiers) ? tiers : []).find((row) => slugKey(row) === want);
  if (!tier || !isPinnedTier(tier)) return -1;
  return list.findIndex((tab) => tab?.kind === 'membership' && !String(tab?.tierSlugs || '').trim());
}
