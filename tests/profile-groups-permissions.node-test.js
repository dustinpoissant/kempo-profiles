import { removeUserFromGroup } from 'kempo/server/sdk.js';
import {
  databaseReachable, skipped, install, uninstall, setConfig, resetConfig, ok, refused, expect, makeGuest, grantUsers, revokeUsers,
} from './helpers/harness.js';
import { purgeAll, makeCreator, makeMember, makeModeratorUser, world, rowOf } from './helpers/profile-groups.js';
import {
  createProfileGroup, getProfileGroup, listProfileGroups, listMyProfileGroups, updateProfileGroup, deleteProfileGroup, transferProfileGroup,
  joinProfileGroup, requestToJoinProfileGroup, inviteToProfileGroup, respondToProfileGroupInvite, respondToProfileGroupRequest,
  removeFromProfileGroup, banFromProfileGroup, unbanFromProfileGroup, setProfileGroupRole, leaveProfileGroup, listProfileGroupMembers,
  listInvitableFriends, adminListProfileGroups, adminDeleteProfileGroup,
} from '../server/sdk/profile-groups.js';

/*
  Who may do what: for every action, every standing in the profile group (owner, moderator, member, stranger, banned) with the site
  permission, and the people who have the role but not the permission, and the person who holds only profile-groups:admin.

  An action needs BOTH the site permission and the role. profile-groups:admin overrides the role, and stands in for the view, edit,
  members:manage and delete permissions (not for join, which is about the person's own standing, and not for create).
*/

const CREATOR_GROUP = 'kempo-profiles:Group Creators';
let moves = 0;
const STANDINGS = ['owner', 'moderator', 'member', 'outsider', 'banned', 'invitee'];

