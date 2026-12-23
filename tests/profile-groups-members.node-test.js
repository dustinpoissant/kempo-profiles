import { eq } from 'drizzle-orm';
import { databaseReachable, skipped, install, uninstall, setConfig, ok, refused, expect, useRelations, makeGuest } from './helpers/harness.js';
import {
  purgeAll, makeCreator, makeMember, world, rowOf, rowsOf, db, kempoProfileGroupMember, useFriends, installGroupHooks, groupHookLog, joinAll,
} from './helpers/profile-groups.js';
import {
  createProfileGroup, joinProfileGroup, requestToJoinProfileGroup, inviteToProfileGroup, respondToProfileGroupInvite, respondToProfileGroupRequest,
  removeFromProfileGroup, banFromProfileGroup, unbanFromProfileGroup, setProfileGroupRole, leaveProfileGroup, listProfileGroupMembers,
  isProfileGroupMember, getProfileGroupRole, listInvitableFriends, getProfileGroup, updateProfileGroup,
} from '../server/sdk/profile-groups.js';

/*
  The people in a profile group: every way in, every way out, every refusal, who may do what to whom, the limits, the guard and the events.
*/

const ALL_EVENTS = [
  'profile-groups:member_joined', 'profile-groups:member_left', 'profile-groups:member_removed', 'profile-groups:member_banned',
  'profile-groups:member_unbanned', 'profile-groups:role_changed', 'profile-groups:invited', 'profile-groups:requested',
];

const names = (list) => list.members.map(member => member.person.displayName.replace('Tester ', '')).join();

