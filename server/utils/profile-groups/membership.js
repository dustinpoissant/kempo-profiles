import {
  findGroupById, idOfRef, findMember, findMembers, putMember, deleteMember, setMemberRole, listMemberRows, listManagerIds, accountExists,
} from './store.js';
import { findProfileByUsername } from '../profiles/store.js';
import { STATUSES, ROLES, MAX_PENDING_INVITATIONS, MAX_PENDING_REQUESTS } from './rules.js';
import {
  begin, permissionsOf, canSee, mayManage, mayAsOwner, maySeeMembers, checkTarget, isMember, NOT_FOUND, NOT_A_MANAGER, NOT_THE_OWNER,
} from './access.js';
import { mutate, peek } from './transaction.js';
import { present } from './present.js';
import { tellInvited, tellRequested, tellApproved, clearInvitation, clearRequest } from './notifications.js';
import { mayInvite, friendsOf, friendsAvailable } from './friends.js';
import { notify, guard } from '../profiles/hooks.js';
import { getPeople } from '../profiles/people.js';

/*
  The people in a profile group: joining, asking, inviting, answering, removing, banning, roles and leaving.

  A change is made by `mutate` (see transaction.js): decided once from a plain read so the person gets the right refusal, then decided
  again inside a transaction that holds the profile group's lock, so the limits (a full profile group, a person's own cap) hold when many
  people ask at once. A rule is written once, as a `decide` function of what was read, and used both times.

  Order of refusals, for every action: the person must be signed in (403 sign in), the site permission must be held (403), the profile
  profile group must exist AND be one this person may know about (404 for a secret one they are not in, never 403), and only then the role
  (403) and the state of the people involved (404, 409, 429).
*/

const seen = (state, ctx) => (state.profileGroup && canSee(state.profileGroup, state.actorRow, ctx.perms) ? null : NOT_FOUND);

const MAX_PAGE = 200;

/* The limits a person becoming a member runs into: a full profile group, and the person's own number of profile groups */
const limitError = (state, ctx, { self }) => {
  const { maxMembers, maxJoined } = ctx.limits;
  if(maxMembers && state.memberCount >= maxMembers) return { code: 429, msg: 'This profile group is full' };
  if(maxJoined && state.targetJoined >= maxJoined){
    return { code: 429, msg: self ? `You can be in at most ${maxJoined} profile groups` : 'That person is in the most profile groups allowed' };
  }
  return null;
};

const becomeMember = (tx, { state, userId, invitedBy = null }) => putMember({
  profileGroupId: state.profileGroup.id, userId, role: 'member', status: 'member', invitedBy: invitedBy ?? state.targetRow?.invitedBy ?? null, joinedAt: new Date(),
}, tx);

const beforeJoin = (profileGroupId, userId, stage) => () => guard('profile-groups:before_join', { profileGroupId, userId, stage });

/*
  Joining
*/

const decideJoin = (ctx, { invitationRequired = false } = {}) => (state) => {
  const hidden = seen(state, ctx);
  if(hidden) return [hidden, null];

  const row = state.actorRow;
  if(invitationRequired && row?.status !== 'invited') return [{ code: 404, msg: 'You have no invitation to this profile group' }, null];
  if(row?.status === 'member') return [{ code: 409, msg: 'You are already in this profile group' }, null];
  if(row?.status === 'banned') return [{ code: 403, msg: 'You cannot join this profile group' }, null];
  if(row?.status === 'requested') return [{ code: 409, msg: 'You have already asked to join this profile group' }, null];

  const invited = row?.status === 'invited';
  if(!invited && state.profileGroup.joinPolicy === 'request') return [{ code: 403, msg: 'This profile group needs approval. Ask to join it' }, null];
  if(!invited && state.profileGroup.joinPolicy === 'invite') return [{ code: 403, msg: 'This profile group is by invitation only' }, null];

  const limit = limitError(state, ctx, { self: true });
  if(limit) return [limit, null];
  return [null, { via: invited ? 'invitation' : 'join' }];
};

