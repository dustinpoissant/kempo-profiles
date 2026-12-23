import { sql } from 'drizzle-orm';
import { mkdir, writeFile } from 'fs/promises';
import path from 'path';
import { createHook } from 'kempo/server/sdk.js';
import {
  databaseReachable, skipped, install, uninstall, purgeData, removeHooks, makeUser, setConfig, resetConfig, expect, ok, db, root,
} from './helpers/harness.js';
import { purgeFriends, friendshipRows, blockRows, kempoFriendRequestLog, kempoFriendship, kempoBlock } from './helpers/friends.js';
import { requestFriend, respondToFriendRequest, cancelFriendRequest, block, friendCount } from '../server/sdk/friends.js';
import { insertPending, insertBlock } from '../server/utils/friends/store.js';

/*
  Things that happen at the same moment. The unit tier runs on one in-process database connection, so queries queue; what these prove is
  that the outcome is one of the legitimate ones whatever the order, and the index test proves the database itself refuses a duplicate,
  which is what holds on a real server with many connections.
*/

const fresh = async () => {
  await purgeData();
  await purgeFriends();
};

const codes = results => results.map(([error]) => (error ? error.code : 200));

const suite = () => ({
  'the database itself refuses a second row for a pair, and a second block': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    expect(await insertPending({ from: ann.id, to: bob.id }), 'the first request');
    expect(await insertPending({ from: bob.id, to: ann.id }) === null, 'the opposite request is the same pair: nothing inserted');
    expect(await insertBlock({ blockerId: ann.id, blockedId: bob.id }) && await insertBlock({ blockerId: ann.id, blockedId: bob.id }) === null, 'the same block twice');
    expect(await insertBlock({ blockerId: bob.id, blockedId: ann.id }), 'the opposite block is a different row');

    let error = null;
    try {
      await db.insert(kempoFriendship).values({ id: 'dup', userLow: [ann.id, bob.id].sort()[0], userHigh: [ann.id, bob.id].sort()[1], status: 'pending', requestedBy: ann.id, createdAt: new Date() });
    } catch(thrown) { error = thrown; }
    expect(error && JSON.stringify([error.code, error.cause?.code]).includes('23505'), 'a duplicate pair is a unique violation');
    error = null;
    try {
      await db.insert(kempoBlock).values({ id: 'dup', blockerId: ann.id, blockedId: bob.id, createdAt: new Date() });
    } catch(thrown) { error = thrown; }
    expect(error && JSON.stringify([error.code, error.cause?.code]).includes('23505'), 'a duplicate block is a unique violation');
    pass('indexes');
  },

  'the same request sent six times at once makes one request': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const results = await Promise.all(Array.from({ length: 6 }, () => requestFriend({ from: ann.id, to: bob.id })));
    expect(codes(results).filter(code => code === 200).length === 1 && codes(results).filter(code => code === 409).length === 5, `one wins, five are told it was sent, got ${codes(results)}`);
    expect((await friendshipRows()).length === 1, 'one row');
    expect((await db.select().from(kempoFriendRequestLog)).length === 1, 'and it counted once against the day');
    pass('duplicate request');
  },

  'two people asking each other at once end up friends, once': async ({ pass }) => {
    await fresh();
    for(let round = 0; round < 5; round++){
      const ann = await makeUser(`ann${round}`);
      const bob = await makeUser(`bob${round}`);
      const results = await Promise.all([requestFriend({ from: ann.id, to: bob.id }), requestFriend({ from: bob.id, to: ann.id })]);
      const statuses = results.map(([error, data]) => (error ? `error ${error.code}` : data.status)).sort();
      expect(statuses.join() === 'accepted,pending', `one asks, the other answers by asking: got ${statuses}`);
    }
    const rows = await friendshipRows();
    expect(rows.length === 5 && rows.every(row => row.status === 'accepted'), 'five accepted pairs, one row each');
    pass('opposite requests');
  },

  'the last seat: two accepts at once, room for one': async ({ pass }) => {
    await fresh();
    await setConfig('max_friends', 1);
    const target = await makeUser('target');
    const first = await makeUser('first');
    const second = await makeUser('second');
    ok(await requestFriend({ from: first.id, to: target.id }), 'first asks');
    ok(await requestFriend({ from: second.id, to: target.id }), 'second asks');
    const results = await Promise.all([
      respondToFriendRequest({ userId: target.id, from: first.id, accept: true }),
      respondToFriendRequest({ userId: target.id, from: second.id, accept: true }),
    ]);
    expect(codes(results).sort().join() === '200,409', `one wins and one is told the limit, got ${codes(results)}`);
    expect(ok(await friendCount(target.id), 'count') === 1, 'one friend, never two');
    await resetConfig();
    pass('last seat');
  },

  'the last seat on the other side: one person asked by many, each accepting at once': async ({ pass }) => {
    await fresh();
    await setConfig('max_friends', 2);
    const star = await makeUser('star');
    const fans = [];
    for(let index = 0; index < 5; index++) fans.push(await makeUser(`fan${index}`));
    for(const fan of fans) ok(await requestFriend({ from: fan.id, to: star.id }), 'asks');
    const results = await Promise.all(fans.map(fan => respondToFriendRequest({ userId: star.id, from: fan.id, accept: true })));
    expect(codes(results).filter(code => code === 200).length === 2, `exactly two seats, got ${codes(results)}`);
    expect(ok(await friendCount(star.id), 'count') === 2, 'two friends');
    await resetConfig();
    pass('many accepts');
  },

  'accepting while the other cancels or declines, and a block while a request lands: one outcome, consistent': async ({ pass }) => {
    await fresh();
    for(let round = 0; round < 4; round++){
      const ann = await makeUser(`a${round}`);
      const bob = await makeUser(`b${round}`);
      ok(await requestFriend({ from: ann.id, to: bob.id }), 'ask');
      const [accept, cancel] = await Promise.all([respondToFriendRequest({ userId: bob.id, from: ann.id, accept: true }), cancelFriendRequest({ userId: ann.id, to: bob.id })]);
      expect((accept[0] === null) !== (cancel[0] === null), `exactly one of accept and cancel wins, got ${codes([accept, cancel])}`);
      const row = (await friendshipRows()).find(entry => [entry.userLow, entry.userHigh].includes(ann.id));
      expect(accept[0] === null ? row?.status === 'accepted' : row === undefined, 'and the stored state is the winner\'s');
    }
    for(let round = 0; round < 4; round++){
      const ann = await makeUser(`c${round}`);
      const bob = await makeUser(`d${round}`);
      ok(await requestFriend({ from: ann.id, to: bob.id }), 'ask');
      const [accept, decline] = await Promise.all([respondToFriendRequest({ userId: bob.id, from: ann.id, accept: true }), respondToFriendRequest({ userId: bob.id, from: ann.id, accept: false })]);
      expect((accept[0] === null) !== (decline[0] === null), 'one answer wins');
    }
    for(let round = 0; round < 6; round++){
      const ann = await makeUser(`e${round}`);
      const bob = await makeUser(`f${round}`);
      const calls = [requestFriend({ from: ann.id, to: bob.id }), block({ userId: bob.id, target: ann.id })];
      if(round % 2) calls.reverse();
      await Promise.all(calls);
      expect(!(await friendshipRows()).some(row => [row.userLow, row.userHigh].includes(ann.id)), 'whichever came first, a block leaves no friendship or request');
    }
    expect((await blockRows()).length === 6, 'and the blocks stand');
    pass('races');
  },

  'a block that lands between the checks and the write still wins (the request is checked again under the lock)': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    // The guard hook runs after the first block check and before the request is written: here it is the moment bob blocks ann.
    const dir = path.join(root, 'tests', '.tmp-hooks');
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, 'block-in-between.js');
    await writeFile(file, [
      "export default async ({ from, to }) => {",
      "  const { block } = await import('../../server/sdk/friends.js');",
      "  await block({ userId: to, target: from });",
      "};",
    ].join(String.fromCharCode(10)));
    const [hookError] = await createHook({ owner: 'kempo-profiles-test-hooks', event: 'profiles:before_contact', callback: file });
    expect(!hookError, 'the hook is made');

    const result = await requestFriend({ from: ann.id, to: bob.id });
    expect(result[0]?.code === 404, `the request is refused as "cannot be found", got ${JSON.stringify(result)}`);
    expect((await friendshipRows()).length === 0 && (await blockRows()).length === 1, 'no request was stored behind the block');
    await removeHooks();
    pass('block between checks');
  },

  'the daily limit holds when many requests are made at once': async ({ pass }) => {
    await fresh();
    await setConfig('friend_requests_per_day', 3);
    const ann = await makeUser('ann');
    const others = [];
    for(let index = 0; index < 8; index++) others.push(await makeUser(`o${index}`));
    const results = await Promise.all(others.map(other => requestFriend({ from: ann.id, to: other.id })));
    expect(codes(results).filter(code => code === 200).length === 3 && codes(results).filter(code => code === 429).length === 5, `exactly three get through, got ${codes(results)}`);
    expect((await db.select().from(kempoFriendRequestLog)).length === 3, 'three logged');
    await resetConfig();
    pass('daily limit');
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
      await resetConfig().catch(() => {});
      await uninstall();
      pass('removed');
    },
  }
  : skipped('friends concurrency');