const suite = () => ({
  'joining: an open group lets anyone with profile-groups:join in; request and invite groups do not; the people already in or banned are refused': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'open' });
    await installGroupHooks(['profile-groups:member_joined']);

    const joined = ok(await joinProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 'a stranger joins an open group');
    expect(joined.you.status === 'member' && joined.you.role === 'member' && joined.memberCount === 4 && joined.can.leave && !joined.can.join, 'now a plain member');
    const row = await rowOf(w.id, w.outsider.id);
    expect(row.status === 'member' && row.role === 'member' && row.joinedAt, 'the row says so');
    expect(groupHookLog().some(event => event.event === 'profile-groups:member_joined' && event.userId === w.outsider.id && event.via === 'join'), 'profile-groups:member_joined, by joining');

    refused(await joinProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 409, 'joining twice');
    refused(await joinProfileGroup({ actor: w.owner.id, profileGroupId: w.id }), 409, 'the owner joining');
    refused(await joinProfileGroup({ actor: w.banned.id, profileGroupId: w.id }), 403, 'someone banned');
    refused(await joinProfileGroup({ actor: w.outsider.id, profileGroupId: 'no-such-group' }), 404, 'a group that does not exist');

    // Request and invite groups: no walking in
    const asks = await world({ joinPolicy: 'request', name: 'Ask First' });
    const err = refused(await joinProfileGroup({ actor: asks.outsider.id, profileGroupId: asks.id }), 403, 'joining a group that approves');
    expect(/ask/i.test(err.msg), `the message says to ask, got ${err.msg}`);
    refused(await joinProfileGroup({ actor: asks.requester.id, profileGroupId: asks.id }), 409, 'joining while a request waits');
    const closed = await world({ joinPolicy: 'invite', name: 'By Invitation' });
    expect(/invitation/i.test(refused(await joinProfileGroup({ actor: closed.outsider.id, profileGroupId: closed.id }), 403, 'joining by-invitation').msg), 'the message says it is by invitation');

    // But an invitation lets a person in whatever the policy
    expect(ok(await joinProfileGroup({ actor: closed.invitee.id, profileGroupId: closed.id }), 'joining with an invitation').you.status === 'member', 'someone invited joins a closed group');
    expect(groupHookLog().filter(event => event.userId === closed.invitee.id)[0].via === 'invitation', 'and the event says it was by invitation');
    pass('join');
  },

  'asking to join: only where people are approved; the request is approved or turned down by an owner or moderator, silently': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });
    await installGroupHooks(['profile-groups:requested', 'profile-groups:member_joined']);

    const asked = ok(await requestToJoinProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 'asking');
    expect(asked.you.status === 'requested' && asked.you.role === null && asked.memberCount === 3 && asked.can.leave && !asked.can.request, 'waiting, not yet a member');
    expect(groupHookLog().some(event => event.event === 'profile-groups:requested' && event.userId === w.outsider.id), 'profile-groups:requested');
    refused(await requestToJoinProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 409, 'asking twice');
    refused(await requestToJoinProfileGroup({ actor: w.member.id, profileGroupId: w.id }), 409, 'a member asking');
    refused(await requestToJoinProfileGroup({ actor: w.banned.id, profileGroupId: w.id }), 403, 'someone banned asking');
    refused(await requestToJoinProfileGroup({ actor: w.invitee.id, profileGroupId: w.id }), 409, 'someone invited asking');

    const open = await world({ joinPolicy: 'open', name: 'Open Door' });
    refused(await requestToJoinProfileGroup({ actor: open.outsider.id, profileGroupId: open.id }), 409, 'asking an open group');
    const closed = await world({ joinPolicy: 'invite', name: 'Closed Door' });
    refused(await requestToJoinProfileGroup({ actor: closed.outsider.id, profileGroupId: closed.id }), 403, 'asking a by-invitation group');

    // Who may answer
    for(const [who, what] of [[w.member, 'a member'], [w.outsider, 'the person asking'], [w.banned, 'someone banned']]){
      refused(await respondToProfileGroupRequest({ actor: who.id, profileGroupId: w.id, userId: w.requester.id, approve: true }), 403, `${what} approving`);
    }
    refused(await respondToProfileGroupRequest({ actor: w.moderator.id, profileGroupId: w.id, userId: w.member.id, approve: true }), 404, 'approving a person who did not ask');
    refused(await respondToProfileGroupRequest({ actor: w.moderator.id, profileGroupId: w.id, userId: w.requester.id, approve: 'yes' }), 400, 'an answer that is not true or false');
    refused(await respondToProfileGroupRequest({ actor: w.moderator.id, profileGroupId: w.id, approve: true }), 400, 'no one named');

    const approved = ok(await respondToProfileGroupRequest({ actor: w.moderator.id, profileGroupId: w.id, userId: w.requester.id, approve: true }), 'a moderator approves');
    expect(approved.status === 'member' && approved.role === 'member', 'now a member');
    expect((await rowOf(w.id, w.requester.id)).status === 'member', 'stored');
    expect(groupHookLog().some(event => event.event === 'profile-groups:member_joined' && event.userId === w.requester.id && event.via === 'request'), 'member_joined, by request');
    refused(await respondToProfileGroupRequest({ actor: w.owner.id, profileGroupId: w.id, userId: w.requester.id, approve: true }), 404, 'approving again');

    // Turning down forgets the request, and the person may ask again
    const turned = ok(await respondToProfileGroupRequest({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id, approve: false }), 'the owner turns it down');
    expect(turned.declined === true && !await rowOf(w.id, w.outsider.id), 'no trace of it');
    ok(await requestToJoinProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 'asking again');
    pass('request');
  },

  'inviting: by user id or exact username; the person answers; declining forgets it; only owners and moderators invite': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'invite' });
    await installGroupHooks(['profile-groups:invited', 'profile-groups:member_joined']);
    const { getOwnProfile } = await import('../server/sdk/profiles.js');
    const username = (await getOwnProfile({ personId: w.outsider.id }))[1].username;

    expect(ok(await inviteToProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, username: `@${username.toUpperCase()}` }), 'by username').status === 'invited', 'a moderator invites by username, in any case, with or without @');
    expect(groupHookLog().some(event => event.event === 'profile-groups:invited' && event.userId === w.outsider.id && event.invitedBy === w.moderator.id), 'profile-groups:invited');
    const stored = await rowOf(w.id, w.outsider.id);
    expect(stored.status === 'invited' && stored.invitedBy === w.moderator.id && stored.role === 'member', 'stored with who invited');

    refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id }), 409, 'inviting someone already invited');
    refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.member.id }), 409, 'inviting a member');
    refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.banned.id }), 409, 'inviting someone banned');
    refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.owner.id }), 400, 'inviting yourself');
    refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id }), 400, 'inviting nobody');
    refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: 5 }), 400, 'a user id that is not text');
    refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, username: 'nobody_by_this_name' }), 404, 'a username nobody has');
    refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: 'no-such-account' }), 404, 'an account that does not exist');
    const guest = await makeGuest();
    refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: guest.id }), 404, 'a guest');

    // Someone who may not invite learns nothing about who exists: the same refusal for a real and an invented person
    for(const who of [w.member, w.outsider]){
      expect((await inviteToProfileGroup({ actor: who.id, profileGroupId: w.id, userId: w.requester.id }))[0].code === 403, 'a member or stranger is refused');
      expect((await inviteToProfileGroup({ actor: who.id, profileGroupId: w.id, username: 'nobody_by_this_name' }))[0].code === 403, 'with the same answer for a username that does not exist');
    }

    // The invited person answers
    refused(await respondToProfileGroupInvite({ actor: w.member.id, profileGroupId: w.id, accept: true }), 404, 'a member with no invitation');
    refused(await respondToProfileGroupInvite({ actor: w.requester.id, profileGroupId: w.id, accept: true }), 404, 'a stranger with no invitation');
    refused(await respondToProfileGroupInvite({ actor: w.outsider.id, profileGroupId: w.id, accept: 'yes' }), 400, 'an answer that is not true or false');
    const declined = ok(await respondToProfileGroupInvite({ actor: w.outsider.id, profileGroupId: w.id, accept: false }), 'declining');
    expect(declined.declined === true && !await rowOf(w.id, w.outsider.id), 'declining leaves no trace');
    refused(await respondToProfileGroupInvite({ actor: w.outsider.id, profileGroupId: w.id, accept: true }), 404, 'accepting after declining');
    ok(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id }), 'inviting again');
    const accepted = ok(await respondToProfileGroupInvite({ actor: w.outsider.id, profileGroupId: w.id, accept: true }), 'accepting');
    expect(accepted.you.status === 'member' && (await rowOf(w.id, w.outsider.id)).invitedBy === w.owner.id, 'now a member, and who invited them is kept');
    expect(groupHookLog().filter(event => event.event === 'profile-groups:member_joined').pop().via === 'invitation', 'member_joined, by invitation');

    // A request waiting is approved, not invited over
    const asking = await world({ joinPolicy: 'request', name: 'Waiting Room' });
    refused(await inviteToProfileGroup({ actor: asking.owner.id, profileGroupId: asking.id, userId: asking.requester.id }), 409, 'inviting someone who asked');
    pass('invite');
  },

  'inviting respects blocks and a person\'s own contact policy, and works with or without the friends part': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'invite' });

    // No friends part installed (stood in for by a friends part that offers nothing): nothing stops an invitation but a block
    useFriends({});
    expect(ok(await listInvitableFriends({ actor: w.owner.id, profileGroupId: w.id }), 'no friends part').available === false, 'the friends list is not available');
    ok(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id }), 'inviting with no friends part');
    ok(await respondToProfileGroupInvite({ actor: w.outsider.id, profileGroupId: w.id, accept: false }), 'declined');
    useFriends(null);

    // A block either way: "not found", never "blocked"
    useRelations({ isBlocked: async (a, b) => [null, [a, b].includes(w.outsider.id) && [a, b].includes(w.owner.id)], areFriends: async () => [null, false], friendCount: async () => [null, 0] });
    const blocked = refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id }), 404, 'inviting someone who blocked me');
    expect(blocked.msg === 'That person cannot be found' && !/block/i.test(blocked.msg), 'which sounds like they do not exist');
    refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, username: 'x' }), 404, 'and by username it is the same');
    useRelations(null);

    // With a friends part: canContact is asked, with the kind profile-group-invite
    const asked = [];
    const friends = { 'friend-a': 1 };
    const theirs = { canContact: async (call) => { asked.push(call); return [null, { allowed: call.to !== w.invitee.id, reason: 'policy' }]; }, listFriends: async () => [null, []] };
    useFriends(theirs);
    expect(ok(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id }), 'allowed').status === 'invited', 'a person who allows it is invited');
    expect(asked.length === 1 && asked[0].from === w.owner.id && asked[0].to === w.outsider.id && asked[0].kind === 'profile-group-invite', 'canContact was asked with the right kind');
    const policy = refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.invitee.id }), 404, 'a person whose contact policy says no');
    expect(policy.msg === 'That person cannot be found' && !/polic/i.test(policy.msg), 'told nothing about why');
    expect((await rowOf(w.id, w.invitee.id)).status === 'invited', 'and the invitation they already had is untouched');

    // If the friends part cannot answer (switched off, say), the invitation goes ahead
    useFriends({ canContact: async () => [{ code: 403, msg: 'Friends are turned off' }, null] });
    ok(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.requester.id }), 'with the friends part failing');
    void friends;
    pass('contact');
  },

  'inviting from friends: the list is the inviter\'s friends who have no standing yet, and only for those who may invite': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'invite' });
    const card = person => ({ id: person.id, kind: 'user', username: null, displayName: person.name, avatarUrl: '/x', profileUrl: null });
    const calls = [];
    useFriends({ listFriends: async (call) => { calls.push(call); return [null, [w.member, w.moderator, w.invitee, w.requester, w.banned, w.outsider].map(card)]; } });

    const list = ok(await listInvitableFriends({ actor: w.owner.id, profileGroupId: w.id }), 'the list');
    expect(list.available === true, 'available');
    expect(list.people.map(person => person.id).sort().join() === [w.requester.id, w.outsider.id].sort().join(), 'only friends who are not members, invited, or banned');
    expect(calls[0].userId === w.owner.id && calls[0].status === 'accepted', 'accepted friends of the inviter were asked for');
    expect(ok(await listInvitableFriends({ actor: w.owner.id, profileGroupId: w.id, limit: 1 }), 'limited').people.length === 1, 'and it can be limited');

    refused(await listInvitableFriends({ actor: w.member.id, profileGroupId: w.id }), 403, 'a member');
    refused(await listInvitableFriends({ actor: w.outsider.id, profileGroupId: w.id }), 403, 'a stranger');
    // A wrapper some other shape of answer comes in is tolerated, and an error is "not available"
    useFriends({ listFriends: async () => [null, { friends: [card(w.outsider)] }] });
    expect(ok(await listInvitableFriends({ actor: w.owner.id, profileGroupId: w.id }), 'wrapped').people.length === 1, 'a { friends } answer');
    useFriends({ listFriends: async () => [{ code: 403, msg: 'off' }, null] });
    expect(ok(await listInvitableFriends({ actor: w.owner.id, profileGroupId: w.id }), 'failing').available === false, 'an error means not available');
    pass('friends list');
  },

  'removing: owners and moderators remove members; a moderator never acts on the owner or another moderator; nobody removes themselves': async ({ pass }) => {
    await purgeAll();
    const w = await world();
    const other = await makeCreator('second-moderator');
    await joinAll(w.id, [other]);
    ok(await setProfileGroupRole({ actor: w.owner.id, profileGroupId: w.id, userId: other.id, role: 'moderator' }), 'another moderator');
    await installGroupHooks(['profile-groups:member_removed']);

    refused(await removeFromProfileGroup({ actor: w.member.id, profileGroupId: w.id, userId: w.moderator.id }), 403, 'a member removing');
    refused(await removeFromProfileGroup({ actor: w.outsider.id, profileGroupId: w.id, userId: w.member.id }), 403, 'a stranger removing');
    refused(await removeFromProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, userId: w.owner.id }), 403, 'a moderator removing the owner');
    refused(await removeFromProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, userId: other.id }), 403, 'a moderator removing a moderator');
    const own = refused(await removeFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.owner.id }), 400, 'the owner removing themselves');
    expect(/leave/i.test(own.msg), 'told to use leave');
    refused(await removeFromProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, userId: w.moderator.id }), 400, 'a moderator removing themselves');
    refused(await removeFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id }), 404, 'removing a stranger');
    refused(await removeFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.banned.id }), 404, 'removing someone banned (unban is the way)');
    refused(await removeFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id }), 400, 'removing nobody');
    expect((await rowsOf(w.id)).filter(row => row.status === 'member').length === 4, 'nobody was removed by any of that');

    expect(ok(await removeFromProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, userId: w.member.id }), 'a moderator removes a member').removed === true, 'removed');
    expect(!await rowOf(w.id, w.member.id), 'the row is gone');
    expect(groupHookLog().some(event => event.event === 'profile-groups:member_removed' && event.userId === w.member.id && event.actor === w.moderator.id), 'profile-groups:member_removed');
    ok(await removeFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: other.id }), 'the owner removes a moderator');
    refused(await removeFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.owner.id }), 400, 'the owner is still the owner');

    // Removing someone who was only invited cancels the invitation
    expect(ok(await removeFromProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, userId: w.invitee.id }), 'cancelling an invitation').removed === true && !await rowOf(w.id, w.invitee.id), 'the invitation is cancelled');
    // A removed person may come back (the group is open)
    ok(await joinProfileGroup({ actor: w.member.id, profileGroupId: w.id }), 'coming back');
    pass('remove');
  },

  'banning: out if they were in, no way back; a moderator never bans the owner or a moderator; the ban is lifted by unbanning': async ({ pass }) => {
    await purgeAll();
    const w = await world();
    await installGroupHooks(['profile-groups:member_banned', 'profile-groups:member_unbanned']);

    refused(await banFromProfileGroup({ actor: w.member.id, profileGroupId: w.id, userId: w.outsider.id }), 403, 'a member banning');
    refused(await banFromProfileGroup({ actor: w.outsider.id, profileGroupId: w.id, userId: w.member.id }), 403, 'a stranger banning');
    refused(await banFromProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, userId: w.owner.id }), 403, 'a moderator banning the owner');
    refused(await banFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.owner.id }), 400, 'banning yourself');
    refused(await banFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.banned.id }), 409, 'banning someone already banned');
    refused(await banFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: 'no-such-account' }), 404, 'banning an account that does not exist');
    refused(await banFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id }), 400, 'banning nobody');

    const banned = ok(await banFromProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, userId: w.member.id }), 'a moderator bans a member');
    expect(banned.status === 'banned', 'banned');
    const row = await rowOf(w.id, w.member.id);
    expect(row.status === 'banned' && row.role === 'member', 'stored as banned, not as a member');
    expect(groupHookLog().some(event => event.event === 'profile-groups:member_banned' && event.userId === w.member.id && event.wasMember === true), 'profile-groups:member_banned');
    expect(ok(await isProfileGroupMember(w.id, w.member.id), 'member?') === false, 'no longer a member');
    refused(await joinProfileGroup({ actor: w.member.id, profileGroupId: w.id }), 403, 'joining after a ban');
    refused(await leaveProfileGroup({ actor: w.member.id, profileGroupId: w.id }), 404, 'leaving to clear a ban');

    // Banning someone who was never in it, and someone who was only invited
    ok(await banFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id }), 'banning a stranger');
    expect((await rowOf(w.id, w.outsider.id)).status === 'banned', 'a stranger can be banned before they arrive');
    ok(await banFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.invitee.id }), 'banning the invited');
    expect((await rowOf(w.id, w.invitee.id)).status === 'banned', 'the invitation is replaced by the ban');

    // The owner may ban a moderator, who then holds no role
    expect(ok(await banFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.moderator.id }), 'the owner bans a moderator').status === 'banned', 'banned');
    expect((await rowOf(w.id, w.moderator.id)).role === 'member', 'and the moderator role is gone');

    // Unbanning
    refused(await unbanFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.owner.id }), 404, 'unbanning someone not banned');
    refused(await unbanFromProfileGroup({ actor: w.outsider.id, profileGroupId: w.id, userId: w.member.id }), 403, 'a banned person unbanning themselves');
    refused(await unbanFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id }), 400, 'unbanning nobody');
    ok(await unbanFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.member.id }), 'unbanning');
    expect(!await rowOf(w.id, w.member.id), 'no row at all: neither banned nor a member');
    expect(groupHookLog().some(event => event.event === 'profile-groups:member_unbanned' && event.userId === w.member.id), 'profile-groups:member_unbanned');
    expect(ok(await joinProfileGroup({ actor: w.member.id, profileGroupId: w.id }), 'joining again').you.role === 'member', 'and may join again as a plain member');
    pass('ban');
  },

  'roles: only the owner makes moderators; the owner role moves only by handing the group over': async ({ pass }) => {
    await purgeAll();
    const w = await world();
    await installGroupHooks(['profile-groups:role_changed']);

    refused(await setProfileGroupRole({ actor: w.moderator.id, profileGroupId: w.id, userId: w.member.id, role: 'moderator' }), 403, 'a moderator promoting');
    refused(await setProfileGroupRole({ actor: w.member.id, profileGroupId: w.id, userId: w.member.id, role: 'moderator' }), 403, 'a member promoting themselves');
    refused(await setProfileGroupRole({ actor: w.outsider.id, profileGroupId: w.id, userId: w.member.id, role: 'moderator' }), 403, 'a stranger promoting');
    refused(await setProfileGroupRole({ actor: w.owner.id, profileGroupId: w.id, userId: w.member.id, role: 'owner' }), 400, 'making someone owner this way');
    refused(await setProfileGroupRole({ actor: w.owner.id, profileGroupId: w.id, userId: w.member.id, role: 'admin' }), 400, 'a role that does not exist');
    refused(await setProfileGroupRole({ actor: w.owner.id, profileGroupId: w.id, userId: w.member.id }), 400, 'no role');
    refused(await setProfileGroupRole({ actor: w.owner.id, profileGroupId: w.id, role: 'member' }), 400, 'no one named');
    refused(await setProfileGroupRole({ actor: w.owner.id, profileGroupId: w.id, userId: w.owner.id, role: 'member' }), 403, 'demoting the owner');
    refused(await setProfileGroupRole({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id, role: 'moderator' }), 404, 'a stranger as moderator');
    refused(await setProfileGroupRole({ actor: w.owner.id, profileGroupId: w.id, userId: w.invitee.id, role: 'moderator' }), 404, 'someone only invited');
    refused(await setProfileGroupRole({ actor: w.owner.id, profileGroupId: w.id, userId: w.banned.id, role: 'moderator' }), 404, 'someone banned');

    const promoted = ok(await setProfileGroupRole({ actor: w.owner.id, profileGroupId: w.id, userId: w.member.id, role: 'moderator' }), 'promoting');
    expect(promoted.role === 'moderator' && (await rowOf(w.id, w.member.id)).role === 'moderator', 'a moderator');
    expect(groupHookLog().some(event => event.event === 'profile-groups:role_changed' && event.userId === w.member.id && event.from === 'member' && event.to === 'moderator'), 'profile-groups:role_changed');
    const before = groupHookLog().length;
    ok(await setProfileGroupRole({ actor: w.owner.id, profileGroupId: w.id, userId: w.member.id, role: 'moderator' }), 'promoting again');
    expect(groupHookLog().length === before, 'saying what it already is changes nothing and fires nothing');
    ok(await setProfileGroupRole({ actor: w.owner.id, profileGroupId: w.id, userId: w.moderator.id, role: 'member' }), 'demoting');
    expect((await rowOf(w.id, w.moderator.id)).role === 'member', 'a plain member again');
    pass('roles');
  },

  'leaving: members leave, the owner cannot, a waiting request is withdrawn the same way': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });
    await installGroupHooks(['profile-groups:member_left']);

    const owner = refused(await leaveProfileGroup({ actor: w.owner.id, profileGroupId: w.id }), 409, 'the owner leaving');
    expect(/transfer/i.test(owner.msg) && /delete/i.test(owner.msg), 'told to transfer or delete');
    expect((await rowOf(w.id, w.owner.id)).role === 'owner', 'still the owner');
    refused(await leaveProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 404, 'a stranger leaving');
    refused(await leaveProfileGroup({ actor: w.invitee.id, profileGroupId: w.id }), 404, 'someone invited leaving (declining is the way)');
    refused(await leaveProfileGroup({ actor: w.banned.id, profileGroupId: w.id }), 404, 'someone banned leaving');

    expect(ok(await leaveProfileGroup({ actor: w.member.id, profileGroupId: w.id }), 'a member leaves').left === true && !await rowOf(w.id, w.member.id), 'gone');
    expect(groupHookLog().some(event => event.event === 'profile-groups:member_left' && event.userId === w.member.id), 'profile-groups:member_left');
    ok(await leaveProfileGroup({ actor: w.moderator.id, profileGroupId: w.id }), 'a moderator leaves');
    expect(ok(await leaveProfileGroup({ actor: w.requester.id, profileGroupId: w.id }), 'withdrawing a request').left === true && !await rowOf(w.id, w.requester.id), 'the request is withdrawn');
    pass('leave');
  },

  'limits: a full group, and a person in as many as they may be, refuse with 429 on every way in': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'open' });

    // A full group: 3 people are in, the limit is 3
    await setConfig('profile_groups_max_members', 3);
    expect(/full/i.test(refused(await joinProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 429, 'joining a full group').msg), 'says it is full');
    refused(await respondToProfileGroupInvite({ actor: w.invitee.id, profileGroupId: w.id, accept: true }), 429, 'accepting into a full group');
    expect((await getProfileGroup(w.id, { viewer: w.outsider.id }))[1].can.join === false, 'and the screen is told it cannot join');
    ok(await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, joinPolicy: 'request' }), 'asking instead');
    ok(await requestToJoinProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 'a request may be made to a full group');
    refused(await respondToProfileGroupRequest({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id, approve: true }), 429, 'approving into a full group');
    expect((await rowOf(w.id, w.outsider.id)).status === 'requested', 'the request is still waiting');
    await setConfig('profile_groups_max_members', 4);
    ok(await respondToProfileGroupRequest({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id, approve: true }), 'with a seat free');
    await setConfig('profile_groups_max_members', 0);

    // A person in as many as they may be
    const second = ok(await createProfileGroup({ actor: w.owner.id, name: 'Second Club' }), 'a second group');
    const third = ok(await createProfileGroup({ actor: w.owner.id, name: 'Third Club', joinPolicy: 'request' }), 'a third');
    await setConfig('profile_groups_max_joined', 1);
    const limited = refused(await joinProfileGroup({ actor: w.outsider.id, profileGroupId: second.id }), 429, 'joining a second');
    expect(/at most 1/.test(limited.msg), `says the limit, got ${limited.msg}`);
    ok(await requestToJoinProfileGroup({ actor: w.outsider.id, profileGroupId: third.id }), 'asking is not joining');
    refused(await respondToProfileGroupRequest({ actor: w.owner.id, profileGroupId: third.id, userId: w.outsider.id, approve: true }), 429, 'approving someone into a second');
    ok(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: second.id, userId: w.outsider.id }), 'inviting is not joining');
    refused(await respondToProfileGroupInvite({ actor: w.outsider.id, profileGroupId: second.id, accept: true }), 429, 'accepting a second');
    ok(await leaveProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 'leaving the first');
    ok(await respondToProfileGroupInvite({ actor: w.outsider.id, profileGroupId: second.id, accept: true }), 'now there is room');
    await setConfig('profile_groups_max_joined', 0);
    pass('limits');
  },

  'the before_join guard can refuse every way in, with its own message, and a broken guard says nothing about itself': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'open' });
    const stages = [];
    await installGroupHooks(['profile-groups:before_join'], { body: `(globalThis.__stages ||= []).push([data.profileGroupId, data.userId, data.stage]);\n  if(data.userId === ${JSON.stringify(w.outsider.id)}) throw { code: 451, msg: 'Not on this site' };` });
    globalThis.__stages = stages;

    const err = refused(await joinProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 451, 'joining, vetoed');
    expect(err.msg === 'Not on this site', 'with the hook\'s message');
    expect(!await rowOf(w.id, w.outsider.id), 'and nothing was written');
    expect(stages[0].join() === [w.id, w.outsider.id, 'join'].join(), `the guard got the group, the person and the stage, got ${stages[0]}`);

    ok(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id }), 'inviting the vetoed person');
    refused(await respondToProfileGroupInvite({ actor: w.outsider.id, profileGroupId: w.id, accept: true }), 451, 'accepting, vetoed');
    expect(stages.some(stage => stage[2] === 'accept'), 'stage accept');
    expect((await rowOf(w.id, w.outsider.id)).status === 'invited', 'the invitation is still there');

    await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, joinPolicy: 'request' });
    await banFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id });
    await unbanFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id });
    refused(await requestToJoinProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 451, 'asking, vetoed');
    expect(stages.some(stage => stage[2] === 'request'), 'stage request');

    // approving is guarded for the person being let in
    const asks = await world({ joinPolicy: 'request', name: 'Guarded Door' });
    await installGroupHooks(['profile-groups:before_join'], { body: `if(data.stage === 'approve') throw { code: 451, msg: 'Not approved by policy' };` });
    refused(await respondToProfileGroupRequest({ actor: asks.owner.id, profileGroupId: asks.id, userId: asks.requester.id, approve: true }), 451, 'approving, vetoed');
    ok(await respondToProfileGroupRequest({ actor: asks.owner.id, profileGroupId: asks.id, userId: asks.requester.id, approve: false }), 'turning down is not guarded');

    // A guard that blows up is a plain refusal that says nothing about the bug
    const open = await world({ joinPolicy: 'open', name: 'Broken Guard' });
    await installGroupHooks(['profile-groups:before_join'], { body: "throw new Error('secret internal detail');" });
    const blown = refused(await joinProfileGroup({ actor: open.outsider.id, profileGroupId: open.id }), 403, 'a guard that throws');
    expect(!/secret/.test(blown.msg), `no internals in the message, got ${blown.msg}`);
    pass('guard');
  },

  'listing the people: owner first, then moderators, then by seniority; waiting people only to those who manage; a private group only to its members': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });

    const members = ok(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.member.id }), 'as a member');
    expect(names(members) === 'owner,moderator,member' && members.total === 3, `ordered, got ${names(members)}`);
    expect(members.members[0].role === 'owner' && members.members[1].role === 'moderator' && members.members[0].person.id === w.owner.id && members.members[0].invitedBy === undefined, 'with roles and cards');
    expect(!JSON.stringify(members).includes(w.owner.email), 'never an email');

    const strangers = ok(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.outsider.id }), 'a stranger reading a public group');
    expect(strangers.total === 3, 'a public group\'s people are for anyone with profile-groups:view');
    expect(ok(await listProfileGroupMembers({ profileGroupId: 'chess-club', viewer: w.outsider.id, limit: 1, offset: 1 }), 'by address, one page').members.length === 1, 'by address, and paged');

    for(const status of ['invited', 'requested', 'banned']){
      refused(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.member.id, status }), 403, `a member listing the ${status}`);
      refused(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.outsider.id, status }), 403, `a stranger listing the ${status}`);
    }
    expect(names(ok(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.moderator.id, status: 'invited' }), 'invited')) === 'invitee', 'a moderator sees who is invited');
    expect(names(ok(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.owner.id, status: 'requested' }), 'requested')) === 'requester', 'and who asked');
    const banned = ok(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.owner.id, status: 'banned' }), 'banned');
    expect(names(banned) === 'banned' && banned.members[0].role === null, 'and who is banned, with no role');
    refused(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.owner.id, status: 'nonsense' }), 400, 'a status that does not exist');
    refused(await listProfileGroupMembers({ profileGroupId: 'no-such-group', viewer: w.owner.id }), 404, 'a group that does not exist');

    // A private group's people are for its members
    ok(await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, visibility: 'private' }), 'making it private');
    const hidden = refused(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.outsider.id }), 403, 'a stranger reading a private group\'s people');
    expect(/members/i.test(hidden.msg), 'told it is for members');
    refused(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.requester.id }), 403, 'someone who asked');
    refused(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.invitee.id }), 403, 'someone only invited');
    expect(ok(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.member.id }), 'a member').total === 3, 'a member sees them');

    // Blocks: a person blocked either way with the viewer is drawn as "Someone"
    useRelations({ isBlocked: async (a, b) => [null, [a, b].includes(w.member.id) && [a, b].includes(w.moderator.id)], areFriends: async () => [null, false], friendCount: async () => [null, null] });
    const seen = ok(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.member.id }), 'with a block');
    expect(seen.members.find(entry => entry.userId === w.moderator.id).person.displayName === 'Someone', 'the person who blocked me is not named');
    expect(seen.members.find(entry => entry.userId === w.owner.id).person.displayName === 'Tester owner', 'everyone else is');
    useRelations(null);

    // With no viewer: the plain list a chat room makes, for any status, with no checks
    const plain = ok(await listProfileGroupMembers({ profileGroupId: w.id }), 'no viewer');
    expect(plain.total === 3 && plain.members[0].person.id === w.owner.id, 'the server-side call has no viewer to check');
    expect(ok(await isProfileGroupMember(w.id, w.member.id), 'a member')  === true && ok(await isProfileGroupMember(w.id, w.invitee.id), 'invited') === false && ok(await isProfileGroupMember(w.id, w.banned.id), 'banned') === false && ok(await isProfileGroupMember(w.id, w.outsider.id), 'a stranger') === false, 'isProfileGroupMember is true for members only');
    expect(ok(await getProfileGroupRole(w.id, w.owner.id), 'owner') === 'owner' && ok(await getProfileGroupRole(w.id, w.moderator.id), 'moderator') === 'moderator' && ok(await getProfileGroupRole(w.id, w.member.id), 'member') === 'member' && ok(await getProfileGroupRole(w.id, w.outsider.id), 'none') === null && ok(await getProfileGroupRole(w.id, w.requester.id), 'asked') === null, 'getProfileGroupRole is the role of members, null for everyone else');
    expect(ok(await isProfileGroupMember('no-such-id', w.member.id), 'no group') === false, 'and false for a group that does not exist');
    pass('members');
  },

  'the waiting lists have a size limit: too many invitations or requests at once is 429': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });
    const rows = (count, status) => Array.from({ length: count }, (_, index) => ({
      id: `fake-${status}-${index}`, profileGroupId: w.id, userId: `ghost-${status}-${index}`, role: 'member', status, createdAt: new Date(), updatedAt: new Date(),
    }));
    // 99 waiting invitations (the world has one already): one more is allowed, the next is not
    await db.insert(kempoProfileGroupMember).values(rows(98, 'invited'));
    ok(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id }), 'the hundredth invitation');
    const extra = await makeMember('extra');
    refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: extra.id }), 429, 'the hundred and first');

    await db.insert(kempoProfileGroupMember).values(rows(198, 'requested'));
    ok(await requestToJoinProfileGroup({ actor: extra.id, profileGroupId: w.id }), 'the two hundredth request');
    const last = await makeMember('last');
    refused(await requestToJoinProfileGroup({ actor: last.id, profileGroupId: w.id }), 429, 'the two hundred and first');
    await db.delete(kempoProfileGroupMember).where(eq(kempoProfileGroupMember.status, 'invited'));
    pass('waiting limits');
  },
});

export default databaseReachable
  ? {
    'setup: install kempo-profiles': async ({ pass }) => { await install(); pass('installed'); },
    ...suite(),
    'cleanup: remove everything the suite created': async ({ pass }) => { await purgeAll(); await uninstall(); pass('removed'); },
  }
  : skipped('profile groups members');
