import { readFile, readdir } from 'fs/promises';
import path from 'path';
import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, makeGuest, setConfig, resetConfig, grantGuests, revokeGuests,
  revokeUsers, grantUsers, resetSearchLimits, useRelations, expect, ok, refused, db, kempoProfile, root,
} from './helpers/harness.js';
import { person, handler, searchAs, postAs, listTypes, countQueries, installSearch, uninstallSearch } from './helpers/search.js';
import { purgeFriends, befriend } from './helpers/friends.js';
import * as sdk from '../server/sdk/friends.js';
import { block, unblock } from '../server/sdk/friends.js';
import { searchPeople, updateProfile, getProfile } from '../server/sdk/profiles.js';
import { resetLog, WINDOW_MAX } from '../server/utils/profiles/search-hook.js';

/*
  People in kempo-search: the `person` type, answered by hooks/search.js, with the same rules as searchPeople. Most of it is tested
  by calling the hook the way kempo-search does; the end-to-end suite at the bottom uses the real kempo-search (the `search()` SDK and
  its `POST /search-api` route) with kempo-search installed in the test database.
*/

const fresh = async () => {
  await resetConfig();
  await purgeData();
  await purgeFriends();
  resetSearchLimits();
  resetLog();
};

const names = ({ results }) => results.person.map(result => result.username);

const addMany = async (count, { prefix = 'bulk', name = 'Bulk Person' } = {}) => {
  const now = new Date();
  for(let from = 0; from < count; from += 500){
    const rows = [];
    for(let index = from; index < Math.min(count, from + 500); index++){
      const number = String(index + 1).padStart(4, '0');
      rows.push({
        id: `${prefix}-${number}`, kind: 'user', username: `${prefix}_${number}`, usernameLower: `${prefix}_${number}`,
        displayName: `${name} ${number}`, discoverable: true, createdAt: now, updatedAt: now,
      });
    }
    await db.insert(kempoProfile).values(rows);
  }
};

/* The people the matching tests share. */
const crowd = async () => {
  const dee = await person('dee', { username: 'sam', name: 'Dee Diaz' });
  const bob = await person('bob', { username: 'bobby', displayName: 'Sam Smith' });
  const ann = await person('ann', { username: 'sam_wise', displayName: 'Gardener' });
  const cy = await person('cy', { username: 'cyrus', displayName: 'Mr Samuel' });
  const eve = await person('eve', { username: 'gossam', displayName: 'Eve' });
  const zoe = await person('zoe', { username: 'zoe_z', displayName: 'Zoe' });
  return { dee, bob, ann, cy, eve, zoe };
};

