import { databaseReachable, skipped, install, uninstall, ok, refused, expect } from './helpers/harness.js';
import { purgeAll, makeCreator, makeMember } from './helpers/profile-groups.js';
import { requestFriend, respondToFriendRequest, block, setContactPolicyForTest } from './helpers/together.js';
import { createProfileGroup, inviteToProfileGroup, listInvitableFriends } from '../server/sdk/profile-groups.js';
import { friendsOf, useFriends } from '../server/utils/profile-groups/friends.js';

/*
  Profile groups and friends together, with the real friends part (the two parts were built apart, so each was tested against a stand-in
  for the other): the friends list profile groups offers for an invitation is the real list, and blocks and the contact policy stop an
  invitation exactly as they stop everything else.
*/

const befriend = async (a, b) => {
  ok(await requestFriend({ from: a.id, to: b.id }), 'asking');
  ok(await respondToFriendRequest({ userId: b.id, from: a.id, accept: true }), 'accepting');
};

const suite = () => ({
  'the friends offered for an invitation are the real friends, and the friends part being there is noticed': async ({ pass }) => {
    await purgeAll();
    const owner = await makeCreator('owner');
    const sam = await makeMember('sam');
    const kim = await makeMember('kim');
    const stranger = await makeMember('stranger');
    const profileGroup = ok(await createProfileGroup({ actor: owner.id, name: 'Together', visibility: 'public', joinPolicy: 'invite' }), 'creating');

    await befriend(owner, sam);
    await befriend(owner, kim);

    const list = ok(await listInvitableFriends({ actor: owner.id, profileGroupId: profileGroup.id }), 'listing');
    expect(list.available === true, 'the friends part is noticed');
    const ids = list.people.map(person => person.id).sort();
    expect(ids.join() === [sam.id, kim.id].sort().join() && !ids.includes(stranger.id), `exactly the friends are offered, got ${ids}`);
    expect(list.people.every(person => typeof person.displayName === 'string' && person.avatarUrl), 'as cards');

    // Someone already invited is not offered again
    ok(await inviteToProfileGroup({ actor: owner.id, profileGroupId: profileGroup.id, userId: sam.id }), 'inviting sam');
    const after = ok(await listInvitableFriends({ actor: owner.id, profileGroupId: profileGroup.id }), 'listing again');
    expect(after.people.map(person => person.id).join() === kim.id, `only kim is left, got ${after.people.map(person => person.id)}`);
    pass('friends offered');
  },

  'a block stops an invitation both ways, and the contact policy and a friends-only person are respected': async ({ pass }) => {
    await purgeAll();
    const owner = await makeCreator('owner');
    const sam = await makeMember('sam');
    const kim = await makeMember('kim');
    const lee = await makeMember('lee');
    const profileGroup = ok(await createProfileGroup({ actor: owner.id, name: 'Together', visibility: 'public', joinPolicy: 'invite' }), 'creating');

    // Sam blocks the owner: the owner cannot invite Sam, and Sam is not offered
    ok(await block({ userId: sam.id, target: owner.id }), 'sam blocking the owner');
    refused(await inviteToProfileGroup({ actor: owner.id, profileGroupId: profileGroup.id, userId: sam.id }), 404, 'inviting someone who blocked you');

    // The owner blocks Kim: the same the other way round
    ok(await block({ userId: owner.id, target: kim.id }), 'the owner blocking kim');
    const [kimError] = await inviteToProfileGroup({ actor: owner.id, profileGroupId: profileGroup.id, userId: kim.id });
    expect(kimError && [403, 404].includes(kimError.code), `inviting someone you blocked is refused, got ${JSON.stringify(kimError)}`);

    // Lee takes only friends: not an invitation from a stranger, but from a friend
    await setContactPolicyForTest(lee.id, 'friends');
    const [leeError] = await inviteToProfileGroup({ actor: owner.id, profileGroupId: profileGroup.id, userId: lee.id });
    expect(leeError, 'a person who takes friends only is not invited by a stranger');
    await befriend(owner, lee);
    ok(await inviteToProfileGroup({ actor: owner.id, profileGroupId: profileGroup.id, userId: lee.id }), 'but is by a friend');
    pass('blocks and policy');
  },
});

/* A friends list that, like the real one, refuses a page over 100: a long list has to be read a page at a time */
const longList = (count) => async ({ limit, offset }) => {
  if(limit > 100) return [{ code: 400, msg: 'limit must be a whole number from 1 to 100' }, null];
  const all = Array.from({ length: count }, (_, index) => ({ id: `friend-${index}` }));
  return [null, all.slice(offset, offset + limit)];
};

const paging = () => ({
  'a long friends list is read a page at a time, up to the limit asked for': async ({ pass }) => {
    try {
      useFriends({ listFriends: longList(250) });
      expect((await friendsOf({ userId: 'x', limit: 500 })).length === 250, 'all 250 friends are read, though the list refuses pages over 100');
      expect((await friendsOf({ userId: 'x', limit: 120 })).length === 120, 'a limit is honoured');
      expect((await friendsOf({ userId: 'x', limit: 100 })).length === 100, 'one page exactly');
      useFriends({ listFriends: longList(0) });
      expect((await friendsOf({ userId: 'x', limit: 500 })).length === 0, 'no friends is an empty list, not "not available"');
      useFriends({ listFriends: async () => [{ code: 500, msg: 'broken' }, null] });
      expect(await friendsOf({ userId: 'x', limit: 500 }) === null, 'a friends part that fails is "not available"');
    } finally {
      useFriends(null);
    }
    pass('paging');
  },
});

export default databaseReachable
  ? {
    'setup: install kempo-profiles': async ({ pass }) => { await install(); pass('installed'); },
    ...suite(),
    ...paging(),
    'cleanup: remove everything the suite created': async ({ pass }) => { await purgeAll(); await uninstall(); pass('removed'); },
  }
  : skipped('friends with profile groups');
