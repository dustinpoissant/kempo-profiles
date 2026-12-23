import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, makeGuest, setConfig, resetConfig, grantUsers, revokeUsers, grantGuests, revokeGuests,
  callRoute, asUser, asGuest, expect, ok,
} from './helpers/harness.js';
import { purgeFriends, befriend, status, friendshipRows, blockRows } from './helpers/friends.js';
import { requestFriend } from '../server/sdk/friends.js';
import { updateProfile } from '../server/sdk/profiles.js';

/*
  The HTTP layer, with fake request objects as kempo-server hands them over. Every route is asked as nobody, as a guest, as a restricted
  guest, as a member without the permission, and as one who has it; then for its answers.
*/

const NOBODY = { cookies: {} };
const encoded = value => encodeURIComponent(value);

const ROUTES = [
  { file: 'friends/GET.js', permission: 'friends:manage', options: () => ({}) },
  { file: 'friends/[userId]/DELETE.js', permission: 'friends:manage', options: other => ({ params: { userId: other } }) },
  { file: 'friends/requests/POST.js', permission: 'friends:request', options: other => ({ body: { userId: other } }) },
  { file: 'friends/requests/[userId]/DELETE.js', permission: 'friends:manage', options: other => ({ params: { userId: other } }) },
  { file: 'friends/requests/[userId]/accept/POST.js', permission: 'friends:manage', options: other => ({ params: { userId: other } }) },
  { file: 'friends/requests/[userId]/decline/POST.js', permission: 'friends:manage', options: other => ({ params: { userId: other } }) },
  { file: 'friends/relation/[personId]/GET.js', permission: 'friends:manage', alternatives: ['friends:request', 'blocks:manage'], options: other => ({ params: { personId: other } }) },
  { file: 'blocks/GET.js', permission: 'blocks:manage', options: () => ({}) },
  { file: 'blocks/[userId]/PUT.js', permission: 'blocks:manage', options: other => ({ params: { userId: other } }) },
  { file: 'blocks/[userId]/DELETE.js', permission: 'blocks:manage', options: other => ({ params: { userId: other } }) },
];

const fresh = async () => {
  await purgeData();
  await purgeFriends();
};