/*
  `roles`: the standings that may do it. `permission`: the site permission that is also needed. `admin`: whether profile-groups:admin alone does it.
  `denied`: the code for a standing that may not, when it is not 403. `policy`: the join policy of the profile group the action needs.
  `call(w, person)` makes the call. `check(w, person)` says what must be true afterwards.
*/
const ACTIONS = [
  {
    name: 'change the name and description', permission: 'edit', roles: ['owner', 'moderator'], admin: true,
    call: (w, who) => updateProfileGroup({ actor: who.id, profileGroupId: w.id, name: 'A New Name', description: 'New words' }),
    check: async (w) => expect((await getProfileGroup(w.id, { viewer: w.owner.id }))[1].name === 'A New Name', 'the name changed'),
  },
  {
    name: 'change the visibility, join policy and address', permission: 'edit', roles: ['owner'], admin: true,
    call: (w, who) => updateProfileGroup({ actor: who.id, profileGroupId: w.id, visibility: 'private', joinPolicy: 'invite', slug: `moved-club-${++moves}` }),
    check: async (w) => { const g = (await getProfileGroup(w.id, { viewer: w.owner.id }))[1]; expect(g.visibility === 'private' && g.joinPolicy === 'invite' && g.slug.startsWith('moved-club-'), 'the settings changed'); },
  },
  {
    name: 'invite a person', permission: 'members:manage', roles: ['owner', 'moderator'], admin: true, policy: 'invite',
    call: (w, who) => inviteToProfileGroup({ actor: who.id, profileGroupId: w.id, userId: w.outsider.id }),
    check: async (w) => expect((await rowOf(w.id, w.outsider.id))?.status === 'invited', 'invited'),
  },
  {
    name: 'approve a request', permission: 'members:manage', roles: ['owner', 'moderator'], admin: true, policy: 'request',
    call: (w, who) => respondToProfileGroupRequest({ actor: who.id, profileGroupId: w.id, userId: w.requester.id, approve: true }),
    check: async (w) => expect((await rowOf(w.id, w.requester.id))?.status === 'member', 'approved'),
  },
  {
    name: 'turn down a request', permission: 'members:manage', roles: ['owner', 'moderator'], admin: true, policy: 'request',
    call: (w, who) => respondToProfileGroupRequest({ actor: who.id, profileGroupId: w.id, userId: w.requester.id, approve: false }),
    check: async (w) => expect(!await rowOf(w.id, w.requester.id), 'turned down'),
  },
  {
    name: 'remove a member', permission: 'members:manage', roles: ['owner', 'moderator'], admin: true,
    call: (w, who) => removeFromProfileGroup({ actor: who.id, profileGroupId: w.id, userId: w.member.id }),
    check: async (w) => expect(!await rowOf(w.id, w.member.id), 'removed'),
  },
  {
    name: 'ban a person', permission: 'members:manage', roles: ['owner', 'moderator'], admin: true,
    call: (w, who) => banFromProfileGroup({ actor: who.id, profileGroupId: w.id, userId: w.member.id }),
    check: async (w) => expect((await rowOf(w.id, w.member.id))?.status === 'banned', 'banned'),
  },
  {
    name: 'lift a ban', permission: 'members:manage', roles: ['owner', 'moderator'], admin: true,
    call: (w, who) => unbanFromProfileGroup({ actor: who.id, profileGroupId: w.id, userId: w.banned.id }),
    check: async (w) => expect(!await rowOf(w.id, w.banned.id), 'unbanned'),
  },
  {
    name: 'make a moderator', permission: 'members:manage', roles: ['owner'], admin: true,
    call: (w, who) => setProfileGroupRole({ actor: who.id, profileGroupId: w.id, userId: w.member.id, role: 'moderator' }),
    check: async (w) => expect((await rowOf(w.id, w.member.id))?.role === 'moderator', 'a moderator'),
  },
  {
    name: 'hand the profile group over', permission: 'members:manage', roles: ['owner'], admin: true,
    call: (w, who) => transferProfileGroup({ actor: who.id, profileGroupId: w.id, userId: w.member.id }),
    check: async (w) => expect((await rowOf(w.id, w.member.id))?.role === 'owner', 'handed over'),
  },
  {
    name: 'delete the profile group', permission: 'delete', roles: ['owner'], admin: true,
    call: (w, who) => deleteProfileGroup({ actor: who.id, profileGroupId: w.id }),
    check: async (w) => expect((await getProfileGroup(w.id, { viewer: w.owner.id }))[0]?.code === 404, 'deleted'),
  },
  {
    name: 'list the people waiting', permission: 'members:manage', roles: ['owner', 'moderator'], admin: true, policy: 'request',
    call: (w, who) => listProfileGroupMembers({ profileGroupId: w.id, viewer: who.id, status: 'requested' }),
  },
  {
    name: 'list friends to invite', permission: 'members:manage', roles: ['owner', 'moderator'], admin: true,
    call: (w, who) => listInvitableFriends({ actor: who.id, profileGroupId: w.id }),
  },
  {
    name: 'join an open profile group', permission: 'join', roles: ['outsider', 'invitee'], admin: false, policy: 'open',
    denied: { owner: 409, moderator: 409, member: 409, banned: 403 },
    call: (w, who) => joinProfileGroup({ actor: who.id, profileGroupId: w.id }),
    check: async (w, standing) => expect((await rowOf(w.id, w[standing].id))?.status === 'member', 'joined'),
  },
  {
    name: 'ask to join', permission: 'join', roles: ['outsider'], admin: false, policy: 'request',
    denied: { owner: 409, moderator: 409, member: 409, banned: 403, invitee: 409 },
    call: (w, who) => requestToJoinProfileGroup({ actor: who.id, profileGroupId: w.id }),
    check: async (w) => expect((await rowOf(w.id, w.outsider.id))?.status === 'requested', 'asked'),
  },
  {
    name: 'accept an invitation', permission: 'join', roles: ['invitee'], admin: false, policy: 'invite',
    denied: { owner: 404, moderator: 404, member: 404, outsider: 404, banned: 404 },
    call: (w, who) => respondToProfileGroupInvite({ actor: who.id, profileGroupId: w.id, accept: true }),
    check: async (w) => expect((await rowOf(w.id, w.invitee.id))?.status === 'member', 'accepted'),
  },
  {
    name: 'leave', permission: 'join', roles: ['moderator', 'member'], admin: false,
    denied: { owner: 409, outsider: 404, banned: 404, invitee: 404 },
    call: (w, who) => leaveProfileGroup({ actor: who.id, profileGroupId: w.id }),
    check: async (w, standing) => expect(!await rowOf(w.id, w[standing].id), 'left'),
  },
];