const join = async ({ actor, profileGroupId, ctx, invitationRequired, stage }) => {
  const [error, result] = await mutate({
    profileGroupId, actor, targetId: actor, lockUsers: [actor],
    decide: decideJoin(ctx, { invitationRequired }),
    guard: beforeJoin(profileGroupId, actor, stage),
    apply: async (tx, state, plan) => ({ row: await becomeMember(tx, { state, userId: actor }), profileGroup: state.profileGroup, via: plan.via }),
  });
  if(error) return [error, null];

  if(result.via === 'invitation') await clearInvitation(profileGroupId, actor);
  await notify('profile-groups:member_joined', { profileGroupId, userId: actor, via: result.via, actor });
  return [null, await present({ profileGroup: result.profileGroup, viewer: actor, perms: ctx.perms, limits: ctx.limits })];
};

/* Join a profile group that is open, or one you have an invitation to */
export const joinProfileGroup = async ({ actor, profileGroupId } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['view', 'join'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);
  return join({ actor, profileGroupId, ctx, invitationRequired: false, stage: 'join' });
};

/* Accept or decline an invitation. Declining forgets it, so the person may be invited again. */
export const respondToProfileGroupInvite = async ({ actor, profileGroupId, accept } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['view', 'join'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);
  if(typeof accept !== 'boolean') return [{ code: 400, msg: 'Say whether to accept: accept is true or false' }, null];

  if(accept) return join({ actor, profileGroupId, ctx, invitationRequired: true, stage: 'accept' });

  const [error] = await mutate({
    profileGroupId, actor, targetId: actor,
    decide: (state) => {
      const hidden = seen(state, ctx);
      if(hidden) return [hidden, null];
      return state.actorRow?.status === 'invited' ? [null, null] : [{ code: 404, msg: 'You have no invitation to this profile group' }, null];
    },
    apply: (tx, state) => deleteMember(state.profileGroup.id, actor, tx),
  });
  if(error) return [error, null];
  await clearInvitation(profileGroupId, actor);
  return [null, { declined: true, id: profileGroupId }];
};

/*
  Asking to join
*/

export const requestToJoinProfileGroup = async ({ actor, profileGroupId } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['view', 'join'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);

  const decide = (state) => {
    const hidden = seen(state, ctx);
    if(hidden) return [hidden, null];
    const row = state.actorRow;
    if(row?.status === 'member') return [{ code: 409, msg: 'You are already in this profile group' }, null];
    if(row?.status === 'banned') return [{ code: 403, msg: 'You cannot join this profile group' }, null];
    if(row?.status === 'requested') return [{ code: 409, msg: 'You have already asked to join this profile group' }, null];
    if(row?.status === 'invited') return [{ code: 409, msg: 'You have an invitation to this profile group. Accept it' }, null];
    if(state.profileGroup.joinPolicy === 'open') return [{ code: 409, msg: 'This profile group is open. Join it' }, null];
    if(state.profileGroup.joinPolicy === 'invite') return [{ code: 403, msg: 'This profile group is by invitation only' }, null];
    if(state.pendingRequests >= MAX_PENDING_REQUESTS) return [{ code: 429, msg: 'This profile group has too many requests waiting. Try again later' }, null];
    return [null, null];
  };

  const [error, result] = await mutate({
    profileGroupId, actor, targetId: actor, decide,
    guard: beforeJoin(profileGroupId, actor, 'request'),
    apply: async (tx, state) => {
      await putMember({ profileGroupId: state.profileGroup.id, userId: actor, role: 'member', status: 'requested' }, tx);
      return state.profileGroup;
    },
  });
  if(error) return [error, null];

  const managerIds = [];
  for(const id of await listManagerIds(profileGroupId)){
    if(id !== actor && (await permissionsOf(id)).manage) managerIds.push(id);
  }
  await tellRequested({ profileGroup: result, userId: actor, managerIds });
  await notify('profile-groups:requested', { profileGroupId, userId: actor });
  return [null, await present({ profileGroup: result, viewer: actor, perms: ctx.perms, limits: ctx.limits })];
};

