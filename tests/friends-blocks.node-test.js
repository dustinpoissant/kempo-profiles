import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, makeGuest, setConfig, resetConfig, installHooks, hookLog, callRoute, asUser, expect, ok, refused, until, wait,
} from './helpers/harness.js';
import { purgeFriends, befriend, friendshipRows, friendshipRow, status, blockRows, ageRequestLog } from './helpers/friends.js';
import {
  requestFriend, respondToFriendRequest, cancelFriendRequest, removeFriend, listFriends, listBlocks, areFriends, friendCount, isBlocked, block, unblock, relationOf,
} from '../server/sdk/friends.js';
import { getPeople, getProfile, findByUsername, searchPeople, updateProfile } from '../server/sdk/profiles.js';

/*
  Blocks, and everything a block touches: friendships and requests, cards, search, profile pages. Plus the daily request limit, which
  is about the same abuse.
*/

const EVENTS = ['friends:requested', 'friends:accepted', 'friends:removed', 'friends:blocked', 'friends:unblocked'];

const fresh = async () => {
  await purgeData();
  await purgeFriends();
};

const NOT_FOUND = 'That person cannot be found';

const suite = () => ({
  'blocking: every refusal, and it is idempotent': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const guest = await makeGuest();
    await installHooks(EVENTS);

    refused(await block({ userId: ann.id, target: ann.id }), 400, 'blocking yourself');
    refused(await block({ userId: ann.id }), 400, 'blocking nobody');
    refused(await block({ userId: ann.id, target: 7 }), 400, 'blocking a number');
    refused(await block({ userId: guest.id, target: bob.id }), 403, 'a guest blocking');
    refused(await block({ userId: ann.id, target: guest.id }), 404, 'blocking a guest');
    refused(await block({ userId: ann.id, target: 'nobody' }), 404, 'blocking a stranger');
    expect((await blockRows()).length === 0, 'none of that blocked anyone');

    const first = ok(await block({ userId: ann.id, target: bob.id }), 'block');
    expect(first.blocked === true && first.alreadyBlocked === false, 'blocked');
    const second = ok(await block({ userId: ann.id, target: bob.id }), 'block again');
    expect(second.alreadyBlocked === true && (await blockRows()).length === 1, 'again changes nothing, and is not an error');
    await until(() => hookLog().some(entry => entry.event === 'friends:blocked'), 'the event');
    await wait(50);
    expect(hookLog().filter(entry => entry.event === 'friends:blocked').length === 1, 'the event fires once, not for the repeat');
    const event = hookLog().find(entry => entry.event === 'friends:blocked');
    expect(event.blockerId === ann.id && event.blockedId === bob.id, 'friends:blocked { blockerId, blockedId }');

    refused(await unblock({ userId: bob.id, target: ann.id }), 404, 'bob has not blocked ann');
    refused(await unblock({ userId: ann.id }), 400, 'unblock nobody');
    refused(await unblock({ userId: guest.id, target: bob.id }), 403, 'a guest unblocking');
    expect(ok(await unblock({ userId: ann.id, target: bob.id }), 'unblock').blocked === false && (await blockRows()).length === 0, 'unblocked');
    refused(await unblock({ userId: ann.id, target: bob.id }), 404, 'twice');
    await until(() => hookLog().some(entry => entry.event === 'friends:unblocked'), 'unblock event');
    pass('block refusals');
  },

  'a block works both ways, in storage one and in effect two': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cy = await makeUser('cy');
    ok(await block({ userId: ann.id, target: bob.id }), 'ann blocks bob');

    expect(ok(await isBlocked(ann.id, bob.id), 'a') === true && ok(await isBlocked(bob.id, ann.id), 'b') === true, 'blocked whichever way you ask');
    expect(ok(await isBlocked(ann.id, cy.id), 'c') === false && ok(await isBlocked(ann.id, ann.id), 'd') === false, 'nobody else, and not oneself');
    expect(ok(await isBlocked(ann.id, (await makeGuest()).id), 'e') === false && ok(await isBlocked(ann.id, null), 'f') === false, 'a guest or nobody is never blocked');

    // The one who blocked cannot ask either; the one blocked cannot ask. Both get the answer for "no such person".
    const byBlocker = refused(await requestFriend({ from: ann.id, to: bob.id }), 404, 'the blocker asking');
    const byBlocked = refused(await requestFriend({ from: bob.id, to: ann.id }), 404, 'the blocked asking');
    expect(byBlocker.msg === NOT_FOUND && byBlocked.msg === NOT_FOUND, `both are told "${NOT_FOUND}"`);
    expect(!/block/i.test(byBlocker.msg + byBlocked.msg), 'neither is told about a block');
    const strangerAnswer = refused(await requestFriend({ from: bob.id, to: 'nobody' }), 404, 'a stranger');
    expect(strangerAnswer.msg === byBlocked.msg, 'the same words as for no such person at all');
    expect((await friendshipRows()).length === 0, 'and nothing was stored');

    // Only the blocker sees the block
    expect(ok(await listBlocks({ userId: ann.id }), 'ann list').map(card => card.id).join() === bob.id, 'ann sees bob');
    expect(ok(await listBlocks({ userId: bob.id }), 'bob list').length === 0, 'bob sees no block');
    expect(ok(await relationOf({ userId: ann.id, personId: bob.id }), 'rel').blocked === true, 'the blocker is told they blocked');
    refused(await relationOf({ userId: bob.id, personId: ann.id }), 404, 'the blocked is told nothing: not found');
    pass('both ways');
  },

  'blocking ends a friendship and every request, and unblocking does not bring them back': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cy = await makeUser('cy');
    const dee = await makeUser('dee');
    await installHooks(EVENTS);

    await befriend(ann, bob);
    ok(await requestFriend({ from: cy.id, to: ann.id }), 'cy asks ann');
    ok(await requestFriend({ from: ann.id, to: dee.id }), 'ann asks dee');

    ok(await block({ userId: ann.id, target: bob.id }), 'ann blocks her friend');
    expect(await friendshipRow(ann, bob) === null && !ok(await areFriends(ann.id, bob.id), 'a') && ok(await friendCount(ann.id), 'n') === 0, 'no longer friends');
    await until(() => hookLog().some(entry => entry.event === 'friends:removed'), 'removed event');
    const removed = hookLog().find(entry => entry.event === 'friends:removed');
    expect(removed.userId === ann.id && removed.friendId === bob.id && removed.reason === 'blocked', 'friends:removed says it was a block');

    ok(await block({ userId: ann.id, target: cy.id }), 'ann blocks cy who asked her');
    expect(await friendshipRow(ann, cy) === null && ok(await listFriends({ userId: ann.id, status: 'incoming' }), 'in').length === 0, 'the request is gone');
    ok(await block({ userId: dee.id, target: ann.id }), 'dee blocks ann, whom ann asked');
    expect(await friendshipRow(ann, dee) === null && ok(await listFriends({ userId: ann.id, status: 'outgoing' }), 'out').length === 0, 'the request she sent is gone');
    // A declined request is also removed by a block
    ok(await requestFriend({ from: bob.id, to: dee.id }), 'bob asks dee');
    ok(await respondToFriendRequest({ userId: dee.id, from: bob.id, accept: false }), 'declined');
    ok(await block({ userId: bob.id, target: dee.id }), 'bob blocks dee');
    expect(await friendshipRow(bob, dee) === null, 'no row left at all');

    ok(await unblock({ userId: ann.id, target: bob.id }), 'unblock');
    expect(await friendshipRow(ann, bob) === null && !ok(await areFriends(ann.id, bob.id), 'af'), 'unblocking does not restore the friendship');
    ok(await requestFriend({ from: ann.id, to: bob.id }), 'they must ask again');
    expect(await status(ann, bob) === 'pending', 'and it starts as a request');
    pass('block ends things');
  },

  'a block hides each from the other: cards, lookups, search and profile pages': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann', { name: 'Ann Able' });
    const bob = await makeUser('bob', { name: 'Bob Baker' });
    const cy = await makeUser('cy', { name: 'Cy Clark' });
    for(const person of [ann, bob, cy]) ok(await updateProfile({ personId: person.id, discoverable: true }), 'discoverable');
    ok(await block({ userId: ann.id, target: bob.id }), 'ann blocks bob');
    const annUsername = ok(await getProfile(ann.id, { viewer: ann.id }), 'ann').username;
    const bobUsername = ok(await getProfile(bob.id, { viewer: bob.id }), 'bob').username;

    // Cards: a placeholder for whoever the viewer has a block with, both ways
    const bobSees = ok(await getPeople([ann.id, cy.id], { viewer: bob.id }), 'bob sees');
    expect(bobSees[0].displayName === 'Someone' && bobSees[0].username === null && bobSees[0].profileUrl === null, 'bob sees ann as a placeholder');
    expect(bobSees[1].displayName === 'Cy Clark', 'and cy as cy');
    const annSees = ok(await getPeople([bob.id], { viewer: ann.id }), 'ann sees');
    expect(annSees[0].displayName === 'Someone', 'ann sees bob as a placeholder too');
    expect(ok(await getPeople([ann.id, bob.id]), 'no viewer').every(card => card.displayName !== 'Someone'), 'with no viewer nothing is hidden: the server asking for cards');

    // Exact lookups
    expect(refused(await findByUsername(annUsername, { viewer: bob.id }), 404, 'bob finds ann').msg === NOT_FOUND, 'bob cannot find ann by username');
    refused(await findByUsername(bobUsername, { viewer: ann.id }), 404, 'ann finds bob');
    expect(ok(await findByUsername(annUsername, { viewer: cy.id }), 'cy finds ann').id === ann.id, 'but cy can');
    expect(ok(await findByUsername('nobody_here_1', { viewer: cy.id }).then(result => [null, result[0]?.code ?? 0]), 'x') === 404, 'and a name nobody has is the same 404');

    // Search
    expect(ok(await searchPeople({ query: 'Ann', viewer: bob.id }), 's1').length === 0, 'bob\'s search does not find ann');
    expect(ok(await searchPeople({ query: 'Bob', viewer: ann.id }), 's2').length === 0, 'ann\'s search does not find bob');
    expect(ok(await searchPeople({ query: 'Ann', viewer: cy.id }), 's3').map(card => card.id).join() === ann.id, 'cy\'s does');

    // Profile pages, through the SDK and the route
    refused(await getProfile(ann.id, { viewer: bob.id }), 404, 'bob opens ann');
    refused(await getProfile(bob.id, { viewer: ann.id }), 404, 'ann opens bob');
    expect(ok(await getProfile(ann.id, { viewer: cy.id }), 'cy opens ann').username === annUsername, 'cy opens ann');
    expect((await callRoute('profiles/[personId]/GET.js', { ...asUser(bob), params: { personId: ann.id } })).status === 404, 'the route says 404 to bob');
    expect((await callRoute('people/by-username/[username]/GET.js', { ...asUser(bob), params: { username: annUsername } })).status === 404, 'and the username route');
    const people = (await callRoute('people/GET.js', { ...asUser(bob), query: { ids: `${ann.id},${cy.id}` } })).body.people;
    expect(people[0].displayName === 'Someone' && people[1].displayName === 'Cy Clark', 'and the cards route hides ann');

    // Lifting the block lifts all of it
    ok(await unblock({ userId: ann.id, target: bob.id }), 'unblock');
    expect(ok(await getProfile(ann.id, { viewer: bob.id }), 'bob opens ann again').id === ann.id, 'bob can open ann again');
    expect(ok(await searchPeople({ query: 'Ann', viewer: bob.id }), 's4').length === 1, 'and find her');
    pass('hidden');
  },

  'friends-only profiles open for friends, and close again when the friendship ends': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann', { name: 'Ann Able' });
    const bob = await makeUser('bob');
    const cy = await makeUser('cy');
    ok(await updateProfile({ personId: ann.id, visibility: 'friends', bio: 'Only for friends' }), 'ann: friends only');

    refused(await getProfile(ann.id, { viewer: bob.id }), 404, 'a stranger');
    expect(ok(await getPeople([ann.id], { viewer: bob.id }), 'card')[0].profileUrl === null, 'no link for a stranger');
    ok(await requestFriend({ from: bob.id, to: ann.id }), 'asks');
    refused(await getProfile(ann.id, { viewer: bob.id }), 404, 'a request is not enough');

    ok(await respondToFriendRequest({ userId: ann.id, from: bob.id, accept: true }), 'accepted');
    const seen = ok(await getProfile(ann.id, { viewer: bob.id }), 'a friend');
    expect(seen.bio === 'Only for friends' && seen.friendCount === 1, 'a friend reads the bio, and the count');
    expect(ok(await getPeople([ann.id], { viewer: bob.id }), 'card2')[0].profileUrl !== null, 'and gets the link');
    refused(await getProfile(ann.id, { viewer: cy.id }), 404, 'cy is still a stranger');

    ok(await removeFriend({ userId: bob.id, friendId: ann.id }), 'removed');
    refused(await getProfile(ann.id, { viewer: bob.id }), 404, 'closed again');
    pass('friends only');
  },

  'friend_requests_per_day: counted when sent, however the request ended': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const people = [];
    for(const label of ['b1', 'b2', 'b3', 'b4']) people.push(await makeUser(label));
    await setConfig('friend_requests_per_day', 2);

    ok(await requestFriend({ from: ann.id, to: people[0].id }), 'one');
    ok(await cancelFriendRequest({ userId: ann.id, to: people[0].id }), 'cancelled');
    ok(await requestFriend({ from: ann.id, to: people[0].id }), 'two (the cancelled one counted)');
    const over = refused(await requestFriend({ from: ann.id, to: people[1].id }), 429, 'three');
    expect(/too many/i.test(over.msg), `says why, got "${over.msg}"`);
    expect((await friendshipRows()).length === 1, 'nothing stored for the refused one');

    // Answering what you were asked is not asking
    ok(await requestFriend({ from: people[2].id, to: ann.id }), 'someone asks ann');
    ok(await respondToFriendRequest({ userId: ann.id, from: people[2].id, accept: true }), 'she accepts at the limit');
    // And neither is asking someone who already asked you
    ok(await requestFriend({ from: people[3].id, to: ann.id }), 'another asks ann');
    expect(ok(await requestFriend({ from: ann.id, to: people[3].id }), 'asking back').status === 'accepted', 'asking back at the limit accepts');

    // Another person is not held up by ann's day
    ok(await requestFriend({ from: people[0].id, to: people[1].id }), 'someone else may ask');

    // A day later
    await ageRequestLog(ann.id, 86400000 + 5000);
    ok(await requestFriend({ from: ann.id, to: people[1].id }), 'a day later');

    await setConfig('friend_requests_per_day', 0);
    const many = [];
    for(let index = 0; index < 5; index++) many.push(await makeUser(`m${index}`));
    for(const person of many) ok(await requestFriend({ from: ann.id, to: person.id }), 'unlimited');
    pass('per day');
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
  : skipped('friends blocks');
