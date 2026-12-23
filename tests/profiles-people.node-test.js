import { eq } from 'drizzle-orm';
import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, makeGuest, setConfig, resetConfig, installHooks, hookLog, grantGuests, revokeGuests,
  revokeUsers, grantUsers, useRelations, resetSearchLimits, expect, ok, refused, db, kempoProfile,
} from './helpers/harness.js';
import { getPeople, getProfile, findByUsername, searchPeople, updateProfile, setUsername, ensureProfile } from '../sdk.js';
import { getOwnProfile } from '../server/utils/profiles/people.js';

/*
  Showing people: the identity card, the profile as a viewer may see it, finding by username, searching, and changing your own.
  The friends part is not here, so blocks and friendships are stood in for with `useRelations`.
*/

const row = async id => (await db.select().from(kempoProfile).where(eq(kempoProfile.id, id)))[0];

const relations = ({ blocks = [], friends = [], count } = {}) => ({
  isBlocked: async (a, b) => [null, blocks.some(([x, y]) => (x === a && y === b) || (x === b && y === a))],
  areFriends: async (a, b) => [null, friends.some(([x, y]) => (x === a && y === b) || (x === b && y === a))],
  ...(count === undefined ? {} : { friendCount: async () => [null, count] }),
});

const CARD_KEYS = ['avatarUrl', 'displayName', 'id', 'kind', 'profileUrl', 'username'];