/* Approve or turn down someone's request. Turning it down forgets it, silently. */
export const respondToProfileGroupRequest = async ({ actor, profileGroupId, userId, approve } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['view', 'manage'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);
  if(typeof userId !== 'string' || !userId) return [{ code: 400, msg: 'Say whose request it is' }, null];
  if(typeof approve !== 'boolean') return [{ code: 400, msg: 'Say whether to approve: approve is true or false' }, null];

  const decide = (state) => {
    const hidden = seen(state, ctx);
    if(hidden) return [hidden, null];
    if(!mayManage(state.actorRow, ctx.perms)) return [NOT_A_MANAGER, null];
    if(state.targetRow?.status !== 'requested') return [{ code: 404, msg: 'That person has not asked to join' }, null];
    if(!approve) return [null, null];
    const limit = limitError(state, ctx, { self: false });
    return limit ? [limit, null] : [null, null];
  };

  const [error, result] = await mutate({
    profileGroupId, actor, targetId: userId, decide, lockUsers: [userId],
    guard: approve ? beforeJoin(profileGroupId, userId, 'approve') : null,
    apply: async (tx, state) => {
      if(approve) await becomeMember(tx, { state, userId });
      else await deleteMember(state.profileGroup.id, userId, tx);
      return state.profileGroup;
    },
  });
  if(error) return [error, null];

  await clearRequest(profileGroupId, userId);
  if(!approve) return [null, { userId, declined: true }];
  await tellApproved({ profileGroup: result, userId });
  await notify('profile-groups:member_joined', { profileGroupId, userId, via: 'request', actor });
  return [null, { userId, status: 'member', role: 'member' }];
};

/*
  Inviting
*/

/*
  Invite a person, by `userId` or by exact `username`. Never by browsing: a person who cannot be found by the inviter (blocked either way,
  or whose contact policy says no) is "not found", the same as one who does not exist.
*/
export const inviteToProfileGroup = async ({ actor, profileGroupId, userId, username } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['view', 'manage'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);
  if(!userId && !username) return [{ code: 400, msg: 'Say who to invite: a userId or a username' }, null];
  if((userId && typeof userId !== 'string') || (username && typeof username !== 'string')) return [{ code: 400, msg: 'Say who to invite: a userId or a username' }, null];

  // The role comes first: someone who may not invite learns nothing about who exists
  const [roleError] = await peek({ profileGroupId, actor, decide: (state) => {
    const hidden = seen(state, ctx);
    if(hidden) return [hidden, null];
    return mayManage(state.actorRow, ctx.perms) ? [null, null] : [NOT_A_MANAGER, null];
  } });
  if(roleError) return [roleError, null];

  const notFound = [{ code: 404, msg: 'That person cannot be found' }, null];
  let targetId = userId || null;
  if(!targetId){
    const row = await findProfileByUsername(username.trim().replace(/^@/, '').toLowerCase());
    if(!row || row.kind !== 'user') return notFound;
    targetId = row.id;
  }
  if(targetId === actor) return [{ code: 400, msg: 'You cannot invite yourself' }, null];
  if(!await accountExists(targetId) || !await mayInvite({ from: actor, to: targetId })) return notFound;

  const [error, result] = await mutate({
    profileGroupId, actor, targetId,
    decide: (state) => {
      const hidden = seen(state, ctx);
      if(hidden) return [hidden, null];
      if(!mayManage(state.actorRow, ctx.perms)) return [NOT_A_MANAGER, null];
      const status = state.targetRow?.status;
      if(status === 'member') return [{ code: 409, msg: 'That person is already in this profile group' }, null];
      if(status === 'invited') return [{ code: 409, msg: 'That person has already been invited' }, null];
      if(status === 'requested') return [{ code: 409, msg: 'That person has asked to join. Approve the request' }, null];
      if(status === 'banned') return [{ code: 409, msg: 'That person is banned from this profile group. Unban them first' }, null];
      if(state.pendingInvitations >= MAX_PENDING_INVITATIONS) return [{ code: 429, msg: 'This profile group has too many invitations waiting. Try again later' }, null];
      return [null, null];
    },
    apply: async (tx, state) => {
      await putMember({ profileGroupId: state.profileGroup.id, userId: targetId, role: 'member', status: 'invited', invitedBy: actor }, tx);
      return state.profileGroup;
    },
  });
  if(error) return [error, null];

  await tellInvited({ profileGroup: result, userId: targetId, invitedBy: actor });
  await notify('profile-groups:invited', { profileGroupId, userId: targetId, invitedBy: actor });
  return [null, { userId: targetId, status: 'invited' }];
};