const matrix = action => async ({ pass }) => {
  await purgeAll();
  let trials = 0;
  const policy = action.policy || 'open';
  const w = await world({ joinPolicy: policy });
  const admin = await makeModeratorUser('admin');

  // 1. Refusals, which change nothing, so one profile group does for all of them
  for(const standing of STANDINGS){
    if(action.roles.includes(standing)) continue;
    const code = action.denied?.[standing] ?? 403;
    const result = await action.call(w, w[standing]);
    expect(result[0]?.code === code && result[1] === null, `${standing} must not "${action.name}": expected ${code}, got ${JSON.stringify(result).slice(0, 200)}`);
    trials++;
  }

  // 2. The role without the site permission
  if(action.permission === 'join'){
    await revokeUsers('profile-groups:join');
    for(const standing of action.roles){
      const result = await action.call(w, w[standing]);
      expect(result[0]?.code === 403, `${standing} with the role but without profile-groups:join must not "${action.name}", got ${JSON.stringify(result).slice(0, 200)}`);
      trials++;
    }
    await grantUsers('profile-groups:join');
  } else {
    for(const standing of action.roles){
      await removeUserFromGroup(w[standing].id, CREATOR_GROUP);
      const result = await action.call(w, w[standing]);
      expect(result[0]?.code === 403, `${standing} with the role but without profile-groups:${action.permission} must not "${action.name}", got ${JSON.stringify(result).slice(0, 200)}`);
      trials++;
    }
  }

  // 3. A person holding profile-groups:admin (and what everyone holds), who is in none of it
  if(action.admin){
    const result = await action.call(w, admin);
    expect(result[0] === null, `the admin override must "${action.name}", got ${JSON.stringify(result).slice(0, 200)}`);
    await action.check?.(w, 'admin');
    trials++;
  }

  // 4. Each standing that may do it, with the permission, in a profile group of its own
  for(const standing of action.roles){
    const fresh = await world({ joinPolicy: policy });
    const result = await action.call(fresh, fresh[standing]);
    expect(result[0] === null, `${standing} must "${action.name}", got ${JSON.stringify(result).slice(0, 200)}`);
    await action.check?.(fresh, standing);
    trials++;
  }
  pass(`${trials} combinations`);
};

