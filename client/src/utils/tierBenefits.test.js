import assert from 'node:assert/strict';
import test from 'node:test';
import {
  membershipTabIndexForSlug,
  parseTierBenefits,
  selectVisibleTiers,
  tiersForMembershipTab,
} from './tierBenefits.js';

const pinned = {
  id: 9, name: 'Praying Planet App', slug: 'praying-planet-app', price: 7,
  interval_unit: 'year', interval_count: 1,
  benefits_json: {
    pinned: true,
    price_suffix: '/year',
    note: 'App membership, billed once a year.',
    features: ['Praying Planet App'],
  },
};
const emerald = { id: 1, name: 'Emerald', slug: 'emerald', price: 50, interval_unit: 'year', interval_count: 1, benefits_json: { features: ['Portal'] } };
const diamond = { id: 2, name: 'Diamond', slug: 'diamond', price: 100, interval_unit: 'year', interval_count: 1, benefits_json: { badge: true, features: ['Portal'] } };
const ruby = { id: 3, name: 'Ruby', slug: 'ruby', price: 250, interval_unit: 'year', interval_count: 1, benefits_json: { features: ['Portal'] } };
const eagle = { id: 4, name: 'Eagle', slug: 'eagle', price: 500, benefits_json: { features: [] } };
const liberty = { id: 5, name: 'Liberty', slug: 'liberty', price: 1000, benefits_json: { features: [] } };
const patriot = { id: 6, name: 'Patriot', slug: 'patriot', price: 1776, benefits_json: { features: [] } };
const p2500 = { id: 7, name: '$2,500 Partner', slug: 'partner-2500', price: 2500, benefits_json: { features: [] } };
const p5000 = { id: 8, name: '$5,000 Partner', slug: 'partner-5000', price: 5000, benefits_json: { features: [] } };
const p10000 = { id: 10, name: '$10,000 Partner', slug: 'partner-10000', price: 10000, benefits_json: { features: [] } };

const ordered = [pinned, emerald, diamond, ruby, eagle, liberty, patriot, p2500, p5000, p10000];

test('parseTierBenefits keeps price_suffix and note as plain text', () => {
  const parsed = parseTierBenefits(JSON.stringify({
    price_suffix: '  /year  ',
    note: '  Billed <b>once</b> a year. <img src=x onerror=alert(1)> ',
    features: ['App access'],
    pinned: true,
  }));
  assert.equal(parsed.price_suffix, '/year');
  assert.equal(parsed.note, 'Billed once a year.');
  assert.equal(parsed.pinned, true);
  assert.deepEqual(parsed.features, ['App access']);
});

test('parseTierBenefits drops a missing or non-string suffix and note', () => {
  const fromArray = parseTierBenefits(['Portal', 'Coin']);
  assert.deepEqual(fromArray, { features: ['Portal', 'Coin'] });
  assert.equal(fromArray.price_suffix, undefined);
  assert.equal(fromArray.note, undefined);

  const messy = parseTierBenefits({ price_suffix: 12, note: { text: 'nope' }, badge: true });
  assert.equal(messy.price_suffix, undefined);
  assert.equal(messy.note, undefined);
  assert.equal(messy.badge, true);
  assert.deepEqual(messy.features, []);

  const blank = parseTierBenefits({ price_suffix: '   ', note: '<br>' });
  assert.equal(blank.price_suffix, undefined);
  assert.equal(blank.note, undefined);
});

test('positional mode excludes pinned tiers so skip/limit groups stay put', () => {
  assert.deepEqual(selectVisibleTiers(ordered, { skip: 0, limit: 3 }).map((t) => t.slug), ['emerald', 'diamond', 'ruby']);
  assert.deepEqual(selectVisibleTiers(ordered, { skip: 3, limit: 3 }).map((t) => t.slug), ['eagle', 'liberty', 'patriot']);
  assert.deepEqual(selectVisibleTiers(ordered, { skip: 6, limit: 3 }).map((t) => t.slug), ['partner-2500', 'partner-5000', 'partner-10000']);
  const unpinned = selectVisibleTiers([emerald, diamond, ruby], { skip: 0, limit: 3 }).map((t) => t.slug);
  assert.deepEqual(unpinned, ['emerald', 'diamond', 'ruby']);
  const yearTier = { ...emerald, id: 11, slug: 'annual-plain', interval_unit: 'year', interval_count: 1 };
  assert.deepEqual(
    selectVisibleTiers([yearTier, diamond], { skip: 0, limit: 1 }).map((t) => t.slug),
    ['annual-plain'],
  );
});

test('tierSlugs selects exactly those tiers in that order and ignores skip/limit', () => {
  const picked = selectVisibleTiers(ordered, {
    tierSlugs: ' ruby, praying-planet-app, emerald ',
    skip: 3,
    limit: 1,
  });
  assert.deepEqual(picked.map((t) => t.slug), ['ruby', 'praying-planet-app', 'emerald']);
  assert.deepEqual(selectVisibleTiers(ordered, { tierSlugs: '' }).map((t) => t.slug).slice(0, 3), ['emerald', 'diamond', 'ruby']);
  assert.deepEqual(selectVisibleTiers(ordered, { tierSlugs: 'missing, emerald' }).map((t) => t.slug), ['emerald']);
});

test('give-widget tab lists pinned tiers without moving positional picks', () => {
  const tabs = [
    { label: 'Supporting', kind: 'membership', skip: 0, limit: 3 },
    { label: 'Founding', kind: 'membership', skip: 3, limit: 3 },
    { label: 'Partner', kind: 'membership', skip: 6, limit: 3 },
  ];
  const supporting = tiersForMembershipTab(ordered, tabs[0], { listPinned: true });
  assert.deepEqual(supporting.map((t) => t.slug), ['emerald', 'diamond', 'ruby', 'praying-planet-app']);
  assert.deepEqual(tiersForMembershipTab(ordered, tabs[1]).map((t) => t.slug), ['eagle', 'liberty', 'patriot']);
  assert.equal(membershipTabIndexForSlug(ordered, tabs, 'ruby'), 0);
  assert.equal(membershipTabIndexForSlug(ordered, tabs, 'eagle'), 1);
  assert.equal(membershipTabIndexForSlug(ordered, tabs, 'praying-planet-app'), 0);
  assert.equal(membershipTabIndexForSlug(ordered, tabs, 'nope'), -1);
});