/*
  Your friends who could be invited: those with no standing in the profile group yet. `available` is false when the friends part of
  this extension is not installed, and the screen then offers only "by username".
*/
export const listInvitableFriends = async ({ actor, profileGroupId, limit = 50 } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['view', 'manage'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);

  const [roleError] = await peek({ profileGroupId, actor, decide: (state) => {
    const hidden = seen(state, ctx);
    if(hidden) return [hidden, null];
    return mayManage(state.actorRow, ctx.perms) ? [null, null] : [NOT_A_MANAGER, null];
  } });
  if(roleError) return [roleError, null];

  if(!await friendsAvailable()) return [null, { available: false, people: [] }];
  const friends = await friendsOf({ userId: actor, limit: 500 });
  if(!friends) return [null, { available: false, people: [] }];

  const standing = await findMembers(profileGroupId, friends.map(card => card.id));
  const wanted = Math.max(1, Math.min(Number.isInteger(limit) && limit > 0 ? limit : 50, MAX_PAGE));
  return [null, { available: true, people: friends.filter(card => !standing.has(card.id)).slice(0, wanted) }];
};

/*
  Removing, banning, roles
*/

const targetStatus = (state, wanted, message) => (wanted.includes(state.targetRow?.status) ? null : { code: 404, msg: message });

/* Remove a member, or cancel an invitation. Not the owner; a moderator only by the owner. */
export const removeFromProfileGroup = async ({ actor, profileGroupId, userId } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['view', 'manage'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);
  if(typeof userId !== 'string' || !userId) return [{ code: 400, msg: 'Say who to remove' }, null];
  if(userId === actor) return [{ code: 400, msg: 'Use leave to leave a profile group yourself' }, null];

  const [error, result] = await mutate({
    profileGroupId, actor, targetId: userId,
    decide: (state) => {
      const hidden = seen(state, ctx);
      if(hidden) return [hidden, null];
      if(!mayManage(state.actorRow, ctx.perms)) return [NOT_A_MANAGER, null];
      const missing = targetStatus(state, ['member', 'invited'], 'That person is not in this profile group');
      if(missing) return [missing, null];
      const refused = checkTarget({ actorRow: state.actorRow, perms: ctx.perms, targetRow: state.targetRow, verb: 'removed' });
      return refused ? [refused, null] : [null, null];
    },
    apply: async (tx, state) => {
      await deleteMember(state.profileGroup.id, userId, tx);
      return state.targetRow.status;
    },
  });
  if(error) return [error, null];

  if(result === 'invited') await clearInvitation(profileGroupId, userId);
  else await notify('profile-groups:member_removed', { profileGroupId, userId, actor });
  return [null, { userId, removed: true }];
};