const suite = () => ({
  'finds people by username and by display name, any part, any case, best match first, with a score kempo-search can sort by': async ({ pass }) => {
    await fresh();
    const { dee } = await crowd();
    const searcher = await makeUser('searcher');

    const found = await handler(searcher, 'sam');
    expect(names(found).join() === 'sam,bobby,sam_wise,cyrus,gossam', `best first: the whole username, then a start (by username), a word, then anywhere, got ${names(found)}`);
    expect(found.results.person.map(result => result.score).join() === '1,0.9,0.9,0.8,0.65', `scores on kempo-search's scale, got ${found.results.person.map(result => result.score)}`);
    expect(found.totals.person === 5, `five in all, got ${found.totals.person}`);

    expect(names(await handler(searcher, 'SAM')).join() === names(found).join(), 'case does not matter');
    expect(names(await handler(searcher, '@sam')).join() === names(found).join(), 'a leading @ does not matter');
    expect(names(await handler(searcher, '  sam  ')).join() === names(found).join(), 'nor spaces around it');
    expect(names(await handler(searcher, 'wise')).join() === 'sam_wise', 'a word of a username (after an underscore)');
    expect(names(await handler(searcher, 'smith')).join() === 'bobby', 'the end of a display name');
    expect(names(await handler(searcher, 'sam smith')).join() === 'bobby', 'several words of a display name');
    expect(names(await handler(searcher, 'diaz')).join() === 'sam', 'the account name, when there is no display name');
    ok(await updateProfile({ personId: dee.id, displayName: 'Deedee' }), 'dee takes a display name');
    expect(names(await handler(searcher, 'diaz')).length === 0 && names(await handler(searcher, 'deedee')).join() === 'sam', 'and what is shown is what is found');
    expect(names(await handler(searcher, 'nobody-like-this')).length === 0, 'a stranger name finds nobody');

    // Wildcards and backslashes are text
    for(const text of ['%%', 's_', 'sa%', '\\\\', '(', '.*', '[a-z]+']) expect(names(await handler(searcher, text)).length === 0, `"${text}" is not a pattern`);

    // Someone made but never shown has no profile row yet, and is not found
    await makeUser('ghost', { name: 'Samuel Ghost' });
    expect(!names(await handler(searcher, 'ghost')).length, 'an account with no profile yet is not found');
    pass('matching');
  },

  'a result is the person and the way to them, with no email': async ({ pass }) => {
    await fresh();
    const ann = await person('ann', { username: 'ann_able', displayName: 'Ann Able' });
    const searcher = await makeUser('searcher');

    const { results } = await handler(searcher, 'ann_able');
    expect(results.person.length === 1, 'found');
    const [result] = results.person;
    expect(Object.keys(result).sort().join() === 'avatarUrl,description,displayName,score,title,url,username', `exactly these fields, got ${Object.keys(result)}`);
    expect(result.url === '/profile/u/ann_able' && result.title === 'Ann Able' && result.description === '@ann_able', `url, title and description, got ${JSON.stringify(result)}`);
    expect(result.username === 'ann_able' && result.displayName === 'Ann Able' && result.avatarUrl.startsWith(`/profile/api/avatars/${ann.id}`), 'and the person');
    expect(result.score === 1, 'the whole username is the best match');

    // Never an email, and never found by one
    const text = JSON.stringify(await handler(searcher, 'ann'));
    expect(!text.includes(ann.email) && !text.includes('test.local') && !text.includes('"email"'), 'no email in a result');
    for(const query of [ann.email, ann.email.split('@')[0], 'profiles-test', 'test.local', '@test.local', ann.email.toUpperCase()]){
      expect(names(await handler(searcher, query)).length === 0, `"${query}" is an email, not a name, and finds nobody`);
    }
    pass('shape');
  },

  'the permission is checked before the database is read, for an account, an administrator and a visitor': async ({ pass }) => {
    await fresh();
    await crowd();
    const searcher = await makeUser('searcher');
    const boss = await makeUser('boss', { groups: ['system:Administrators'] });

    expect(await countQueries(() => handler(searcher, 'sam')) > 0, 'a person who may search reads the people');

    await revokeUsers('people:search');
    let answer;
    const queries = await countQueries(async () => { answer = await handler(searcher, 'sam'); });
    expect(queries === 0, `no people query for someone without people:search, ran ${queries}`);
    expect(answer.results.person.length === 0 && !('person' in answer.totals), 'and no results, and no total either: it looks as if nobody handles the type');

    expect(names(await handler(boss, 'sam')).length > 0, 'an administrator holds every permission');
    expect(await countQueries(async () => { answer = await handler(null, 'sam'); }) === 0 && answer.results.person.length === 0, 'a visitor who is not signed in holds what system:Guests holds, which is not this by default');

    await grantGuests('people:search');
    expect(names(await handler(null, 'sam')).length === 5, 'where the site gives guests people:search a visitor can search');
    await revokeGuests('people:search');
    expect(names(await handler(null, 'sam')).length === 0, 'and not when it takes it away again');
    await grantUsers('people:search');
    expect(names(await handler(searcher, 'sam')).length === 5, 'with the permission back, they can');

    // Seeing profiles is its own permission: someone who may not open them is not shown a link to one
    await revokeUsers('profile:view');
    expect(names(await handler(searcher, 'sam')).length === 0, 'someone who may search but not view profiles finds nobody');
    await grantUsers('profile:view');
    await grantGuests('people:search');
    await revokeGuests('profile:view');
    expect(names(await handler(null, 'sam')).length === 0, 'the same for a visitor');
    await grantGuests('profile:view');
    expect(names(await handler(null, 'sam')).length === 5, 'and a visitor who may do both finds people');
    await revokeGuests('people:search');
    pass('permission');
  },

  'only people who chose to be found, or the site chose for, are found': async ({ pass }) => {
    await fresh();
    const hidden = await person('hidden', { username: 'disc_hidden', displayName: 'Hidden One', discoverable: false });
    await person('open', { username: 'disc_open', displayName: 'Open One', discoverable: true });
    const unsure = await person('unsure', { username: 'disc_unsure', displayName: 'Unsure One', discoverable: null });
    const searcher = await makeUser('searcher');

    expect(names(await handler(searcher, 'disc')).join() === 'disc_open', 'only the one who chose to be found');

    await setConfig('discoverable_by_default', true);
    expect(names(await handler(searcher, 'disc')).join() === 'disc_open,disc_unsure', 'with discoverable_by_default on, those who never chose are found too, and the one who chose not is not');
    ok(await updateProfile({ personId: unsure.id, discoverable: false }), 'and they can still say no');
    expect(names(await handler(searcher, 'disc')).join() === 'disc_open', 'opting out hides them');
    ok(await updateProfile({ personId: hidden.id, discoverable: null }), 'handing the choice back to the site');
    expect(names(await handler(searcher, 'disc')).join() === 'disc_hidden,disc_open', 'the site default applies to them again');

    await setConfig('discoverable_by_default', false);
    expect(names(await handler(searcher, 'disc')).join() === 'disc_open', 'and with it off again they are not found');
    await resetConfig();
    pass('discoverable');
  },

  'a profile the searcher may not open is not found: private, friends only for strangers, and the site default': async ({ pass }) => {
    await fresh();
    await person('pub', { username: 'vis_public', displayName: 'Public One', visibility: 'public' });
    await person('priv', { username: 'vis_private', displayName: 'Private One', visibility: 'private' });
    const friendly = await person('fri', { username: 'vis_friends', displayName: 'Friends One', visibility: 'friends' });
    await person('site', { username: 'vis_site', displayName: 'Site One' });
    const searcher = await makeUser('searcher');
    const friend = await makeUser('friend');
    await befriend(friendly, friend);

    expect(names(await handler(searcher, 'vis_')).join() === 'vis_public,vis_site', `a stranger finds the public ones, got ${names(await handler(searcher, 'vis_'))}`);
    expect(names(await handler(friend, 'vis_')).join() === 'vis_friends,vis_public,vis_site', 'a friend also finds the friends-only profile, and never the private one');
    expect(names(await handler(null, 'vis_')).length === 0, 'a visitor who may not search finds none');
    await grantGuests('people:search');
    expect(names(await handler(null, 'vis_')).join() === 'vis_public,vis_site', 'a visitor finds the public ones only');
    await revokeGuests('people:search');

    await setConfig('default_visibility', 'private');
    expect(names(await handler(searcher, 'vis_')).join() === 'vis_public', 'with the site default private, those who never chose are not found');
    await setConfig('default_visibility', 'friends');
    expect(names(await handler(searcher, 'vis_')).join() === 'vis_public', 'nor with friends only');
    expect(names(await handler(friend, 'vis_')).join() === 'vis_friends,vis_public', 'a friend of one of them finds that one, and not the ones who follow the site');
    await resetConfig();

    // The same rule for the SDK search (and totals count only what is shown)
    const cards = ok(await searchPeople({ query: 'vis_', viewer: searcher.id }), 'the SDK search');
    expect(cards.map(card => card.username).join() === 'vis_public,vis_site' && cards.every(card => card.profileUrl), 'searchPeople finds the same people, each with a link');
    expect((await handler(searcher, 'vis_')).totals.person === 2, 'and the total counts those two');
    pass('visibility');
  },

  'nobody who has blocked the searcher or been blocked by them is found, whichever way, and a block lifted is lifted': async ({ pass }) => {
    await fresh();
    const searcher = await person('searcher', { username: 'the_searcher' });
    const blocker = await person('blocker', { username: 'blk_blocker', displayName: 'Blocker' });
    const blocked = await person('blocked', { username: 'blk_blocked', displayName: 'Blocked' });
    const neutral = await person('neutral', { username: 'blk_neutral', displayName: 'Neutral' });

    expect(names(await handler(searcher, 'blk_')).join() === 'blk_blocked,blk_blocker,blk_neutral', 'all three at first');
    ok(await block({ userId: blocker.id, target: searcher.id }), 'one blocks the searcher');
    ok(await block({ userId: searcher.id, target: blocked.id }), 'the searcher blocks another');
    const after = await handler(searcher, 'blk_');
    expect(names(after).join() === 'blk_neutral' && after.totals.person === 1, 'only the neutral one is left, and the total agrees');

    // The people who blocked are not told the other exists either
    expect(names(await handler(blocker, 'the_searcher')).length === 0, 'the blocker does not find the searcher');
    expect(names(await handler(neutral, 'the_searcher')).join() === 'the_searcher', 'but someone else does');
    expect(names(await handler(blocked, 'the_searcher')).length === 0, 'and so does not the one the searcher blocked');

    // A visitor who is not signed in has no blocks
    await grantGuests('people:search');
    expect(names(await handler(null, 'blk_')).length === 3, 'a visitor, who is nobody, is not held to anyone\'s blocks');
    await revokeGuests('people:search');
    ok(await block({ userId: searcher.id, target: blocker.id }), 'blocking back changes nothing');

    ok(await unblock({ userId: blocker.id, target: searcher.id }), 'unblock one way');
    ok(await unblock({ userId: searcher.id, target: blocker.id }), 'and the other');
    ok(await unblock({ userId: searcher.id, target: blocked.id }), 'and the last');
    expect(names(await handler(searcher, 'blk_')).length === 3, 'with the blocks gone, everyone is found again');
    pass('blocks');
  },

  'guests are never found, and a guest who searches is a visitor who holds what system:Guests holds': async ({ pass }) => {
    await fresh();
    const guest = await makeGuest();
    ok(await updateProfile({ personId: guest.id, guestSessionId: guest.token, displayName: 'Samwise Guest' }), 'a guest takes a display name');
    await person('ann', { username: 'sam_ann', displayName: 'Ann' });
    const searcher = await makeUser('searcher');

    expect(names(await handler(searcher, 'samwise')).length === 0 && names(await handler(searcher, 'guest')).length === 0, 'a guest\'s display name is never found');
    expect(names(await handler(searcher, 'sam')).join() === 'sam_ann', 'only the person with an account');

    // Even a guest row that somehow had a username is not found: only accounts are people here
    const now = new Date();
    await db.insert(kempoProfile).values({ id: 'guest:0000aaaa', kind: 'guest', username: 'sam_guest', usernameLower: 'sam_guest', displayName: 'Sam Guest', discoverable: true, createdAt: now, updatedAt: now });
    expect(names(await handler(searcher, 'sam')).join() === 'sam_ann', 'a guest row is never a result, whatever it holds');

    await grantGuests('people:search');
    expect(names(await handler(guest, 'sam')).join() === 'sam_ann', 'a guest who searches finds people when the site lets guests search');
    expect(names(await handler(guest, 'samwise')).length === 0, 'and never another guest');
    await revokeGuests('people:search');
    expect(names(await handler(guest, 'sam')).length === 0, 'and finds nobody when it does not');
    pass('guests');
  },

  'at least two characters, and no more than fifty, or there is nothing to find and nothing is read': async ({ pass }) => {
    await fresh();
    await crowd();
    const searcher = await makeUser('searcher');

    for(const text of ['', ' ', 'a', ' a ', '@a', '@', 'é']){
      let answer;
      const queries = await countQueries(async () => { answer = await handler(searcher, text); });
      expect(answer.results.person.length === 0 && queries === 0 && !('person' in answer.totals), `"${text}" is too short: nothing found, nothing read`);
    }
    expect(names(await handler(searcher, 'sa')).length > 0, 'two characters search');
    expect(names(await handler(searcher, '😀😀')).length === 0, 'two characters of any kind count as two');
    expect(names(await handler(searcher, 'a'.repeat(51))).length === 0, 'fifty-one is too long');
    expect(await countQueries(() => handler(searcher, 'a'.repeat(51))) === 0, 'and reads nothing');
    for(const value of [undefined, null, 7, {}, ['sam']]){
      const results = { person: [] };
      await (await import('../hooks/search.js')).default(Object.freeze({ search: value, types: ['person'], window: 10, user: { id: searcher.id }, permissions: ['kempo-profiles:people:search', 'kempo-profiles:profile:view'], isAdmin: false, results, totals: {} }));
      expect(results.person.length === 0, `search ${JSON.stringify(value)} finds nothing and does not throw`);
    }
    pass('length');
  },

  'the total is the true number found, however many; the window is honoured and stops at the most the hook returns': async ({ pass }) => {
    await fresh();
    await addMany(25, { prefix: 'zed', name: 'Zed' });
    const searcher = await makeUser('searcher');

    const small = await handler(searcher, 'zed', { window: 10 });
    expect(small.results.person.length === 10 && small.totals.person === 25, `a window of 10 returns 10 of 25, got ${small.results.person.length} of ${small.totals.person}`);
    const wide = await handler(searcher, 'zed', { window: 40 });
    expect(wide.results.person.length === 25 && wide.totals.person === 25, 'a window wider than the matches returns them all');
    const first = await handler(searcher, 'zed', { window: 1 });
    expect(first.results.person.length === 1 && first.totals.person === 25 && first.results.person[0].username === 'zed_0001', 'a window of 1 is the best one, and the total is still all of them');
    expect(names(wide).join() === Array.from({ length: 25 }, (_, index) => `zed_${String(index + 1).padStart(4, '0')}`).join(), 'equal scores come in username order, so paging is stable');

    // Past the most the hook returns
    await purgeData();
    await addMany(WINDOW_MAX + 20);
    const reader = await makeUser('reader');
    const broad = await handler(reader, 'bulk', { window: 600 });
    expect(broad.results.person.length === WINDOW_MAX, `at most ${WINDOW_MAX} come back, got ${broad.results.person.length}`);
    expect(broad.totals.person === WINDOW_MAX + 20, `but the total is every match, got ${broad.totals.person}`);
    expect((await handler(reader, 'bulk', { window: 100 })).results.person.length === 100, 'and a smaller window is honoured');

    // More than the hook looks through: the rest are still counted
    await purgeData();
    await addMany(2100);
    const reader2 = await makeUser('reader2');
    const huge = await handler(reader2, 'bulk', { window: 20 });
    expect(huge.results.person.length === 20 && huge.totals.person === 2100, `2100 matches are counted as 2100, got ${huge.totals.person}`);
    pass('totals');
  },

  'a search answers for the person type only': async ({ pass }) => {
    await fresh();
    await crowd();
    const searcher = await makeUser('searcher');

    for(const types of [['page'], ['user'], ['post', 'inventory-item'], []]){
      let answer;
      const queries = await countQueries(async () => { answer = await handler(searcher, 'sam', { types }); });
      expect(queries === 0 && Object.values(answer.results).every(list => list.length === 0) && !('person' in answer.totals), `${JSON.stringify(types)} is not ours: nothing read, nothing added`);
    }

    const both = await handler(searcher, 'sam', { types: ['user', 'person', 'post'] });
    expect(both.results.person.length === 5 && both.results.user.length === 0 && both.results.post.length === 0, 'asked for with others, only the person list is filled');
    expect(Object.keys(both.totals).join() === 'person', 'and only its total is set');
    pass('only person');
  },

  'people have their own limit in a minute, apart from the SDK search, and 0 is no limit': async ({ pass }) => {
    await fresh();
    await crowd();
    const searcher = await makeUser('searcher');
    const other = await makeUser('other');
    const warnings = [];
    const warn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));

    try {
      await setConfig('search_hook_per_minute', 3);
      for(let index = 0; index < 3; index++) expect(names(await handler(searcher, 'sam')).length === 5, `search ${index + 1} answers`);
      let answer;
      let queries = await countQueries(async () => { answer = await handler(searcher, 'sam'); });
      expect(answer.results.person.length === 0 && !('person' in answer.totals) && queries === 0, 'the fourth in a minute gets no results (and no error), and reads nothing');
      for(let index = 0; index < 4; index++) await handler(searcher, 'sam');
      expect(warnings.length === 1 && /3 a minute/.test(warnings[0]), `and is logged once, not for every search, got ${warnings.length}`);
      expect(names(await handler(other, 'sam')).length === 5, 'someone else is not held up');

      // The SDK search has its own bucket in each direction
      ok(await searchPeople({ query: 'sam', viewer: searcher.id }), 'the SDK search is not held up by the hook\'s limit');
      resetSearchLimits();
      await setConfig('search_per_minute', 2);
      for(let index = 0; index < 2; index++) ok(await searchPeople({ query: 'sam', viewer: searcher.id }), `SDK search ${index + 1}`);
      refused(await searchPeople({ query: 'sam', viewer: searcher.id }), 429, 'the third SDK search');
      expect(names(await handler(searcher, 'sam')).length === 5, 'and the hook is not held up by the SDK\'s limit');

      // 0 is unlimited
      resetSearchLimits();
      await setConfig('search_hook_per_minute', 0);
      for(let index = 0; index < 8; index++) expect(names(await handler(searcher, 'sam')).length === 5, `unlimited, search ${index + 1}`);

      // Visitors who are not signed in cannot be told apart, so they share one bucket, and signed-in people have their own
      resetSearchLimits();
      await grantGuests('people:search');
      await setConfig('search_hook_per_minute', 2);
      expect(names(await handler(null, 'sam')).length === 5 && names(await handler(null, 'sam')).length === 5, 'two visitor searches');
      expect(names(await handler(null, 'sam')).length === 0, 'the third, by any visitor, is over the limit');
      expect(names(await handler(searcher, 'sam')).length === 5, 'while an account still searches');
    } finally {
      console.warn = warn;
      await revokeGuests('people:search');
      await resetConfig();
    }
    pass('limits');
  },

  'kempo-profiles declares the type, the hook, the setting and the suggestion': async ({ pass }) => {
    const config = JSON.parse(await readFile(path.join(root, 'kempo-config.json'), 'utf8'));
    expect(JSON.stringify(config.search_types) === JSON.stringify([{ name: 'person', title: 'People', description: 'People, by username and display name.' }]), 'one search type, person');
    expect(config.hooks['search:query'] === './hooks/search.js', 'the search hook');
    const setting = config.settings.find(entry => entry.name === 'search_hook_per_minute');
    expect(setting && setting.value === '120' && setting.type === 'number' && /0 is unlimited/.test(setting.description), 'search_hook_per_minute: 120, 0 is unlimited');
    const peer = config.suggestedPeers.find(entry => entry.name === 'kempo-search');
    expect(peer && peer.reason, 'kempo-search is suggested, with a reason');
    expect(!Object.keys(config.dependencies || {}).length && !(config.dependencies || []).length, 'and is not a dependency');

    const pack = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    expect(!pack.dependencies?.['kempo-search'] && !pack.peerDependencies?.['kempo-search'] && pack.devDependencies['kempo-search'], 'in package.json only as a devDependency');

    // Nothing but hooks/search.js knows kempo-search exists
    const walk = async (dir) => {
      const files = [];
      for(const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])){
        if(entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if(entry.isDirectory()) files.push(...await walk(full));
        else if(/\.(js|html)$/.test(entry.name)) files.push(full);
      }
      return files;
    };
    for(const dir of ['server', 'public', 'hooks', 'admin']){
      for(const file of await walk(path.join(root, dir))){
        if(file.endsWith(path.join('hooks', 'search.js'))) continue;
        const source = (await readFile(file, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        expect(!/(from\s+|import\s*\(\s*|require\s*\(\s*)['"`]kempo-search/.test(source), `${path.relative(root, file)} imports kempo-search`);
      }
    }
    const hookSource = await readFile(path.join(root, 'hooks', 'search.js'), 'utf8');
    expect(!/^import .*kempo-search/m.test(hookSource), 'and hooks/search.js does not import it statically either');
    pass('declared');
  },

  'the friends part answers many at once, and a stand-in for it, or one that fails, cannot make search show someone it should not': async ({ pass }) => {
    await fresh();
    const a = await makeUser('a');
    const b = await makeUser('b');
    const c = await makeUser('c');
    const d = await makeUser('d');
    await befriend(a, b);
    ok(await block({ userId: c.id, target: a.id }), 'c blocks a');
    ok(await block({ userId: a.id, target: d.id }), 'a blocks d');
    const guest = await makeGuest();

    const ask = async (name, ...args) => ok(await sdk[name](...args), name).sort();
    expect((await ask('friendsAmong', a.id, [b.id, c.id, d.id, guest.id, a.id, 'nobody', b.id])).join() === b.id, 'friendsAmong: only the accepted friend, once');
    expect((await ask('blockedAmong', a.id, [b.id, c.id, d.id, guest.id, a.id, 'nobody', c.id])).join() === [c.id, d.id].sort().join(), 'blockedAmong: both directions, no one else');
    expect((await ask('blockedAmong', c.id, [a.id, b.id])).join() === a.id, 'from the other side too');
    expect((await ask('blockedAmong', guest.id, [a.id])).length === 0 && (await ask('friendsAmong', a.id, [])).length === 0, 'a guest has no blocks, and nobody asked about is nobody');

    // Search with a stand-in that only knows isBlocked and areFriends asks one by one, and gets the same answer
    const stand = await person('stand', { username: 'stand_in', displayName: 'Stand In' });
    await person('other', { username: 'stand_out', displayName: 'Stand Out' });
    const searcher = await makeUser('searcher');
    useRelations({ isBlocked: async (x, y) => [null, [x, y].includes(stand.id)], areFriends: async () => [null, false] });
    expect(names(await handler(searcher, 'stand_')).join() === 'stand_out', 'a stand-in that blocks one person is asked about each person scanned, and hides that one');
    useRelations({ isBlocked: async () => [null, true], areFriends: async () => [null, false] });
    expect((await handler(searcher, 'stand_')).results.person.length === 0, 'and with everyone blocked, none');

    // A friends part that fails hides everyone rather than risk showing a blocked person
    useRelations({ blockedAmong: async () => [{ code: 500, msg: 'broken' }, null], friendsAmong: async () => [null, []], isBlocked: async () => [null, false], areFriends: async () => [null, false] });
    expect((await handler(searcher, 'stand_')).results.person.length === 0, 'if blocks cannot be read, nobody is found');
    useRelations({ blockedAmong: async () => [null, []], friendsAmong: async () => [{ code: 500, msg: 'broken' }, null] });
    expect((await handler(searcher, 'stand_')).results.person.length === 2, 'but a failing friends list only means nobody is a friend: public profiles are still found');
    useRelations(null);
    pass('relations');
  },

  'visibility applies to the SDK search too: someone who may not open a profile is not offered it': async ({ pass }) => {
    await fresh();
    const priv = await person('priv', { username: 'only_me', displayName: 'Only Me', visibility: 'private' });
    await person('pub', { username: 'only_pub', displayName: 'Only Pub' });
    const searcher = await makeUser('searcher');
    expect(ok(await searchPeople({ query: 'only', viewer: searcher.id }), 'search').map(card => card.username).join() === 'only_pub', 'a private profile is not found');
    expect(ok(await searchPeople({ query: 'only', viewer: priv.id }), 'search').map(card => card.username).join() === 'only_pub', 'and the person themselves are never in their own results');
    await revokeUsers('profile:view');
    expect(ok(await searchPeople({ query: 'only', viewer: searcher.id }), 'search').length === 0, 'someone who may not view profiles finds nobody');
    await grantUsers('profile:view');
    ok(await getProfile(priv.id, { viewer: priv.id }), 'their own profile still opens');
    pass('sdk visibility');
  },
});

/*
  The same search through the real kempo-search, installed in the test database as a site installs it
*/
const throughKempoSearch = () => ({
  'setup: install kempo-search the way a site does': async ({ pass }) => {
    await installSearch();
    pass('installed');
  },

  'the search page lists People among the types, and the hook is registered by installing kempo-profiles': async ({ pass }) => {
    const [error, data] = await listTypes();
    expect(!error, 'listing types');
    const type = data.types.find(entry => entry.name === 'person');
    expect(type && type.title === 'People' && type.description === 'People, by username and display name.', `kempo-search lists the type, got ${JSON.stringify(type)}`);
    pass('declared');
  },

  'searching for people through kempo-search finds them, pages through them and says how many there are': async ({ pass }) => {
    await fresh();
    await addMany(25, { prefix: 'zed', name: 'Zed' });
    const searcher = await makeUser('searcher');

    const first = await searchAs(searcher, { search: 'zed', limit: 10, offset: 0 });
    expect(!first.error, `searching: ${JSON.stringify(first.error)}`);
    expect(first.results.person.length === 10 && first.totals.person === 25, `ten of 25, got ${first.results.person.length} of ${first.totals.person}`);
    expect(first.results.person[0].title === 'Zed 0001' && first.results.person[0].url === '/profile/u/zed_0001', 'the first person, with the way to them');

    const second = await searchAs(searcher, { search: 'zed', limit: 10, offset: 10 });
    const third = await searchAs(searcher, { search: 'zed', limit: 10, offset: 20 });
    expect(second.results.person.length === 10 && third.results.person.length === 5 && second.totals.person === 25 && third.totals.person === 25, 'the next pages, and the total is the same on each');
    const all = [...first.results.person, ...second.results.person, ...third.results.person].map(result => result.username);
    expect(new Set(all).size === 25 && all.join() === Array.from({ length: 25 }, (_, index) => `zed_${String(index + 1).padStart(4, '0')}`).join(), 'every person once, in order, across the pages');
    expect((await searchAs(searcher, { search: 'zed', limit: 10, offset: 30 })).results.person.length === 0, 'and nothing past the end');

    // The route a page or the menu box asks
    const route = await postAs(searcher, { search: 'zed', types: ['person'], limit: 8, offset: 8 });
    expect(route.status === 200 && route.body.results.person.length === 8 && route.body.totals.person === 25, `POST /search-api, got ${JSON.stringify(route).slice(0, 200)}`);
    expect(route.body.results.person[0].username === 'zed_0009', 'from where the page asked');
    expect(Object.keys(route.body.results.person[0]).sort().join() === 'avatarUrl,description,displayName,score,title,url,username', 'the fields of a result');

    // Types are chosen by name: leaving it out is the default types, which are not ours
    const fallback = await postAs(searcher, { search: 'zed' });
    expect(!('person' in fallback.body.results), 'a search that names no type does not search for people');
    pass('through kempo-search');
  },

  'through kempo-search each visitor still finds only what they may': async ({ pass }) => {
    await fresh();
    const searcher = await person('searcher', { username: 'e2e_searcher' });
    const target = await person('target', { username: 'e2e_target', displayName: 'Target' });
    await person('private', { username: 'e2e_private', displayName: 'Private', visibility: 'private' });
    await person('hidden', { username: 'e2e_hidden', displayName: 'Hidden', discoverable: false });
    const guest = await makeGuest();

    expect((await searchAs(searcher, { search: 'e2e_' })).results.person.map(result => result.username).join() === 'e2e_target', 'an account finds the one person it may');

    const anonymous = await searchAs(null, { search: 'e2e_' });
    expect(anonymous.results.person.length === 0 && !('person' in anonymous.totals), 'a visitor finds nobody on a site that does not let guests search');
    expect((await postAs(guest, { search: 'e2e_', types: ['person'] })).body.results.person.length === 0, 'nor does a guest');
    await grantGuests('people:search');
    expect((await searchAs(null, { search: 'e2e_' })).results.person.map(result => result.username).join() === 'e2e_searcher,e2e_target', 'and a visitor does where it does');
    await revokeGuests('people:search');

    ok(await block({ userId: target.id, target: searcher.id }), 'the target blocks the searcher');
    const blocked = await searchAs(searcher, { search: 'e2e_' });
    expect(blocked.results.person.length === 0 && blocked.totals.person === 0, 'a person who blocked the searcher is gone, and the total says none');
    pass('permissions');
  },

  'cleanup: remove kempo-search and everything the suite created': async ({ pass }) => {
    await uninstallSearch();
    pass('removed');
  },
});

export default databaseReachable
  ? {
    'setup: install kempo-profiles': async ({ pass }) => {
      await install();
      pass('installed');
    },
    ...suite(),
    ...throughKempoSearch(),
    'cleanup: remove everything the suite created': async ({ pass }) => {
      await uninstall();
      pass('removed');
    },
  }
  : skipped('search-people');
