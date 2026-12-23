import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, resetConfig, expect, ok, refused, callRoute, asUser, setConfig,
} from './helpers/harness.js';
import { purgeFriends, befriend, status } from './helpers/friends.js';
import { requestFriend, respondToFriendRequest, cancelFriendRequest, block } from '../server/sdk/friends.js';
import { useNotifications } from '../server/utils/friends/notifications.js';
import { updateProfile } from '../server/sdk/profiles.js';
import * as kempo from 'kempo/server/sdk.js';
import { eq } from 'drizzle-orm';
import { db } from './helpers/harness.js';

/*
  The notification a friend request raises, its Accept and Decline buttons, and what happens when kempo has no notifications or they
  fail. The buttons are the routes the notification names, called as the person who pressed them.
*/

const fresh = async () => {
  useNotifications(null);
  await purgeData();
  await purgeFriends();
};

const mine = async (user, status = 'active') => {
  const [error, result] = await kempo.getNotifications({ userId: user.id, status });
  expect(!error, `getNotifications failed: ${JSON.stringify(error)}`);
  return result.notifications.filter(entry => entry.owner === 'kempo-profiles');
};

const suite = () => ({
  'a request raises one notification for the person asked, with Accept and Decline that call the API': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann', { name: 'Ann Able' });
    const bob = await makeUser('bob');
    ok(await requestFriend({ from: ann.id, to: bob.id }), 'ask');

    const [note, ...rest] = await mine(bob);
    expect(note && rest.length === 0, 'bob has one notification');
    expect(note.owner === 'kempo-profiles' && note.type === 'notice' && note.title === 'Friend request', `a notice titled Friend request, got ${note.type} ${note.title}`);
    expect(note.message === 'Ann Able wants to be your friend.', `says who, got "${note.message}"`);
    const [stored] = await db.select().from(kempo.schema.notification).where(eq(kempo.schema.notification.id, note.id));
    expect(stored.dedupeKey === `friend-request:${ann.id}:${bob.id}`, 'keyed by (sender, recipient)');
    const [accept, decline, view] = note.actions;
    expect(accept.label === 'Accept' && accept.api.method === 'POST' && accept.api.url === `/profile/api/friends/requests/${encodeURIComponent(ann.id)}/accept`, `Accept calls the accept route, got ${JSON.stringify(accept)}`);
    expect(decline.label === 'Decline' && decline.api.method === 'POST' && decline.api.url === `/profile/api/friends/requests/${encodeURIComponent(ann.id)}/decline`, 'Decline calls the decline route');
    expect(view.label === 'View profile' && view.href.startsWith('/profile/u/'), 'and a link to the profile');
    expect(!JSON.stringify(note).includes(bob.email) && !JSON.stringify(note).includes(ann.email), 'no email in it');
    expect((await mine(ann)).length === 0, 'the one who asked has none');

    // The buttons' URLs are real routes: press Accept as bob
    const url = new URL(accept.api.url, 'http://x');
    const params = { userId: decodeURIComponent(url.pathname.split('/').at(-2)) };
    const pressed = await callRoute('friends/requests/[userId]/accept/POST.js', { ...asUser(bob), params });
    expect(pressed.status === 200 && await status(ann, bob) === 'accepted', 'pressing Accept accepts');
    pass('raised');
  },

  'answering or cancelling removes it, and accepting tells the one who asked': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob', { name: 'Bob Baker' });
    const cy = await makeUser('cy');

    ok(await requestFriend({ from: ann.id, to: bob.id }), 'ask');
    expect((await mine(bob)).length === 1, 'waiting');
    ok(await respondToFriendRequest({ userId: bob.id, from: ann.id, accept: true }), 'accept');
    expect((await mine(bob)).length === 0, 'it left bob\'s list');
    const history = await mine(bob, 'all');
    expect(history.length === 1 && history[0].status !== 'pending', 'but is in his history, acknowledged and dismissed');
    const told = await mine(ann);
    expect(told.length === 1 && told[0].title === 'Friend request accepted' && told[0].message === 'Bob Baker accepted your friend request.', `ann is told, got ${JSON.stringify(told.map(entry => entry.message))}`);
    expect(told[0].actions[0].href === '/profile/friends/', 'with a link to the friends page');

    // Declined: removed for bob, and ann hears nothing
    ok(await requestFriend({ from: cy.id, to: bob.id }), 'cy asks');
    expect((await mine(bob)).length === 1, 'waiting');
    ok(await respondToFriendRequest({ userId: bob.id, from: cy.id, accept: false }), 'decline');
    expect((await mine(bob)).length === 0 && (await mine(cy)).length === 0, 'removed, and cy is told nothing');

    // Cancelled
    const dee = await makeUser('dee');
    ok(await requestFriend({ from: dee.id, to: bob.id }), 'dee asks');
    ok(await cancelFriendRequest({ userId: dee.id, to: bob.id }), 'cancels');
    expect((await mine(bob)).length === 0, 'the notification is gone when it is cancelled');

    // A request sent again after being answered raises it again
    ok(await requestFriend({ from: dee.id, to: bob.id }), 'dee asks again');
    expect((await mine(bob)).length === 1, 'raised again');
    ok(await block({ userId: bob.id, target: dee.id }), 'bob blocks dee');
    expect((await mine(bob)).length === 0, 'a block removes it');

    // The two asking each other: nothing is left waiting
    const eve = await makeUser('eve');
    ok(await requestFriend({ from: eve.id, to: bob.id }), 'eve asks bob');
    ok(await requestFriend({ from: bob.id, to: eve.id }), 'bob asks eve');
    expect((await mine(bob)).filter(entry => entry.title === 'Friend request').length === 0, 'the request is cleared when they meet');
    expect((await mine(eve)).some(entry => entry.title === 'Friend request accepted'), 'and eve is told it was accepted');
    pass('removed');
  },

  'the same request sent again re-opens one notification, not two': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    ok(await requestFriend({ from: ann.id, to: bob.id }), 'ask');
    ok(await cancelFriendRequest({ userId: ann.id, to: bob.id }), 'cancel');
    ok(await requestFriend({ from: ann.id, to: bob.id }), 'ask again');
    ok(await respondToFriendRequest({ userId: bob.id, from: ann.id, accept: false }), 'declined');
    await updateProfile({ personId: ann.id, displayName: 'Annie' });
    const all = await mine(bob, 'all');
    expect(all.length === 1, `one notification row for the pair, got ${all.length}`);
    pass('deduped');
  },

  'a kempo without notifications, or with failing ones, still has friends': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cy = await makeUser('cy');

    useNotifications({});
    ok(await requestFriend({ from: ann.id, to: bob.id }), 'a request with no notification functions at all');
    ok(await respondToFriendRequest({ userId: bob.id, from: ann.id, accept: true }), 'and the answer');
    expect(await status(ann, bob) === 'accepted', 'works');
    expect((await mine(bob, 'all')).length === 0, 'and nothing was raised');

    const logged = [];
    const original = console.error;
    console.error = (...args) => logged.push(args.join(' '));
    try {
      useNotifications({
        createNotification: async () => { throw new Error('the notification service is down'); },
        markAcknowledged: async () => { throw new Error('down'); },
        deleteNotification: async () => { throw new Error('down'); },
      });
      ok(await requestFriend({ from: cy.id, to: ann.id }), 'a request when raising throws');
      ok(await respondToFriendRequest({ userId: ann.id, from: cy.id, accept: true }), 'an answer when raising throws');
      useNotifications({ createNotification: async () => [{ code: 500, msg: 'no' }, null] });
      const dee = await makeUser('dee');
      ok(await requestFriend({ from: dee.id, to: ann.id }), 'a request when raising answers an error');
    } finally {
      console.error = original;
    }
    expect(await status(cy, ann) === 'accepted', 'the friendship stands');
    expect(logged.some(line => line.includes('the notification service is down')), 'the failure is logged');
    expect(logged.every(line => !line.includes(ann.token)), 'and says nothing private');
    useNotifications(null);
    pass('guarded');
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
      useNotifications(null);
      await resetConfig().catch(() => {});
      await uninstall();
      pass('removed');
    },
  }
  : skipped('friends notifications');