/* Ban a person: out if they were in, and they cannot join, ask, or see a secret profile group. Works on someone who was never in it. */
export const banFromProfileGroup = async ({ actor, profileGroupId, userId } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['view', 'manage'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);
  if(typeof userId !== 'string' || !userId) return [{ code: 400, msg: 'Say who to ban' }, null];
  if(userId === actor) return [{ code: 400, msg: 'You cannot ban yourself' }, null];

  const [roleError] = await peek({ profileGroupId, actor, targetId: userId, decide: (state) => {
    const hidden = seen(state, ctx);
    if(hidden) return [hidden, null];
    return mayManage(state.actorRow, ctx.perms) ? [null, null] : [NOT_A_MANAGER, null];
  } });
  if(roleError) return [roleError, null];
  if(!await accountExists(userId)) return [{ code: 404, msg: 'That person cannot be found' }, null];

  const [error, previous] = await mutate({
    profileGroupId, actor, targetId: userId,
    decide: (state) => {
      const hidden = seen(state, ctx);
      if(hidden) return [hidden, null];
      if(!mayManage(state.actorRow, ctx.perms)) return [NOT_A_MANAGER, null];
      if(state.targetRow?.status === 'banned') return [{ code: 409, msg: 'That person is already banned' }, null];
      const refused = checkTarget({ actorRow: state.actorRow, perms: ctx.perms, targetRow: state.targetRow, verb: 'banned' });
      return refused ? [refused, null] : [null, null];
    },
    apply: async (tx, state) => {
      await putMember({ profileGroupId: state.profileGroup.id, userId, role: 'member', status: 'banned' }, tx);
      return state.targetRow?.status || null;
    },
  });
  if(error) return [error, null];

  if(previous === 'invited') await clearInvitation(profileGroupId, userId);
  if(previous === 'requested') await clearRequest(profileGroupId, userId);
  await notify('profile-groups:member_banned', { profileGroupId, userId, actor, wasMember: previous === 'member' });
  return [null, { userId, status: 'banned' }];
};

/* Lift a ban. The person is not a member afterwards: they may ask or join again. */
export const unbanFromProfileGroup = async ({ actor, profileGroupId, userId } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['view', 'manage'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);
  if(typeof userId !== 'string' || !userId) return [{ code: 400, msg: 'Say who to unban' }, null];

  const [error] = await mutate({
    profileGroupId, actor, targetId: userId,
    decide: (state) => {
      const hidden = seen(state, ctx);
      if(hidden) return [hidden, null];
      if(!mayManage(state.actorRow, ctx.perms)) return [NOT_A_MANAGER, null];
      const missing = targetStatus(state, ['banned'], 'That person is not banned');
      return missing ? [missing, null] : [null, null];
    },
    apply: (tx, state) => deleteMember(state.profileGroup.id, userId, tx),
  });
  if(error) return [error, null];

  await notify('profile-groups:member_unbanned', { profileGroupId, userId, actor });
  return [null, { userId, unbanned: true }];
};

/* Make a member a moderator, or a moderator a member. Only the owner. Ownership moves with transferProfileGroup. */
export const setProfileGroupRole = async ({ actor, profileGroupId, userId, role } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['view', 'manage'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);
  if(typeof userId !== 'string' || !userId) return [{ code: 400, msg: 'Say whose role to change' }, null];
  if(!['moderator', 'member'].includes(role)) return [{ code: 400, msg: `A role is one of: ${ROLES.filter(name => name !== 'owner').join(', ')}. Transfer the profile group to make someone the owner` }, null];

  const [error, result] = await mutate({
    profileGroupId, actor, targetId: userId,
    decide: (state) => {
      const hidden = seen(state, ctx);
      if(hidden) return [hidden, null];
      if(!mayAsOwner(state.actorRow, ctx.perms, 'manage')) return [NOT_THE_OWNER, null];
      if(!isMember(state.targetRow)) return [{ code: 404, msg: 'That person is not a member of this profile group' }, null];
      if(state.targetRow.role === 'owner') return [{ code: 403, msg: 'The owner\'s role cannot be changed. Transfer the profile group to someone else first' }, null];
      return [null, null];
    },
    apply: async (tx, state) => {
      const from = state.targetRow.role;
      if(from !== role) await setMemberRole(state.profileGroup.id, userId, role, tx);
      return { from };
    },
  });
  if(error) return [error, null];

  if(result.from !== role) await notify('profile-groups:role_changed', { profileGroupId, userId, from: result.from, to: role, actor });
  return [null, { userId, status: 'member', role }];
};

