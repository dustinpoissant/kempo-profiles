import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, makeGuest, setConfig, resetConfig, installHooks, hookLog, expect, ok, refused, until, wait,
} from './helpers/harness.js';
import { purgeFriends, befriend, friendshipRows, friendshipRow, status, ageFriendship, ageRequestLog, blockRows } from './helpers/friends.js';
import {
  requestFriend, respondToFriendRequest, cancelFriendRequest, removeFriend, listFriends, areFriends, friendCount, isBlocked, block,
} from '../server/sdk/friends.js';
import { useNotifications } from '../server/utils/friends/notifications.js';
import { getNotifications } from 'kempo/server/sdk.js';

/*
  Friend requests and friendships through the SDK: every rule, every refusal, the limits, and the order things happen in.
*/

const DAY = 86400000;
const EVENTS = ['friends:requested', 'friends:accepted', 'friends:removed', 'friends:blocked', 'friends:unblocked'];

const fresh = async () => {
  await purgeData();
  await purgeFriends();
};

const suite = () => ({
  'a request waits for an answer, and shows on both sides': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    await installHooks(EVENTS);

    const sent = ok(await requestFriend({ from: ann.id, to: bob.id }), 'ann asks bob');
    expect(sent.status === 'pending', 'it waits');
    expect(!ok(await areFriends(ann.id, bob.id), 'areFriends') && ok(await friendCount(ann.id), 'count') === 0, 'a request is not a friendship');

    const outgoing = ok(await listFriends({ userId: ann.id, status: 'outgoing' }), 'ann outgoing');
    const incoming = ok(await listFriends({ userId: bob.id, status: 'incoming' }), 'bob incoming');
    expect(outgoing.length === 1 && outgoing[0].id === bob.id && incoming.length === 1 && incoming[0].id === ann.id, 'each sees the other, in the right list');
    expect(ok(await listFriends({ userId: ann.id, status: 'incoming' }), 'x').length === 0 && ok(await listFriends({ userId: bob.id, status: 'outgoing' }), 'y').length === 0, 'and not in the wrong one');
    expect(ok(await listFriends({ userId: ann.id }), 'friends').length === 0, 'neither is a friend yet');

    const accepted = ok(await respondToFriendRequest({ userId: bob.id, from: ann.id, accept: true }), 'bob accepts');
    expect(accepted.status === 'accepted', 'accepted');
    expect(ok(await areFriends(ann.id, bob.id), 'a') && ok(await areFriends(bob.id, ann.id), 'b'), 'friends, whichever way you ask');
    expect(ok(await friendCount(ann.id), 'c') === 1 && ok(await friendCount(bob.id), 'd') === 1, 'one friend each');
    expect((await friendshipRows()).length === 1, 'one row for the pair');
    expect(ok(await listFriends({ userId: ann.id }), 'f')[0].id === bob.id && ok(await listFriends({ userId: bob.id }), 'g')[0].id === ann.id, 'in each other\'s lists');
    expect(ok(await listFriends({ userId: bob.id, status: 'incoming' }), 'h').length === 0, 'and no longer waiting');

    await until(() => hookLog().length >= 2, 'the events');
    const [requested, accepted2] = hookLog();
    expect(requested.event === 'friends:requested' && requested.from === ann.id && requested.to === bob.id, 'friends:requested { from, to }');
    expect(accepted2.event === 'friends:accepted' && accepted2.from === ann.id && accepted2.to === bob.id, 'friends:accepted { from: who asked, to: who accepted }');
    pass('request, accept');
  },

  'every refusal of a request, with the status a route will answer': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const guest = await makeGuest();

    refused(await requestFriend({ from: ann.id, to: ann.id }), 400, 'to yourself');
    refused(await requestFriend({ from: ann.id }), 400, 'to nobody');
    refused(await requestFriend({ from: ann.id, to: 5 }), 400, 'to a number');
    refused(await requestFriend({ to: bob.id }), 400, 'from nobody');
    refused(await requestFriend({ from: guest.id, to: bob.id }), 403, 'from a guest');
    refused(await requestFriend({ from: ann.id, to: guest.id }), 404, 'to a guest');
    refused(await requestFriend({ from: ann.id, to: 'no-such-user' }), 404, 'to a stranger');
    refused(await requestFriend({ from: 'no-such-user', to: bob.id }), 404, 'from a stranger');
    expect((await friendshipRows()).length === 0, 'and none of that left a row');

    ok(await requestFriend({ from: ann.id, to: bob.id }), 'first');
    const again = refused(await requestFriend({ from: ann.id, to: bob.id }), 409, 'a second time');
    expect(/already sent/i.test(again.msg), `says it was sent, got "${again.msg}"`);
    expect((await friendshipRows()).length === 1, 'still one row');

    ok(await respondToFriendRequest({ userId: bob.id, from: ann.id, accept: true }), 'accept');
    expect(/already friends/i.test(refused(await requestFriend({ from: ann.id, to: bob.id }), 409, 'when friends').msg), 'friends already, said so');
    expect(/already friends/i.test(refused(await requestFriend({ from: bob.id, to: ann.id }), 409, 'the other way').msg), 'either way');

    await setConfig('friends_enabled', false);
    const off = refused(await requestFriend({ from: ann.id, to: (await makeUser('cy')).id }), 403, 'with friends off');
    expect(off.msg === 'Friends are turned off', `says so, got "${off.msg}"`);
    for(const [what, result] of [
      ['respond', await respondToFriendRequest({ userId: ann.id, from: bob.id, accept: true })],
      ['cancel', await cancelFriendRequest({ userId: ann.id, to: bob.id })],
      ['remove', await removeFriend({ userId: ann.id, friendId: bob.id })],
      ['list', await listFriends({ userId: ann.id })],
      ['block', await block({ userId: ann.id, target: bob.id })],
    ]) refused(result, 403, `${what} with friends off`);
    expect(ok(await areFriends(ann.id, bob.id), 'reads') === true && ok(await friendCount(ann.id), 'count') === 1, 'what exists still reads as it was');
    await resetConfig();
    pass('refusals');
  },

  'a request to someone who asked you accepts it, from either side of a decline': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cy = await makeUser('cy');
    await installHooks(EVENTS);

    ok(await requestFriend({ from: ann.id, to: bob.id }), 'ann asks');
    const back = ok(await requestFriend({ from: bob.id, to: ann.id }), 'bob asks back');
    expect(back.status === 'accepted' && await status(ann, bob) === 'accepted' && (await friendshipRows()).length === 1, 'the two wishes meet: one accepted row');
    await until(() => hookLog().some(entry => entry.event === 'friends:accepted'), 'accepted event');
    const event = hookLog().find(entry => entry.event === 'friends:accepted');
    expect(event.from === ann.id && event.to === bob.id, 'the one who asked first is `from`');

    // Declined, then the one who declined asks the other: also accepted
    ok(await requestFriend({ from: ann.id, to: cy.id }), 'ann asks cy');
    ok(await respondToFriendRequest({ userId: cy.id, from: ann.id, accept: false }), 'cy declines');
    expect(await status(ann, cy) === 'declined', 'remembered as declined');
    const changed = ok(await requestFriend({ from: cy.id, to: ann.id }), 'cy changes their mind');
    expect(changed.status === 'accepted' && await status(ann, cy) === 'accepted', 'asking back accepts');
    pass('reciprocal');
  },

  'answering: only the right person, only a request that waits, and a decline is silent': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cy = await makeUser('cy');
    const guest = await makeGuest();
    await installHooks(EVENTS);

    ok(await requestFriend({ from: ann.id, to: bob.id }), 'ask');
    refused(await respondToFriendRequest({ userId: ann.id, from: bob.id, accept: true }), 404, 'the one who asked cannot accept their own');
    refused(await respondToFriendRequest({ userId: cy.id, from: ann.id, accept: true }), 404, 'a third person cannot');
    refused(await respondToFriendRequest({ userId: bob.id, from: cy.id, accept: true }), 404, 'a request nobody made');
    refused(await respondToFriendRequest({ userId: bob.id, from: ann.id, accept: 'yes' }), 400, 'accept must be a boolean');
    refused(await respondToFriendRequest({ userId: bob.id, accept: true }), 400, 'from is required');
    refused(await respondToFriendRequest({ userId: guest.id, from: ann.id, accept: true }), 403, 'a guest');
    expect(await status(ann, bob) === 'pending', 'none of those changed it');

    const declined = ok(await respondToFriendRequest({ userId: bob.id, from: ann.id, accept: false }), 'bob declines');
    expect(declined.status === 'declined', 'declined');
    refused(await respondToFriendRequest({ userId: bob.id, from: ann.id, accept: true }), 404, 'a declined request cannot then be accepted: it must be asked again');
    expect(ok(await listFriends({ userId: bob.id, status: 'incoming' }), 'incoming').length === 0, 'it is gone for bob');
    const outgoing = ok(await listFriends({ userId: ann.id, status: 'outgoing' }), 'ann outgoing');
    expect(outgoing.length === 1 && outgoing[0].id === bob.id, 'to ann it still looks like it is waiting: nobody told them');
    const relation = await import('../server/sdk/friends.js').then(module => module.relationOf({ userId: ann.id, personId: bob.id }));
    expect(ok(relation, 'relation').request === 'sent', 'and the page says sent');
    await wait(60);
    expect(hookLog().every(entry => entry.event !== 'friends:accepted'), 'no accepted event');

    // Asking again: the same answer as for a request still waiting, until a day has gone by
    const early = refused(await requestFriend({ from: ann.id, to: bob.id }), 409, 'asking again at once');
    expect(/already sent/i.test(early.msg), 'it says what it would for a waiting request');
    await ageFriendship(ann, bob, DAY - 60000);
    refused(await requestFriend({ from: ann.id, to: bob.id }), 409, 'a minute short of a day');
    await ageFriendship(ann, bob, 120000);
    const later = ok(await requestFriend({ from: ann.id, to: bob.id }), 'a day later');
    expect(later.status === 'pending' && await status(ann, bob) === 'pending' && (await friendshipRows()).length === 1, 'waiting again, on the same row');
    expect(ok(await listFriends({ userId: bob.id, status: 'incoming' }), 'again')[0].id === ann.id, 'bob has it again');
    pass('answers');
  },

  'cancelling a request and removing a friend': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cy = await makeUser('cy');
    await installHooks(EVENTS);

    refused(await cancelFriendRequest({ userId: ann.id, to: bob.id }), 404, 'cancel what was never sent');
    ok(await requestFriend({ from: ann.id, to: bob.id }), 'ask');
    refused(await cancelFriendRequest({ userId: bob.id, to: ann.id }), 404, 'the one asked cannot cancel (they decline)');
    refused(await cancelFriendRequest({ userId: ann.id, to: cy.id }), 404, 'a request to someone else');
    expect(await status(ann, bob) === 'pending', 'still there');
    expect(ok(await cancelFriendRequest({ userId: ann.id, to: bob.id }), 'cancel').cancelled === true && await friendshipRow(ann, bob) === null, 'cancelled: the row is gone');
    expect(ok(await listFriends({ userId: bob.id, status: 'incoming' }), 'bob').length === 0, 'bob no longer has it');

    // A declined request can be cancelled too: the one who asked never knew
    ok(await requestFriend({ from: ann.id, to: bob.id }), 'again');
    ok(await respondToFriendRequest({ userId: bob.id, from: ann.id, accept: false }), 'declined');
    ok(await cancelFriendRequest({ userId: ann.id, to: bob.id }), 'cancel a declined one');
    expect(await friendshipRow(ann, bob) === null, 'gone');
    ok(await requestFriend({ from: ann.id, to: bob.id }), 'and can ask at once, nothing is remembered');

    refused(await cancelFriendRequest({ userId: ann.id }), 400, 'to is required');
    await befriend(cy, ann);
    refused(await cancelFriendRequest({ userId: cy.id, to: ann.id }), 404, 'a friendship is not a request');

    refused(await removeFriend({ userId: ann.id, friendId: bob.id }), 404, 'remove someone who is only a request');
    refused(await removeFriend({ userId: ann.id }), 400, 'friendId is required');
    refused(await removeFriend({ userId: ann.id, friendId: 'nobody' }), 404, 'a stranger');
    expect(ok(await removeFriend({ userId: ann.id, friendId: cy.id }), 'remove').removed === true, 'removed');
    expect(!ok(await areFriends(ann.id, cy.id), 'a') && ok(await friendCount(cy.id), 'c') === 0, 'no longer friends, for either');
    refused(await removeFriend({ userId: cy.id, friendId: ann.id }), 404, 'twice');
    await until(() => hookLog().some(entry => entry.event === 'friends:removed'), 'removed event');
    const event = hookLog().find(entry => entry.event === 'friends:removed');
    expect(event.userId === ann.id && event.friendId === cy.id, 'friends:removed { userId: who ended it, friendId }');
    ok(await requestFriend({ from: cy.id, to: ann.id }), 'and they can be asked again at once');
    pass('cancel, remove');
  },

  'max_friends: the one who asks, the one who accepts, and 0 for no limit': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cy = await makeUser('cy');
    const dee = await makeUser('dee');

    await setConfig('max_friends', 1);
    await befriend(ann, bob);
    const full = refused(await requestFriend({ from: ann.id, to: cy.id }), 409, 'ann is at the limit');
    expect(/limit of 1 friends/.test(full.msg) && /^You have/.test(full.msg), `says who is full, got "${full.msg}"`);

    // cy asks ann, who is full: the request can be made (cy has room) but ann cannot accept it
    ok(await requestFriend({ from: cy.id, to: ann.id }), 'cy may ask a full person');
    const cannot = refused(await respondToFriendRequest({ userId: ann.id, from: cy.id, accept: true }), 409, 'ann accepting');
    expect(/^You have/.test(cannot.msg), 'tells ann');
    expect(await status(cy, ann) === 'pending' && ok(await friendCount(ann.id), 'c') === 1, 'and it stays pending, count unchanged');
    // Asking back instead of accepting is the same thing
    refused(await requestFriend({ from: ann.id, to: cy.id }), 409, 'asking back from a full person');

    // dee has room, asks cy, who has room: fine. Then cy is full of dee.
    ok(await requestFriend({ from: dee.id, to: cy.id }), 'dee asks cy');
    ok(await respondToFriendRequest({ userId: cy.id, from: dee.id, accept: true }), 'cy accepts dee');
    refused(await requestFriend({ from: bob.id, to: dee.id }), 409, 'bob is full too');

    // 0 is no limit, and a lowered limit stops new friends without removing any
    const eve = await makeUser('eve');
    ok(await requestFriend({ from: eve.id, to: dee.id }), 'eve asks dee');
    await setConfig('max_friends', 0);
    ok(await requestFriend({ from: bob.id, to: dee.id }), 'with no limit bob may ask');
    ok(await respondToFriendRequest({ userId: dee.id, from: bob.id, accept: true }), 'and be accepted');
    ok(await respondToFriendRequest({ userId: dee.id, from: eve.id, accept: true }), 'any number of friends');
    expect(ok(await friendCount(bob.id), 'bob') === 2, 'bob has two friends, over the old limit');
    await setConfig('max_friends', 2);
    refused(await requestFriend({ from: bob.id, to: eve.id }), 409, 'bob is over the new limit of 2');
    ok(await requestFriend({ from: eve.id, to: cy.id }), 'while eve, with one friend, may still ask');
    pass('max');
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
  : skipped('friends requests');
