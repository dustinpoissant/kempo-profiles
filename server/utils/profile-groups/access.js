import { isGuestId } from 'kempo/server/sdk.js';
import { holds } from '../profiles/permissions.js';
import { readBoolean, readNumber } from '../profiles/settings.js';

/*
  Who may do what with a profile group. Two things decide it, and an action needs both:

    the SITE PERMISSION   whether this person may do this kind of thing at all (kempo-profiles:profile-groups:*), from their kempo user groups
    the ROLE              where: owner, moderator or member of THIS profile group

  `profile-groups:admin` overrides the role check, and, because its description is "do all of the above in ANY profile group", it stands in
  for the site permissions of view, edit, members:manage and delete as well (not for create or join, which are about the person's own
  standing and not about someone else's profile group). So the Moderators permission group, which holds only `admin` and the admin
  screen's permissions, can act in every profile group.

  Everything below the permission lookup is a pure function of rows, so the same rules run in a preflight read and again inside the
  transaction that makes the change.
*/

export const GUEST_REFUSAL = { code: 403, msg: 'Guests cannot do that. Sign in first' };
export const NOT_FOUND = { code: 404, msg: 'That profile group cannot be found' };
export const NOT_A_MANAGER = { code: 403, msg: 'Only the owner or a moderator can do that' };
export const NOT_THE_OWNER = { code: 403, msg: 'Only the owner can do that' };

const PERMISSIONS = ['view', 'join', 'create', 'edit', 'members:manage', 'delete', 'admin'];

/* What the person holds, with `admin` already standing in for what it stands in for. */
export const permissionsOf = async (actor) => {
  const held = Object.fromEntries(await Promise.all(PERMISSIONS.map(async name => [name, await holds({ id: actor }, `profile-groups:${name}`)])));
  const admin = held.admin;
  return {
    admin,
    view: held.view || admin,
    join: held.join,
    create: held.create,
    edit: held.edit || admin,
    manage: held['members:manage'] || admin,
    delete: held.delete || admin,
  };
};

export const limitsOf = async () => ({
  maxOwned: await readNumber('profile_groups_max_owned'),
  maxJoined: await readNumber('profile_groups_max_joined'),
  maxMembers: await readNumber('profile_groups_max_members'),
});

/*
  The start of every operation: someone, signed in (not a guest), on a site that has profile groups switched on. Returns
  `[null, { actor, perms, limits }]`. A guest is told to sign in before being told anything else.
*/
export const begin = async (actor, { needs = [], ignoreSwitch = false } = {}) => {
  if(typeof actor !== 'string' || !actor) return [{ code: 400, msg: 'Say who is asking' }, null];
  if(isGuestId(actor)) return [GUEST_REFUSAL, null];
  if(!ignoreSwitch && !await readBoolean('profile_groups_enabled')) return [{ code: 403, msg: 'Profile groups are turned off' }, null];

  const perms = await permissionsOf(actor);
  for(const need of needs){
    if(!perms[need]) return [{ code: 403, msg: MESSAGES[need] || 'Insufficient permissions' }, null];
  }
  return [null, { actor, perms, limits: await limitsOf() }];
};

const MESSAGES = {
  view: 'You cannot view profile groups',
  join: 'You cannot join profile groups',
  create: 'You cannot create profile groups',
  edit: 'You cannot change profile groups',
  manage: 'You cannot manage the people in profile groups',
  delete: 'You cannot delete profile groups',
};

/*
  Rows
*/

export const isMember = row => row?.status === 'member';
export const roleOf = row => (isMember(row) ? row.role : null);
export const isManager = row => ['owner', 'moderator'].includes(roleOf(row));
export const isOwner = row => roleOf(row) === 'owner';

/*
  May this person know the profile group exists. Public and private ones, yes; a secret one only if they are in it or have been invited
  to it (or hold `admin`). Everyone else is told it does not exist.
*/
export const canSee = (profileGroup, row, perms) => {
  if(!profileGroup) return false;
  if(perms.admin) return true;
  if(isMember(row) || row?.status === 'invited') return true;
  return profileGroup.visibility !== 'secret';
};

/* May this person change the people in it: the site permission, and owner or moderator (or admin) */
export const mayManage = (row, perms) => perms.manage && (perms.admin || isManager(row));

/* The owner's own powers (roles, ownership, delete, visibility): the site permission, and owner (or admin) */
export const mayAsOwner = (row, perms, permission) => Boolean(perms[permission]) && (perms.admin || isOwner(row));

/* May this person see who is in it */
export const maySeeMembers = (profileGroup, row, perms) => perms.admin || isMember(row) || (profileGroup.visibility === 'public' && perms.view);

/*
  What a person may do to a person: nobody removes or bans the owner (ownership moves by transfer), and only an owner (or admin) acts on
  a moderator. Returns an error, or null.
*/
export const checkTarget = ({ actorRow, perms, targetRow, verb }) => {
  const role = roleOf(targetRow);
  if(role === 'owner') return { code: 403, msg: `The owner cannot be ${verb}. Transfer the profile group to someone else first` };
  if(role === 'moderator' && !(perms.admin || isOwner(actorRow))) return { code: 403, msg: 'Only the owner can do that to a moderator' };
  return null;
};

/* What the screen may offer this person, from the same rules the routes use. The routes decide again. */
export const abilitiesOf = (profileGroup, row, perms, { memberCount = 0, limits = null } = {}) => {
  const status = row?.status || null;
  const full = Boolean(limits?.maxMembers) && memberCount >= limits.maxMembers;
  return {
    view: perms.view,
    seeMembers: Boolean(maySeeMembers(profileGroup, row, perms)),
    join: Boolean(perms.join && status !== 'banned' && status !== 'member' && status !== 'requested' && (status === 'invited' || profileGroup.joinPolicy === 'open') && !full),
    request: Boolean(perms.join && !status && profileGroup.joinPolicy === 'request'),
    answerInvitation: Boolean(perms.join && status === 'invited'),
    leave: Boolean(perms.join && ((status === 'member' && row.role !== 'owner') || status === 'requested')),
    edit: Boolean(perms.edit && (perms.admin || isManager(row))),
    editSettings: mayAsOwner(row, perms, 'edit'),
    manageMembers: Boolean(mayManage(row, perms)),
    setRoles: mayAsOwner(row, perms, 'manage'),
    transfer: mayAsOwner(row, perms, 'manage'),
    delete: mayAsOwner(row, perms, 'delete'),
  };
};

export const ownerOnlyFields = ['slug', 'visibility', 'joinPolicy'];
