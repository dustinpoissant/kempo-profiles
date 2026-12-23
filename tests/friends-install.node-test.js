import { readFile, access } from 'fs/promises';
import path from 'path';
import { sql, eq } from 'drizzle-orm';
import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, installHooks, hookLog, expect, ok, until, db, root,
} from './helpers/harness.js';
import { purgeFriends, befriend, friendshipRows, blockRows, kempoFriendRequestLog } from './helpers/friends.js';
import { requestFriend, block } from '../server/sdk/friends.js';
import installScript from '../install.js';
import installFriends from '../server/install/friends.js';
import { deleteUser } from 'kempo/server/sdk.js';
import * as sdk from '../sdk.js';
import * as kempo from 'kempo/server/sdk.js';

/*
  The friends part's tables, indexes and install; what is left of a person when their account goes; and the shape of the part (what it
  exports, what it contributes to the profile page).
*/

const TABLES = { kempoFriendship: ['unique:userLow,userHigh', 'userHigh'], kempoBlock: ['unique:blockerId,blockedId', 'blockedId'], kempoFriendRequestLog: ['senderId,createdAt'] };

const indexes = async () => (await db.execute(sql`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE tablename IN ('kempoFriendship', 'kempoBlock', 'kempoFriendRequestLog') ORDER BY indexname`))
  .map(row => `${row.tablename}:${row.indexname}:${row.indexdef}`);

const exists = target => access(target).then(() => true, () => false);