const suite = () => ({
  ...Object.fromEntries(ACTIONS.map(action => [`${action.name}: the role and the site permission are both needed${action.admin ? ', and the admin override does it' : ''}`, matrix(action)])),

  'reading: viewing needs profile-groups:view, and the admin override stands in for it': async ({ pass }) => {
    await purgeAll();
    const w = await world();
    const admin = await makeModeratorUser('viewer-admin');
    await revokeUsers('profile-groups:view');

    for(const standing of ['owner', 'moderator', 'member', 'outsider']){
      refused(await getProfileGroup(w.id, { viewer: w[standing].id }), 403, `${standing} reading without the permission`);
      refused(await listProfileGroups({ viewer: w[standing].id }), 403, `${standing} listing without the permission`);
      refused(await listMyProfileGroups(w[standing].id), 403, `${standing} listing their own without the permission`);
      refused(await listProfileGroupMembers({ profileGroupId: w.id, viewer: w[standing].id }), 403, `${standing} listing the people without the permission`);
      refused(await joinProfileGroup({ actor: w[standing].id, profileGroupId: w.id }), 403, `${standing} joining without view`);
    }
    expect(ok(await getProfileGroup(w.id, { viewer: admin.id }), 'the admin').name === 'Chess Club', 'the admin override reads it');
    expect(ok(await listProfileGroups({ viewer: admin.id }), 'listing').total === 1, 'and lists');
    await grantUsers('profile-groups:view');
    pass('view');
  },

  'creating needs profile-groups:create; the admin override does not give it, and nor does being a member': async ({ pass }) => {
    await purgeAll();
    const member = await makeMember('plain');
    const creator = await makeCreator('maker');
    const admin = await makeModeratorUser('only-admin');
    refused(await createProfileGroup({ actor: member.id, name: 'Nope Club' }), 403, 'a member creating');
    refused(await createProfileGroup({ actor: admin.id, name: 'Nope Club' }), 403, 'the admin override creating');
    ok(await createProfileGroup({ actor: creator.id, name: 'Yes Club' }), 'a creator');
    ok(await createProfileGroup({ actor: (await makeMember('both', { moderator: true, creator: true })).id, name: 'Both Club' }), 'a person with both');
    pass('create');
  },

  'the owner who lost profile-groups:members:manage cannot manage people, and one who lost edit cannot change settings, and nothing is half done': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });
    await removeUserFromGroup(w.owner.id, CREATOR_GROUP);

    refused(await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, name: 'Renamed Anyway' }), 403, 'renaming');
    refused(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id }), 403, 'inviting');
    refused(await respondToProfileGroupRequest({ actor: w.owner.id, profileGroupId: w.id, userId: w.requester.id, approve: true }), 403, 'approving');
    refused(await deleteProfileGroup({ actor: w.owner.id, profileGroupId: w.id }), 403, 'deleting');
    // What a member may always do needs only join
    expect(ok(await getProfileGroup(w.id, { viewer: w.owner.id }), 'reading').can.edit === false && ok(await getProfileGroup(w.id, { viewer: w.owner.id }), 'reading').can.manageMembers === false, 'the screen is told they cannot');
    expect((await rowOf(w.id, w.requester.id)).status === 'requested', 'and nothing changed');
    pass('lost permissions');
  },

  'the admin override acts in any profile group, even a secret one it is not in, and still never touches the owner': async ({ pass }) => {
    await purgeAll();
    const w = await world({ visibility: 'secret', joinPolicy: 'request' });
    const admin = await makeModeratorUser('override');

    expect(ok(await getProfileGroup(w.id, { viewer: admin.id }), 'a secret group, not a member').can.delete === true, 'sees it and may do everything');
    expect(ok(await listProfileGroupMembers({ profileGroupId: w.id, viewer: admin.id }), 'its people').total === 3, 'reads its people');
    expect(ok(await listProfileGroupMembers({ profileGroupId: w.id, viewer: admin.id, status: 'requested' }), 'its requests').total === 1, 'and who is waiting');

    refused(await removeFromProfileGroup({ actor: admin.id, profileGroupId: w.id, userId: w.owner.id }), 403, 'removing the owner');
    refused(await banFromProfileGroup({ actor: admin.id, profileGroupId: w.id, userId: w.owner.id }), 403, 'banning the owner');
    refused(await setProfileGroupRole({ actor: admin.id, profileGroupId: w.id, userId: w.owner.id, role: 'member' }), 403, 'demoting the owner');
    ok(await removeFromProfileGroup({ actor: admin.id, profileGroupId: w.id, userId: w.moderator.id }), 'removing a moderator, which only an owner otherwise may');
    ok(await banFromProfileGroup({ actor: admin.id, profileGroupId: w.id, userId: w.member.id }), 'banning a member');
    ok(await respondToProfileGroupRequest({ actor: admin.id, profileGroupId: w.id, userId: w.requester.id, approve: true }), 'approving');
    ok(await updateProfileGroup({ actor: admin.id, profileGroupId: w.id, visibility: 'public' }), 'changing the settings');
    ok(await transferProfileGroup({ actor: admin.id, profileGroupId: w.id, userId: w.requester.id }), 'handing it over');
    expect((await rowOf(w.id, w.owner.id)).role === 'moderator', 'the old owner is a moderator');
    expect(ok(await deleteProfileGroup({ actor: admin.id, profileGroupId: w.id }), 'deleting').deleted, 'and deletes it');
    pass('admin');
  },

  'the admin screen: admin:view lists, profile-groups:admin deletes, a plain member does neither': async ({ pass }) => {
    await purgeAll();
    const w = await world();
    const viewer = await makeMember('screen', { profileGroups: [] });
    refused(await adminListProfileGroups({ actor: viewer.id }), 403, 'a member listing');
    refused(await adminDeleteProfileGroup({ actor: viewer.id, profileGroupId: w.id }), 403, 'a member deleting');
    refused(await adminDeleteProfileGroup({ actor: w.owner.id, profileGroupId: w.id }), 403, 'the owner using the admin delete');
    const admin = await makeModeratorUser('screen-admin');
    expect(ok(await adminListProfileGroups({ actor: admin.id }), 'listing').total === 1, 'an admin lists');
    refused(await adminDeleteProfileGroup({ actor: admin.id, profileGroupId: 'no-such-group' }), 404, 'deleting nothing');
    expect(ok(await adminDeleteProfileGroup({ actor: admin.id, profileGroupId: w.id }), 'deleting').deleted, 'and deletes');
    refused(await adminListProfileGroups({ actor: 'guest:abc' }), 403, 'a guest id');
    refused(await adminListProfileGroups({ actor: '' }), 400, 'nobody');
    pass('admin screen');
  },

  'guests are refused everywhere, with a message that says to sign in, and a missing person is a 400': async ({ pass }) => {
    await purgeAll();
    const w = await world();
    const guest = await makeGuest();
    const attempts = {
      create: createProfileGroup({ actor: guest.id, name: 'Guest Club' }),
      get: getProfileGroup(w.id, { viewer: guest.id }),
      list: listProfileGroups({ viewer: guest.id }),
      mine: listMyProfileGroups(guest.id),
      update: updateProfileGroup({ actor: guest.id, profileGroupId: w.id, name: 'Guest Club' }),
      delete: deleteProfileGroup({ actor: guest.id, profileGroupId: w.id }),
      transfer: transferProfileGroup({ actor: guest.id, profileGroupId: w.id, userId: w.member.id }),
      join: joinProfileGroup({ actor: guest.id, profileGroupId: w.id }),
      request: requestToJoinProfileGroup({ actor: guest.id, profileGroupId: w.id }),
      invite: inviteToProfileGroup({ actor: guest.id, profileGroupId: w.id, userId: w.member.id }),
      accept: respondToProfileGroupInvite({ actor: guest.id, profileGroupId: w.id, accept: true }),
      approve: respondToProfileGroupRequest({ actor: guest.id, profileGroupId: w.id, userId: w.member.id, approve: true }),
      remove: removeFromProfileGroup({ actor: guest.id, profileGroupId: w.id, userId: w.member.id }),
      ban: banFromProfileGroup({ actor: guest.id, profileGroupId: w.id, userId: w.member.id }),
      unban: unbanFromProfileGroup({ actor: guest.id, profileGroupId: w.id, userId: w.banned.id }),
      role: setProfileGroupRole({ actor: guest.id, profileGroupId: w.id, userId: w.member.id, role: 'moderator' }),
      leave: leaveProfileGroup({ actor: guest.id, profileGroupId: w.id }),
      members: listProfileGroupMembers({ profileGroupId: w.id, viewer: guest.id }),
      friends: listInvitableFriends({ actor: guest.id, profileGroupId: w.id }),
    };
    for(const [name, promise] of Object.entries(attempts)){
      const [error, data] = await promise;
      expect(error?.code === 403 && data === null && /sign in/i.test(error.msg), `a guest must be told to sign in for "${name}", got ${JSON.stringify(error)}`);
    }
    // Nobody at all (a visitor with no guest) is a 400 from the SDK; the routes answer 401 before getting here
    refused(await getProfileGroup(w.id, { viewer: null }), 400, 'a visitor with no id');
    refused(await listProfileGroups({}), 400, 'no viewer');
    refused(await createProfileGroup({ name: 'x' }), 400, 'no actor');
    expect(!await rowOf(w.id, guest.id), 'and no row was ever made for a guest');
    pass('guests');
  },

  'profile_groups_enabled off: everything refuses with "turned off", except the people seam and the admin screen, and turning it on again brings it all back': async ({ pass }) => {
    await purgeAll();
    const w = await world();
    const admin = await makeModeratorUser('switch-admin');
    await setConfig('profile_groups_enabled', false);

    for(const [what, result] of [
      ['reading', await getProfileGroup(w.id, { viewer: w.owner.id })],
      ['listing', await listProfileGroups({ viewer: w.owner.id })],
      ['mine', await listMyProfileGroups(w.owner.id)],
      ['creating', await createProfileGroup({ actor: w.owner.id, name: 'Off Club' })],
      ['joining', await joinProfileGroup({ actor: w.outsider.id, profileGroupId: w.id })],
      ['inviting', await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id })],
      ['changing', await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, name: 'Off Club' })],
      ['the people', await listProfileGroupMembers({ profileGroupId: w.id, viewer: w.owner.id })],
    ]){
      const error = refused(result, 403, `${what} while profile groups are off`);
      expect(/turned off/i.test(error.msg), `${what}: says it is turned off, got ${error.msg}`);
    }
    expect(ok(await adminListProfileGroups({ actor: admin.id }), 'the admin screen').total === 1, 'an administrator can still see them');
    expect(ok(await adminDeleteProfileGroup({ actor: admin.id, profileGroupId: w.id }), 'and clean up').deleted, 'and delete them');
    await resetConfig();
    expect(ok(await createProfileGroup({ actor: w.owner.id, name: 'On Again' }), 'turned on').name === 'On Again', 'and it works again');
    pass('switch');
  },
});

export default databaseReachable
  ? {
    'setup: install kempo-profiles': async ({ pass }) => { await install(); pass('installed'); },
    ...suite(),
    'cleanup: remove everything the suite created': async ({ pass }) => { await purgeAll(); await uninstall(); pass('removed'); },
  }
  : skipped('profile groups permissions');