/* Leave. The owner cannot (transfer or delete first). A pending request is withdrawn the same way. */
export const leaveProfileGroup = async ({ actor, profileGroupId } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['view', 'join'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);

  const [error, result] = await mutate({
    profileGroupId, actor, targetId: actor,
    decide: (state) => {
      const hidden = seen(state, ctx);
      if(hidden) return [hidden, null];
      const row = state.actorRow;
      if(!row || !['member', 'requested'].includes(row.status)) return [{ code: 404, msg: 'You are not in this profile group' }, null];
      if(isMember(row) && row.role === 'owner') return [{ code: 409, msg: 'The owner cannot leave. Transfer the profile group to someone else, or delete it' }, null];
      return [null, null];
    },
    apply: async (tx, state) => {
      await deleteMember(state.profileGroup.id, actor, tx);
      return state.actorRow.status;
    },
  });
  if(error) return [error, null];

  if(result === 'requested') await clearRequest(profileGroupId, actor);
  else await notify('profile-groups:member_left', { profileGroupId, userId: actor, reason: 'left' });
  return [null, { left: true, id: profileGroupId }];
};

/*
  Reading the people
*/

/*
  The people of a profile group as cards, the owner first, then moderators, then the longest-standing. `status` is `member` (default),
  or `invited`, `requested` or `banned`, which only an owner or moderator may see.

  With a `viewer`, it is as they may see it: a secret profile group is a 404 to a stranger and a private one is a 403 (only members see
  who is in it). Without one (`viewer` left out) it is the server-side call a chat room makes to fan out to a profile group's members.
*/
export const listProfileGroupMembers = async ({ profileGroupId, viewer, status = 'member', limit, offset } = {}) => {
  if(!STATUSES.includes(status)) return [{ code: 400, msg: `A status is one of: ${STATUSES.join(', ')}` }, null];
  const paging = {
    limit: Math.max(1, Math.min(Number.isInteger(limit) && limit > 0 ? limit : 50, MAX_PAGE)),
    offset: Math.max(0, Number.isInteger(offset) ? offset : 0),
  };

  let ctx = null;
  if(viewer !== undefined){
    const [denied, begun] = await begin(viewer, { needs: ['view'] });
    if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);
    ctx = begun;
  }

  const profileGroup = await findGroupById(await idOfRef(profileGroupId));
  if(!profileGroup) return [NOT_FOUND, null];

  if(ctx){
    const row = await findMember(profileGroup.id, viewer);
    if(!canSee(profileGroup, row, ctx.perms)) return [NOT_FOUND, null];
    if(status === 'member' && !maySeeMembers(profileGroup, row, ctx.perms)) return [{ code: 403, msg: 'Only members can see who is in this profile group' }, null];
    if(status !== 'member' && !mayManage(row, ctx.perms)) return [NOT_A_MANAGER, null];
  }

  const { rows, total } = await listMemberRows({ profileGroupId: profileGroup.id, status, ...paging });
  const [error, cards] = await getPeople(rows.map(row => row.userId), ctx ? { viewer } : {});
  if(error) return [error, null];

  return [null, {
    total,
    ...paging,
    members: rows.map((row, index) => ({
      userId: row.userId,
      person: cards[index],
      role: row.status === 'member' ? row.role : null,
      status: row.status,
      joinedAt: row.joinedAt,
      invitedBy: ctx && status !== 'member' ? row.invitedBy : undefined,
    })),
  }];
};

/* Is this person a member (not invited, not asking, not banned)? For code that makes a room from a profile group. */
export const isProfileGroupMember = async (profileGroupId, userId) => {
  const row = await findMember(profileGroupId, userId);
  return [null, isMember(row)];
};

/* A member's role (`owner`, `moderator`, `member`), or null for someone who is not a member */
export const getProfileGroupRole = async (profileGroupId, userId) => {
  const row = await findMember(profileGroupId, userId);
  return [null, isMember(row) ? row.role : null];
};