const suite = () => ({
  'every route: nobody is 401, a guest 403, a member without the permission 403, and friends turned off 403': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const guest = await makeGuest();
    await grantGuests('friends:manage'); await grantGuests('friends:request'); await grantGuests('blocks:manage');

    for(const { file, permission, alternatives = [], options } of ROUTES){
      const call = (who, extra = {}) => callRoute(file, { ...who, ...options(bob.id), ...extra });

      expect((await call(NOBODY)).status === 401, `${file}: nobody is 401`);
      const asGuestResult = await call(asGuest(guest));
      expect(asGuestResult.status === 403 && /sign in/i.test(asGuestResult.body.error), `${file}: a guest is 403 and told to sign in, even if the site gave guests the permission, got ${asGuestResult.status} ${JSON.stringify(asGuestResult.body)}`);
      expect((await call(asGuest(guest, { restricted: true }))).status === 403, `${file}: a restricted guest is 403`);
      expect((await call({ cookies: { session_token: 'not-a-session' } })).status === 401, `${file}: a login that is not one is 401`);

      for(const name of [permission, ...alternatives]) await revokeUsers(name);
      const denied = await call(asUser(ann));
      expect(denied.status === 403 && denied.body.error === 'Insufficient permissions', `${file}: a member without ${permission} is 403, got ${denied.status} ${JSON.stringify(denied.body)}`);
      await grantUsers(permission);
      for(const name of alternatives) await grantUsers(name);

      await setConfig('friends_enabled', false);
      const off = await call(asUser(ann));
      expect(off.status === 403 && off.body.error === 'Friends are turned off', `${file}: with friends off it is 403 "Friends are turned off", got ${off.status} ${JSON.stringify(off.body)}`);
      await resetConfig();
    }
    await revokeGuests('friends:manage'); await revokeGuests('friends:request'); await revokeGuests('blocks:manage');
    pass('gates');
  },

  'the relation route answers with one of the three permissions, not needing all': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    await revokeUsers('friends:manage'); await revokeUsers('friends:request');
    expect((await callRoute('friends/relation/[personId]/GET.js', { ...asUser(ann), params: { personId: bob.id } })).status === 200, 'blocks:manage alone is enough');
    await revokeUsers('blocks:manage');
    expect((await callRoute('friends/relation/[personId]/GET.js', { ...asUser(ann), params: { personId: bob.id } })).status === 403, 'none of them is 403');
    await grantUsers('friends:manage'); await grantUsers('friends:request'); await grantUsers('blocks:manage');
    pass('relation permissions');
  },

  'POST /friends/requests: by id or by exact username, every refusal, and what it answers': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const post = (who, body) => callRoute('friends/requests/POST.js', { ...who, body });
    const username = (await callRoute('me/GET.js', asUser(bob))).body.card.username;

    expect((await post(asUser(ann), null)).status === 400, 'no body is 400');
    expect((await post(asUser(ann), [])).status === 400, 'a list is 400');
    expect((await post(asUser(ann), {})).status === 400, 'no one named is 400');
    expect((await post(asUser(ann), { userId: 7 })).status === 400, 'a number is 400');
    { const mine = await post(asUser(ann), { userId: ann.id }); expect(mine.status === 400, `yourself is 400, got ${mine.status} ${JSON.stringify(mine.body)}`); }
    expect((await post(asUser(ann), { userId: 'nobody' })).status === 404, 'a stranger is 404');
    expect((await post(asUser(ann), { username: 'nobody_here' })).status === 404, 'a username nobody has is 404');
    expect((await post(asUser(ann), { username: 'x' })).status === 404, 'a username that cannot exist is 404');
    expect((await post(asUser(ann), { username: 7 })).status === 400, 'a username that is not text is 400');
    expect((await friendshipRows()).length === 0, 'none of that left anything');

    const sent = await post(asUser(ann), { username: `@${username.toUpperCase()}` });
    expect(sent.status === 201 && sent.body.status === 'pending', `by exact username, any case, with an @: pending 201, got ${sent.status} ${JSON.stringify(sent.body)}`);
    expect(sent.body.person.id === bob.id && sent.body.person.displayName === bob.name, 'with their card');
    expect(!JSON.stringify(sent.body).includes(bob.email), 'and no email');
    const twice = await post(asUser(ann), { userId: bob.id });
    expect(twice.status === 409 && /already sent/i.test(twice.body.error), 'a second time is 409');

    const back = await post(asUser(bob), { userId: ann.id });
    expect(back.status === 200 && back.body.status === 'accepted', 'asking back accepts: 200');
    expect((await post(asUser(ann), { userId: bob.id })).status === 409, 'friends already is 409');

    await revokeUsers('profile:view');
    const stranger = await makeUser('cy');
    expect((await post(asUser(ann), { username: (await callRoute('me/GET.js', asUser(stranger))).body.card.username })).status === 403, 'a username needs profile:view to look up');
    expect((await post(asUser(ann), { userId: stranger.id })).status === 201, 'but an id does not');
    await grantUsers('profile:view');
    pass('post requests');
  },

  'the answer routes: accept, decline, cancel and remove, as the person who may': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cy = await makeUser('cy');
    ok(await requestFriend({ from: ann.id, to: bob.id }), 'ask');

    const accept = file => callRoute(`friends/requests/[userId]/${file}/POST.js`, { ...asUser(bob), params: { userId: ann.id } });
    expect((await callRoute('friends/requests/[userId]/accept/POST.js', { ...asUser(cy), params: { userId: ann.id } })).status === 404, 'a third person: 404');
    expect((await callRoute('friends/requests/[userId]/accept/POST.js', { ...asUser(ann), params: { userId: bob.id } })).status === 404, 'the one who asked cannot accept: 404');
    const declined = await accept('decline');
    expect(declined.status === 200 && declined.body.status === 'declined', 'decline: 200');
    expect((await accept('decline')).status === 404 && (await accept('accept')).status === 404, 'and then there is no request to answer: 404');
    expect(await status(ann, bob) === 'declined', 'remembered');

    expect((await callRoute('friends/requests/[userId]/DELETE.js', { ...asUser(bob), params: { userId: ann.id } })).status === 404, 'the one asked cannot cancel: 404');
    expect((await callRoute('friends/requests/[userId]/DELETE.js', { ...asUser(ann), params: { userId: bob.id } })).body.cancelled === true, 'the one who asked cancels, even a declined one');

    ok(await requestFriend({ from: ann.id, to: bob.id }), 'ask again');
    const accepted = await accept('accept');
    expect(accepted.status === 200 && accepted.body.status === 'accepted' && await status(ann, bob) === 'accepted', 'accept: 200');

    // An id with a colon-style encoding is decoded
    expect((await callRoute('friends/[userId]/DELETE.js', { ...asUser(cy), params: { userId: encoded(ann.id) } })).status === 404, 'not friends: 404');
    expect((await callRoute('friends/[userId]/DELETE.js', { ...asUser(ann), params: { userId: encoded(bob.id) } })).body.removed === true, 'remove a friend');
    expect((await callRoute('friends/[userId]/DELETE.js', { ...asUser(ann), params: { userId: bob.id } })).status === 404, 'twice: 404');
    pass('answers');
  },

  'GET /friends and /blocks: the three lists, paging, and bad paging': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann', { name: 'Ann Able' });
    const others = [];
    for(const label of ['b', 'c', 'd']) others.push(await makeUser(label, { name: `Person ${label}` }));
    await befriend(ann, others[0]);
    await befriend(ann, others[1]);
    ok(await requestFriend({ from: others[2].id, to: ann.id }), 'd asks ann');
    const list = (query, who = ann) => callRoute('friends/GET.js', { ...asUser(who), query });

    const friends = await list({});
    expect(friends.status === 200 && friends.body.people.length === 2, 'two friends');
    for(const person of friends.body.people) expect(Object.keys(person).sort().join() === 'avatarUrl,displayName,id,kind,profileUrl,username', `a card and nothing else, got ${Object.keys(person)}`);
    expect(!JSON.stringify(friends.body).includes('@test.local'), 'no email');
    expect((await list({ status: 'incoming' })).body.people.map(card => card.id).join() === others[2].id, 'incoming');
    expect((await list({ status: 'outgoing' })).body.people.length === 0, 'outgoing is empty for ann');
    expect((await list({ status: 'outgoing' }, others[2])).body.people[0].id === ann.id, 'and holds ann for d');
    expect((await list({ status: 'everyone' })).status === 400, 'an unknown status is 400');
    expect((await list({ limit: '1' })).body.people.length === 1, 'limit');
    const second = (await list({ limit: '1', offset: '1' })).body.people;
    expect(second.length === 1 && second[0].id !== (await list({ limit: '1' })).body.people[0].id, 'offset moves on');
    for(const bad of [{ limit: '0' }, { limit: '101' }, { limit: 'many' }, { limit: '-1' }, { offset: '-1' }, { offset: 'x' }, { limit: '1.5' }]){
      expect((await list(bad)).status === 400, `${JSON.stringify(bad)} is 400`);
    }

    expect((await callRoute('blocks/[userId]/PUT.js', { ...asUser(ann), params: { userId: others[2].id } })).body.blocked === true, 'ann blocks d');
    const blocks = await callRoute('blocks/GET.js', asUser(ann));
    expect(blocks.status === 200 && blocks.body.people.map(card => card.id).join() === others[2].id && blocks.body.people[0].displayName === 'Person d', 'her block list shows who she blocked, by name');
    expect((await callRoute('blocks/GET.js', asUser(others[2]))).body.people.length === 0, 'and d sees nothing');
    expect((await callRoute('blocks/GET.js', { ...asUser(ann), query: { limit: '0' } })).status === 400, 'bad paging is 400');
    pass('lists');
  },

  'PUT and DELETE /blocks/:userId, and what the relation route tells each side': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const put = (who, userId) => callRoute('blocks/[userId]/PUT.js', { ...asUser(who), params: { userId } });
    const del = (who, userId) => callRoute('blocks/[userId]/DELETE.js', { ...asUser(who), params: { userId } });
    const relation = (who, personId) => callRoute('friends/relation/[personId]/GET.js', { ...asUser(who), params: { personId } });

    expect((await put(ann, ann.id)).status === 400, 'yourself is 400');
    expect((await put(ann, 'nobody')).status === 404, 'a stranger is 404');
    expect((await del(ann, bob.id)).status === 404, 'unblocking someone you did not block is 404');
    expect((await relation(ann, ann.id)).status === 400, 'the relation to yourself is 400');
    expect((await relation(ann, 'nobody')).status === 404, 'to a stranger is 404');

    expect((await relation(ann, bob.id)).body.request === null && (await relation(ann, bob.id)).body.friends === false, 'strangers');
    await befriend(ann, bob);
    expect((await relation(ann, bob.id)).body.friends === true, 'friends');
    expect((await put(ann, bob.id)).body.alreadyBlocked === false, 'blocked');
    expect((await put(ann, bob.id)).body.alreadyBlocked === true && (await put(ann, bob.id)).status === 200, 'again: 200, already blocked');
    expect((await relation(ann, bob.id)).body.blocked === true && (await relation(ann, bob.id)).body.friends === false, 'ann is told she blocked him, and they are not friends');
    expect((await relation(bob, ann.id)).status === 404, 'bob is told 404: he cannot see her');
    expect((await callRoute('friends/requests/POST.js', { ...asUser(bob), body: { userId: ann.id } })).status === 404, 'bob cannot ask her: 404');
    expect((await callRoute('friends/requests/POST.js', { ...asUser(ann), body: { userId: bob.id } })).status === 404, 'nor she him');
    expect((await del(ann, bob.id)).body.blocked === false, 'unblocked');
    expect((await relation(bob, ann.id)).status === 200, 'visible again');
    expect((await blockRows()).length === 0, 'rows gone');

    ok(await requestFriend({ from: ann.id, to: bob.id }), 'ann asks');
    expect((await relation(ann, bob.id)).body.request === 'sent' && (await relation(bob, ann.id)).body.request === 'received', 'sent and received');
    pass('block routes');
  },

  'a profile page by route: the block and friends-only cases through HTTP': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    ok(await updateProfile({ personId: ann.id, visibility: 'friends' }), 'friends only');
    const page = who => callRoute('profiles/[personId]/GET.js', { ...asUser(who), params: { personId: ann.id } });
    expect((await page(bob)).status === 404, 'a stranger gets 404');
    await befriend(ann, bob);
    const opened = await page(bob);
    expect(opened.status === 200 && opened.body.profile.friendCount === 1, 'a friend opens it and it counts one friend');
    await callRoute('blocks/[userId]/PUT.js', { ...asUser(ann), params: { userId: bob.id } });
    expect((await page(bob)).status === 404, 'blocked: 404 again');
    pass('profile page');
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
  : skipped('friends routes');