const suite = () => ({
  'the tables and their indexes exist after an install, and installing again changes nothing': async ({ pass }) => {
    const before = await indexes();
    for(const [table, wanted] of Object.entries(TABLES)){
      const [{ count }] = await db.execute(sql`SELECT count(*)::int AS count FROM information_schema.tables WHERE table_name = ${table}`);
      expect(count === 1, `${table} should exist`);
      for(const index of wanted){
        const columns = index.replace('unique:', '').split(',').map(column => `"${column}"`).join(', ');
        const match = before.find(entry => entry.startsWith(`${table}:`) && entry.includes(`(${columns})`) && (index.startsWith('unique:') ? entry.includes('UNIQUE') : !entry.includes('UNIQUE')));
        expect(match, `${table} should have ${index.startsWith('unique:') ? 'a unique' : 'an'} index on (${columns}), has ${before.filter(entry => entry.startsWith(table))}`);
      }
    }
    await installFriends();
    await installFriends();
    await installScript();
    await installScript();
    expect((await indexes()).join('\n') === before.join('\n'), 'the same indexes after four more runs: none added, none lost');
    pass('install');
  },

  'the install makes the indexes a table made without them lacks': async ({ pass }) => {
    await db.execute(sql`DROP INDEX "kempoFriendshipPair"`);
    await db.execute(sql`DROP INDEX "kempoBlockPair"`);
    expect(!(await indexes()).some(entry => entry.includes('Pair')), 'both are gone');
    await installFriends();
    const after = await indexes();
    expect(after.some(entry => entry.includes('kempoFriendshipPair') && entry.includes('UNIQUE')) && after.some(entry => entry.includes('kempoBlockPair') && entry.includes('UNIQUE')), 'the install put both unique indexes back');
    pass('indexes made');
  },

  'deleting an account removes its friendships, requests, blocks and notifications, and tells the friends': async ({ pass }) => {
    await purgeData();
    await purgeFriends();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cy = await makeUser('cy');
    const dee = await makeUser('dee');
    const eve = await makeUser('eve');
    await befriend(ann, bob);
    ok(await requestFriend({ from: ann.id, to: cy.id }), 'ann asks cy');
    ok(await requestFriend({ from: dee.id, to: ann.id }), 'dee asks ann');
    ok(await block({ userId: ann.id, target: eve.id }), 'ann blocks eve');
    ok(await block({ userId: dee.id, target: ann.id }), 'dee blocks ann');
    await befriend(cy, dee);
    expect((await friendshipRows()).length === 3 && (await blockRows()).length === 2, 'set up');
    await installHooks(['friends:removed']);

    await deleteUser(ann.id);
    await until(() => hookLog().length > 0, 'the removed event');

    const rows = await friendshipRows();
    expect(rows.length === 1 && [rows[0].userLow, rows[0].userHigh].sort().join() === [cy.id, dee.id].sort().join(), 'only the friendship that did not involve ann is left');
    expect((await blockRows()).length === 0, 'blocks she made and blocks on her are gone');
    expect((await db.select().from(kempoFriendRequestLog).where(eq(kempoFriendRequestLog.senderId, ann.id))).length === 0, 'and her request log');
    const events = hookLog().filter(entry => entry.event === 'friends:removed');
    expect(events.length === 1 && events[0].userId === ann.id && events[0].friendId === bob.id && events[0].reason === 'deleted', `her one friend is told: friends:removed with reason deleted, got ${JSON.stringify(events)}`);

    const [, notes] = await kempo.getNotifications({ userId: cy.id, status: 'all' });
    expect(!notes.notifications.some(entry => entry.owner === 'kempo-profiles' && entry.title === 'Friend request' && entry.message.includes('Tester ann')), 'the request she sent cy is gone from cy\'s notifications');
    pass('deleted');
  },

  'onPersonDeleted: bad input, a person with nothing, and a second call': async ({ pass }) => {
    const { onPersonDeleted } = await import('../server/sdk/friends.js');
    expect((await onPersonDeleted()) [0].code === 400 && (await onPersonDeleted(5))[0].code === 400, 'no person is 400');
    expect(ok(await onPersonDeleted('nobody-at-all'), 'a stranger').removed === 0, 'a person with nothing: zero removed');
    expect(ok(await onPersonDeleted('nobody-at-all'), 'again').removed === 0, 'twice is fine');
    const hook = (await import('../hooks/profiles-deleted.js')).default;
    await hook({ personId: 'nobody-at-all' });
    pass('onPersonDeleted');
  },

  'sdk.js exports everything the plan promises for friends, and the profiles part can reach it': async ({ pass }) => {
    for(const name of [
      'requestFriend', 'respondToFriendRequest', 'cancelFriendRequest', 'removeFriend', 'listFriends', 'areFriends', 'friendCount', 'block', 'unblock',
      'listBlocks', 'isBlocked', 'canContact', 'relationOf',
    ]){
      expect(typeof sdk[name] === 'function', `sdk.js should export ${name}`);
    }
    // Every part exports a function of this name for the profiles:deleted hook, so the root sdk.js (which re-exports all of them) cannot carry it
    expect(typeof (await import('../server/sdk/friends.js')).onPersonDeleted === 'function', 'server/sdk/friends.js exports onPersonDeleted for the hook');
    const relations = await import('../server/utils/profiles/relations.js');
    expect(await relations.friendsAvailable() === true, 'the profiles part sees the friends part');
    const ann = await makeUser('seam-a');
    const bob = await makeUser('seam-b');
    await befriend(ann, bob);
    expect(await relations.friends(ann.id, bob.id) === true && await relations.friendCountOf(ann.id) === 1, 'and reads friendships through the seam it already had');
    await block({ userId: ann.id, target: bob.id });
    expect(await relations.blocked(bob.id, ann.id) === true, 'and blocks');
    pass('sdk');
  },

  'the profile page gets its buttons through the locations Part A declared, and every file the part ships exists': async ({ pass }) => {
    const page = await readFile(path.join(root, 'public', 'u', '[username]', 'index.page.html'), 'utf8');
    const global = await readFile(path.join(root, 'public', 'friends-profile.global.html'), 'utf8');
    const contributions = [...global.matchAll(/<content\s([^>]*)>([\s\S]*?)<\/content>/g)].map(([, attributes, markup]) => ({
      location: /location="([^"]*)"/.exec(attributes)?.[1], markup: markup.trim(), attributes,
    }));
    const byLocation = Object.fromEntries(contributions.map(entry => [entry.location, entry]));

    for(const location of ['profile-view-scripts', 'profile-view-actions']){
      expect(page.includes(`<location name="${location}" />`), `the profile page declares ${location}`);
      expect(byLocation[location], `the friends part fills ${location}`);
    }
    expect(/<script type="module" src="\/profile\/components\/FriendActions\.js"><\/script>/.test(byLocation['profile-view-scripts'].markup), 'it loads its component in the scripts location, outside any element');
    expect(/<k-friend-actions slot="actions"><\/k-friend-actions>/.test(byLocation['profile-view-actions'].markup), 'and puts the element in the actions slot, naming the slot itself');
    expect(!/<div[^>]*slot=/.test(global), 'with no wrapper element');
    for(const entry of contributions){
      expect(/owner="kempo-profiles"/.test(entry.attributes) && /id="[^"]+"/.test(entry.attributes), 'each contribution has an id and its owner');
    }

    for(const file of [
      'public/friends/index.page.html', 'public/friends-sdk.js', 'public/components/FriendActions.js', 'public/components/FriendsManager.js',
      'public/api/friends/GET.js', 'public/api/blocks/GET.js', 'docs/friends.md',
    ]) expect(await exists(path.join(root, file)), `${file} should exist`);

    const friendsPage = await readFile(path.join(root, 'public', 'friends', 'index.page.html'), 'utf8');
    expect(friendsPage.includes('<k-friends-manager>'), 'the friends page uses the manager');
    pass('shape');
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
  : skipped('friends install');