const suite = () => ({
  'a card is the person and nothing else: id, kind, username, display name, picture and link': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann', { name: 'Ann Smith' });
    const guest = await makeGuest();

    const [card, guestCard] = ok(await getPeople([ann.id, guest.id]), 'cards');
    expect(Object.keys(card).sort().join() === CARD_KEYS.join(), `a card has exactly these fields, got ${Object.keys(card)}`);
    expect(card.id === ann.id && card.kind === 'user' && card.displayName === 'Ann Smith', 'the account name shows when there is no display name');
    expect(/^user\d{6}$/.test(card.username) && card.profileUrl === `/profile/u/${card.username}`, 'an automatic username and its page');
    expect(card.avatarUrl === `/profile/api/avatars/${ann.id}`, `the one stable picture address, got ${card.avatarUrl}`);

    expect(guestCard.kind === 'guest' && guestCard.username === null && guestCard.profileUrl === null, 'a guest has no username and no page');
    expect(/^Guest [0-9A-F]{4}$/.test(guestCard.displayName) && guestCard.displayName === `Guest ${guest.id.slice(-4).toUpperCase()}`, `a guest is "Guest" and four characters of the id, got ${guestCard.displayName}`);
    expect(guestCard.avatarUrl === `/profile/api/avatars/${encodeURIComponent(guest.id)}`, 'and a picture address that survives the colon in their id');

    const text = JSON.stringify([card, guestCard]);
    expect(!text.includes(ann.email) && !text.includes('@test.local') && !text.includes(guest.token), 'no email and no guest token anywhere in a card');
    pass('card');
  },

  'the name shown is the display name, then the account name, then "Guest" and four characters': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann', { name: 'Account Ann' });
    const [before] = ok(await getPeople([ann.id]), 'before');
    expect(before.displayName === 'Account Ann', 'account name first');

    ok(await updateProfile({ personId: ann.id, displayName: 'Annie' }), 'choosing a display name');
    expect(ok(await getPeople([ann.id]), 'after')[0].displayName === 'Annie', 'then the display name wins');
    ok(await updateProfile({ personId: ann.id, displayName: null }), 'clearing it');
    expect(ok(await getPeople([ann.id]), 'cleared')[0].displayName === 'Account Ann', 'and the account name is back');
    pass('names');
  },

  'cards come back in the order asked, with a placeholder for anyone unknown, and a profile is made the first time someone is shown': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    expect((await db.select().from(kempoProfile)).length === 0, 'a site that installs late starts with no profiles');

    const cards = ok(await getPeople([bob.id, 'nobody-here', ann.id, bob.id, '', 7, 'guest:unknown']), 'a mixed list');
    expect(cards.length === 7, 'one card for every id asked, duplicates included');
    expect(cards[0].id === bob.id && cards[2].id === ann.id && cards[3].id === bob.id && cards[0].username === cards[3].username, 'in order, the same person the same');
    expect(cards[1].displayName === 'Someone' && cards[1].username === null && cards[1].profileUrl === null && cards[1].id === 'nobody-here', 'an unknown id is "Someone", with no link');
    expect(cards[4].displayName === 'Someone' && cards[5].displayName === 'Someone', 'a blank or non-text id too');
    expect(cards[6].kind === 'guest' && /^Guest /.test(cards[6].displayName), 'a guest id nobody has seen is still a guest');
    expect((await db.select().from(kempoProfile)).length === 2, 'two profiles were made, one for each user shown and none for the unknown');

    expect(ok(await getPeople([]), 'empty').length === 0, 'an empty list is an empty answer');
    refused(await getPeople('abc'), 400, 'ids that are not a list');
    refused(await getPeople(Array.from({ length: 1001 }, (_, index) => `id${index}`)), 400, 'more than a thousand');

    // Asking from many places at once never makes two profiles or two usernames
    await purgeData();
    const people = await Promise.all(Array.from({ length: 10 }, (_, index) => makeUser(`m${index}`)));
    const ids = people.map(person => person.id);
    const answers = await Promise.all(Array.from({ length: 6 }, () => getPeople(ids)));
    const usernames = answers.map(([, list]) => list.map(card => card.username).join());
    expect(new Set(usernames).size === 1, 'every caller was told the same usernames');
    expect((await db.select().from(kempoProfile)).length === 10, 'one row each');
    pass('order');
  },

  'a card hides a person from someone blocked from or by them, and shows a link only to someone who may open the page': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cat = await makeUser('cat');
    const guest = await makeGuest();

    // Without a viewer a card is always resolvable: games and chat need it
    useRelations(relations({ blocks: [[ann.id, bob.id]], friends: [[ann.id, cat.id]] }));
    let [forAnn, forBob] = ok(await getPeople([ann.id, bob.id, cat.id]), 'no viewer');
    expect(forBob.displayName === bob.name && forAnn.displayName === ann.name, 'a block changes nothing when nobody in particular is asking');

    // With a viewer, a block either way makes a placeholder
    [forAnn, forBob] = ok(await getPeople([ann.id, bob.id], { viewer: bob.id }), 'bob looking');
    expect(forAnn.displayName === 'Someone' && forAnn.username === null && forAnn.profileUrl === null && forAnn.id === ann.id, 'bob, who ann blocked, sees ann as a placeholder');
    expect(forBob.displayName === bob.name, 'and himself');
    expect(ok(await getPeople([bob.id], { viewer: ann.id }), 'ann looking')[0].displayName === 'Someone', 'ann, who blocked bob, does not see him either');
    expect(ok(await getPeople([cat.id], { viewer: bob.id }), 'bob at cat')[0].displayName === cat.name, 'but he sees anyone else');
    expect(!JSON.stringify(ok(await getPeople([ann.id], { viewer: bob.id }), 'again')).includes(ann.name), 'a hidden person\'s name is nowhere in the answer');
    expect(ok(await getPeople([ann.id], { viewer: bob.id }), 'avatar')[0].avatarUrl === '/profile/api/avatars/someone', 'nor their picture');

    // The link: a private profile has none, a friends-only one only for friends
    ok(await updateProfile({ personId: cat.id, visibility: 'private' }), 'cat goes private');
    ok(await updateProfile({ personId: ann.id, visibility: 'friends' }), 'ann is for friends');
    useRelations(relations({ friends: [[ann.id, cat.id]] }));
    expect(ok(await getPeople([cat.id], { viewer: bob.id }), 'bob at private')[0].profileUrl === null, 'no link to a private profile');
    expect(ok(await getPeople([cat.id], { viewer: cat.id }), 'cat at cat')[0].profileUrl !== null, 'except for its owner');
    expect(ok(await getPeople([ann.id], { viewer: bob.id }), 'bob at ann')[0].profileUrl === null, 'no link to a friends-only profile for a stranger');
    expect(ok(await getPeople([ann.id], { viewer: cat.id }), 'cat at ann')[0].profileUrl !== null, 'but there is for her friend');
    expect(ok(await getPeople([ann.id]), 'nobody at ann')[0].profileUrl === null, 'and with no viewer a friends-only profile has none');

    // A viewer who may not view profiles gets no links, though still the card
    await revokeUsers('profile:view');
    expect(ok(await getPeople([bob.id, cat.id], { viewer: ann.id }), 'no permission')[0].profileUrl === null, 'someone without profile:view is given no links');
    await grantUsers('profile:view');
    expect(ok(await getPeople([guest.id], { viewer: bob.id }), 'a guest')[0].profileUrl === null, 'a guest never has a page');
    pass('blocks and links');
  },

  'a profile page: public, friends only and private, a block either way, and who may view': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cat = await makeUser('cat');
    const guest = await makeGuest();
    ok(await updateProfile({ personId: ann.id, bio: 'Hello\nthere', displayName: 'Annie' }), 'ann writes');

    const seen = ok(await getProfile(ann.id, { viewer: bob.id }), 'a public profile');
    expect(seen.bio === 'Hello\nthere' && seen.displayName === 'Annie' && seen.you === false, 'the bio and name');
    expect(seen.visibility === 'public' && seen.discoverable === false && seen.contactPolicy === 'everyone', 'the effective choices');
    expect(seen.friendCount === 0, 'the friends part counts friends, and ann has none');
    expect(!JSON.stringify(seen).includes('@test.local') && !('guestSessionId' in seen), 'no email, no token');
    expect(ok(await getProfile(ann.id, { viewer: ann.id }), 'own').you === true, 'your own says so');

    // A guest viewer may, because profile:view is given to guests on install
    ok(await getProfile(ann.id, { viewer: guest.id }), 'a guest');
    ok(await getProfile(ann.id, { viewer: null }), 'a visitor with no guest');
    await revokeGuests('profile:view');
    refused(await getProfile(ann.id, { viewer: guest.id }), 403, 'a guest where the site does not give guests profile:view');
    await grantGuests('profile:view');
    refused(await getProfile(ann.id, { viewer: guest.id, restricted: true }), 403, 'a restricted guest, even where guests may');
    await revokeUsers('profile:view');
    refused(await getProfile(ann.id, { viewer: bob.id }), 403, 'a user without profile:view');
    expect(ok(await getProfile(bob.id, { viewer: bob.id }), 'own without permission').you === true, 'you may always see your own');
    await grantUsers('profile:view');

    refused(await getProfile(ann.id, {}), 400, 'no viewer given');
    refused(await getProfile('', { viewer: bob.id }), 400, 'no person');
    refused(await getProfile('no-such-user', { viewer: bob.id }), 404, 'no such person');
    refused(await getProfile(guest.id, { viewer: bob.id }), 404, 'a guest has no page');

    // Friends only
    useRelations(relations({ friends: [[ann.id, cat.id]] }));
    ok(await updateProfile({ personId: ann.id, visibility: 'friends' }), 'ann is for friends');
    refused(await getProfile(ann.id, { viewer: bob.id }), 404, 'a stranger at a friends-only profile');
    ok(await getProfile(ann.id, { viewer: cat.id }), 'a friend');
    ok(await getProfile(ann.id, { viewer: ann.id }), 'herself');

    // Private
    ok(await updateProfile({ personId: ann.id, visibility: 'private' }), 'ann is private');
    refused(await getProfile(ann.id, { viewer: cat.id }), 404, 'even a friend at a private profile');
    ok(await getProfile(ann.id, { viewer: ann.id }), 'herself');
    const missing = await getProfile('no-such-user', { viewer: cat.id });
    const hidden = await getProfile(ann.id, { viewer: cat.id });
    expect(missing[0].msg === hidden[0].msg && missing[0].code === hidden[0].code, 'the answer for a private profile is the one for no profile');

    // The site's default applies until someone chooses
    ok(await updateProfile({ personId: ann.id, visibility: null }), 'ann goes back to the site');
    await setConfig('default_visibility', 'private');
    refused(await getProfile(ann.id, { viewer: cat.id }), 404, 'a site whose default is private');
    expect(ok(await getProfile(ann.id, { viewer: ann.id }), 'effective').visibility === 'private', 'and says so');
    await resetConfig();

    // Blocks, either way, are a not found
    useRelations(relations({ blocks: [[ann.id, bob.id]], count: 3 }));
    refused(await getProfile(ann.id, { viewer: bob.id }), 404, 'the person ann blocked');
    refused(await getProfile(bob.id, { viewer: ann.id }), 404, 'ann looking at who she blocked');
    expect(ok(await getProfile(ann.id, { viewer: cat.id }), 'a third person').friendCount === 3, 'the friends part\'s count is shown');
    await setConfig('friends_enabled', false);
    expect(!('friendCount' in ok(await getProfile(ann.id, { viewer: cat.id }), 'friends off')), 'but not when friends are switched off');
    await resetConfig();
    pass('profile page');
  },

  'finding a person by username: any case, with or without @, and nobody who blocked you': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    ok(await setUsername({ personId: ann.id, username: 'Ann_Smith' }), 'ann');

    for(const typed of ['Ann_Smith', 'ann_smith', '@ann_smith', ' ANN_SMITH ']){
      const card = ok(await findByUsername(typed, { viewer: bob.id }), typed);
      expect(card.id === ann.id && card.username === 'Ann_Smith', `"${typed}" finds her, shown as she typed it`);
    }
    expect(ok(await findByUsername('ann_smith'), 'no viewer').id === ann.id, 'a server-side lookup with no viewer');
    refused(await findByUsername('nobody_known', { viewer: bob.id }), 404, 'no such username');
    refused(await findByUsername('', { viewer: bob.id }), 404, 'an empty one');
    refused(await findByUsername('x'.repeat(500), { viewer: bob.id }), 404, 'a huge one');
    refused(await findByUsername(42, { viewer: bob.id }), 400, 'not text');

    // Not discoverable does not matter: this is an exact lookup
    expect(ok(await findByUsername('ann_smith', { viewer: bob.id }), 'exact').id === ann.id, 'someone who cannot be searched for can still be found by exact name');

    useRelations(relations({ blocks: [[ann.id, bob.id]] }));
    const blocked = refused(await findByUsername('ann_smith', { viewer: bob.id }), 404, 'bob, blocked by ann');
    const unknown = (await findByUsername('nobody_known', { viewer: bob.id }))[0];
    expect(blocked.msg === unknown.msg, 'the answer is the one for no such person');

    useRelations(null);
    await revokeUsers('profile:view');
    refused(await findByUsername('ann_smith', { viewer: bob.id }), 403, 'someone who cannot view profiles');
    await grantUsers('profile:view');
    pass('by username');
  },

  'search finds only people who chose to be found, by the start of their username or name, and never the searcher or a block': async ({ pass }) => {
    await purgeData();
    const sam = await makeUser('sam', { name: 'Samantha Jones' });
    const sasha = await makeUser('sasha', { name: 'Alexandra' });
    const stan = await makeUser('stan', { name: 'Stanley' });
    const hidden = await makeUser('hidden', { name: 'Samuel Quiet' });
    for(const person of [sam, sasha, stan, hidden]) await ensureProfile(person.id);
    ok(await setUsername({ personId: sam.id, username: 'samantha_j' }), 'sam');
    ok(await setUsername({ personId: sasha.id, username: 'sasha_k' }), 'sasha');
    ok(await setUsername({ personId: stan.id, username: 'stan_the_man' }), 'stan');
    ok(await setUsername({ personId: hidden.id, username: 'samuel_q' }), 'hidden');
    for(const person of [sam, sasha, stan]) ok(await updateProfile({ personId: person.id, discoverable: true }), 'opting in');

    const searcher = await makeUser('searcher');
    const names = async (query, options = {}) => ok(await searchPeople({ query, viewer: searcher.id, ...options }), `searching "${query}"`).map(card => card.username);

    expect((await names('sam')).join() === 'samantha_j', 'a username prefix finds the one who opted in, and not "samuel_q", who did not');
    expect((await names('Samantha')).join() === 'samantha_j', 'a display name prefix, in any case');
    expect((await names('alex')).join() === 'sasha_k', 'the account name when there is no display name');
    ok(await updateProfile({ personId: sasha.id, displayName: 'Zed' }), 'sasha takes a display name');
    expect((await names('alex')).length === 0 && (await names('zed')).join() === 'sasha_k', 'and the display name replaces it: what is shown is what is found');
    expect((await names('sa')).sort().join() === 'samantha_j,sasha_k', 'a prefix finds more than one');
    expect((await names('an')).length === 0, 'the middle of a name is not a match');
    expect((await names('stan_the_man')).join() === 'stan_the_man', 'an exact name');

    // Never the searcher, never a block, never anybody who did not opt in
    ok(await updateProfile({ personId: searcher.id, discoverable: true }), 'the searcher opts in');
    expect((await names('searcher')).length === 0 && (await names('user')).length === 0, 'you do not find yourself, or people who did not opt in');
    useRelations(relations({ blocks: [[sam.id, searcher.id]] }));
    expect((await names('sam')).length === 0, 'someone who blocked the searcher is not found');
    useRelations(relations({ blocks: [[searcher.id, sam.id]] }));
    expect((await names('sam')).length === 0, 'nor someone the searcher blocked');
    useRelations(null);

    // Results are cards, with no more than a card
    const [card] = ok(await searchPeople({ query: 'stan', viewer: searcher.id }), 'cards');
    expect(Object.keys(card).sort().join() === CARD_KEYS.join() && card.displayName === 'Stanley', 'a search result is a card');

    // The site decides the default
    await setConfig('discoverable_by_default', true);
    expect((await names('samuel')).join() === 'samuel_q', 'with discoverable_by_default on, people who never chose are found');
    ok(await updateProfile({ personId: hidden.id, discoverable: false }), 'who can still opt out');
    expect((await names('samuel')).length === 0, 'and are not');
    await resetConfig();

    // Wildcards are text
    expect((await names('%%')).length === 0 && (await names('s_')).length === 0 && (await names('sa%')).length === 0, 'a percent sign or an underscore is not a wildcard');
    expect(Array.isArray(await names('\\\\')), 'a backslash does not break the query');

    // Rules for a search
    refused(await searchPeople({ query: 'a', viewer: searcher.id }), 400, 'one character');
    refused(await searchPeople({ query: ' a ', viewer: searcher.id }), 400, 'one character with spaces');
    refused(await searchPeople({ query: 'a'.repeat(51), viewer: searcher.id }), 400, 'too long');
    refused(await searchPeople({ query: 7, viewer: searcher.id }), 400, 'not text');
    refused(await searchPeople({ query: 'sam' }), 400, 'no one searching');

    // The number of results
    await setConfig('discoverable_by_default', true);
    for(let index = 0; index < 5; index++) await ensureProfile((await makeUser(`many${index}`, { name: `Many ${index}` })).id);
    expect((await names('many')).length === 5, 'five matches');
    await setConfig('search_results_max', 3);
    expect((await names('many')).length === 3, 'the site caps the results');
    expect((await names('many', { limit: 2 })).length === 2, 'the caller may ask for fewer');
    expect((await names('many', { limit: 50 })).length === 3, 'but not more');
    await resetConfig();
    pass('search');
  },

  'search is for people with people:search, and is limited per person per minute': async ({ pass }) => {
    await purgeData();
    const searcher = await makeUser('searcher');
    const other = await makeUser('other');
    const guest = await makeGuest();

    await revokeUsers('people:search');
    refused(await searchPeople({ query: 'anyone', viewer: searcher.id }), 403, 'someone without people:search');
    refused(await searchPeople({ query: 'anyone', viewer: guest.id }), 403, 'a guest on a site that does not allow it');
    await grantUsers('people:search');
    ok(await searchPeople({ query: 'anyone', viewer: searcher.id }), 'with the permission');

    await grantGuests('people:search');
    ok(await searchPeople({ query: 'anyone', viewer: guest.id }), 'a guest where the site allows it');
    refused(await searchPeople({ query: 'anyone', viewer: guest.id, restricted: true }), 403, 'a restricted guest');
    await revokeGuests('people:search');

    resetSearchLimits();
    await setConfig('search_per_minute', 3);
    for(let index = 0; index < 3; index++) ok(await searchPeople({ query: 'anyone', viewer: searcher.id }), `search ${index + 1}`);
    refused(await searchPeople({ query: 'anyone', viewer: searcher.id }), 429, 'the fourth in a minute');
    ok(await searchPeople({ query: 'anyone', viewer: other.id }), 'someone else is not held up');
    await setConfig('search_per_minute', 0);
    for(let index = 0; index < 5; index++) ok(await searchPeople({ query: 'anyone', viewer: searcher.id }), 'unlimited when set to 0');
    await resetConfig();
    pass('search limits');
  },

  'changing your own profile: each field is checked, null puts one back, and the picture is versioned': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    await installHooks(['profiles:updated']);

    const profile = ok(await updateProfile({ personId: ann.id, displayName: '  Annie   B  ', bio: ' Hi\r\nthere \n', visibility: 'friends', discoverable: true, contactPolicy: 'nobody' }), 'changing everything');
    expect(profile.displayNameChosen === 'Annie B' && profile.displayName === 'Annie B', 'spaces collapsed and trimmed');
    expect(profile.bio === 'Hi\nthere' && profile.visibility === 'friends' && profile.discoverable === true && profile.contactPolicy === 'nobody', 'the rest');
    expect(profile.chosen.visibility === 'friends' && profile.accountName === ann.name && profile.you === true, 'and the raw choices and the account name for the editor');
    expect(hookLog().filter(entry => entry.event === 'profiles:updated').pop().changed.sort().join() === 'bio,contactPolicy,discoverable,displayName,visibility', 'updated lists what changed');

    // Only what is sent changes
    ok(await updateProfile({ personId: ann.id, bio: 'Only the bio' }), 'just the bio');
    const kept = await row(ann.id);
    expect(kept.displayName === 'Annie B' && kept.bio === 'Only the bio' && kept.visibility === 'friends', 'the rest is as it was');

    // null and empty go back to the site's choice
    const reset = ok(await updateProfile({ personId: ann.id, displayName: '', bio: null, visibility: null, discoverable: null, contactPolicy: null }), 'resetting');
    const after = await row(ann.id);
    expect(after.displayName === null && after.bio === null && after.visibility === null && after.discoverable === null && after.contactPolicy === null, 'all back to null in the table');
    expect(reset.visibility === 'public' && reset.discoverable === false && reset.contactPolicy === 'everyone' && reset.displayName === ann.name, 'and the site\'s choices show');
    expect(ok(await updateProfile({ personId: ann.id, displayName: '   ' }), 'blank').displayNameChosen === null, 'a blank display name is none');

    // Refusals
    refused(await updateProfile({ personId: ann.id, displayName: 'x'.repeat(31) }), 400, 'a display name over 30');
    expect(ok(await updateProfile({ personId: ann.id, displayName: 'x'.repeat(30) }), 'exactly 30').displayName.length === 30, 'exactly 30 is fine');
    expect(ok(await updateProfile({ personId: ann.id, displayName: '\u{1F600}'.repeat(30) }), '30 emoji').displayNameChosen !== null, 'length counts characters, not code units');
    refused(await updateProfile({ personId: ann.id, displayName: '\u{1F600}'.repeat(31) }), 400, '31 emoji');
    refused(await updateProfile({ personId: ann.id, displayName: 'Ann\u0000' }), 400, 'a control character');
    expect(ok(await updateProfile({ personId: ann.id, displayName: 'An\nn' }), 'a newline in a name').displayNameChosen === 'An n', 'a newline in a name is a space');
    refused(await updateProfile({ personId: ann.id, displayName: 'An\u200Fn' }), 400, 'a direction mark');
    refused(await updateProfile({ personId: ann.id, displayName: 42 }), 400, 'not text');
    refused(await updateProfile({ personId: ann.id, bio: 'x'.repeat(301) }), 400, 'a bio over 300');
    ok(await updateProfile({ personId: ann.id, bio: `${'x'.repeat(149)}\n${'y'.repeat(150)}` }), 'a bio of exactly 300 with a newline');
    refused(await updateProfile({ personId: ann.id, bio: 'bad\u0007bell' }), 400, 'a bio with a control character');
    refused(await updateProfile({ personId: ann.id, bio: {} }), 400, 'a bio that is not text');
    refused(await updateProfile({ personId: ann.id, visibility: 'everyone' }), 400, 'a visibility that does not exist');
    refused(await updateProfile({ personId: ann.id, visibility: 'PUBLIC' }), 400, 'in capitals');
    refused(await updateProfile({ personId: ann.id, discoverable: 'yes' }), 400, 'discoverable as text');
    refused(await updateProfile({ personId: ann.id, contactPolicy: 'friends-only' }), 400, 'a contact policy that does not exist');
    refused(await updateProfile({ personId: ann.id }), 400, 'nothing to change');
    refused(await updateProfile({ personId: '', displayName: 'x' }), 400, 'no person');
    refused(await updateProfile({ personId: 'no-such-user', displayName: 'x' }), 404, 'a person who does not exist');
    expect((await row(ann.id)).visibility === null, 'a refused change changed nothing');

    // The site decides the limits
    await setConfig('display_name_max_length', 5);
    await setConfig('bio_max_length', 10);
    refused(await updateProfile({ personId: ann.id, displayName: 'sixsix' }), 400, 'over a lowered display name limit');
    refused(await updateProfile({ personId: ann.id, bio: 'twelve chars' }), 400, 'over a lowered bio limit');
    await resetConfig();

    // The picture is drawn from the name, so a new name is a new version of it
    const before = (await row(ann.id)).avatarVersion;
    ok(await updateProfile({ personId: ann.id, displayName: 'Brand New' }), 'a new name');
    expect((await row(ann.id)).avatarVersion === before + 1, 'bumps the picture version, so a cached one is not shown');
    ok(await updateProfile({ personId: ann.id, bio: 'no new bio name' }), 'a new bio');
    expect((await row(ann.id)).avatarVersion === before + 1, 'a bio does not');

    // Own profile as the editor reads it
    await purgeData();
    const bea = await makeUser('bea');
    expect(ok(await getOwnProfile({ personId: bea.id }), 'own profile').usernameChangeableAt === null, 'no wait before the first username choice');
    ok(await setUsername({ personId: bea.id, username: 'beatrice' }), 'choosing');
    expect(new Date(ok(await getOwnProfile({ personId: bea.id }), 'again').usernameChangeableAt) > new Date(), 'then it says when the next change is allowed');
    pass('update');
  },
});

export default databaseReachable
  ? {
    'setup: install kempo-profiles': async ({ pass }) => {
      await install();
      pass('installed');
    },
    ...suite(),
    'cleanup: remove everything the suite created': async ({ pass }) => {
      await uninstall();
      pass('removed');
    },
  }
  : skipped('people');
