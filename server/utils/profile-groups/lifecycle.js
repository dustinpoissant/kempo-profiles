import {
  db, newId, isUniqueViolation, idOfRef, findGroupById, findGroupBySlug, findGroupByOldSlug, lockUser, slugTaken, insertGroup, updateGroupRow, holdSlug, releaseSlug,
  deleteGroupRows, countOwned, putMember, setMemberRole, listPending, listPersonRows, searchGroups, memberCounts, findMember,
} from './store.js';
import {
  cleanName, cleanDescription, cleanVisibility, cleanJoinPolicy, validateSlug, slugFromName, slugAttempt, looksLikeId,
} from './rules.js';
import { begin, canSee, mayAsOwner, isManager, NOT_FOUND, NOT_A_MANAGER, NOT_THE_OWNER, ownerOnlyFields } from './access.js';
import { mutate } from './transaction.js';
import { present, presentOne, presentMany } from './present.js';
import { clearAllFor } from './notifications.js';
import { notify } from '../profiles/hooks.js';
import { holds } from '../profiles/permissions.js';
import { getPeople } from '../profiles/people.js';

/*
  Creating, reading, changing, handing over and deleting profile groups. The people in them are in membership.js.

  Every function takes an `actor` (a user id) and checks both the site permission and the role the actor has in the profile group.
  See access.js for how the two combine.
*/

const MAX_LIMIT = 100;

const page = ({ limit, offset }, fallback = 20) => ({
  limit: Math.max(1, Math.min(Number.isInteger(limit) && limit > 0 ? limit : fallback, MAX_LIMIT)),
  offset: Math.max(0, Number.isInteger(offset) ? offset : 0),
});

/* A profile group by its id, its address, or an address it used to have. Returns { profileGroup, current } or null. */
export const resolveProfileGroup = async (ref) => {
  if(typeof ref !== 'string' || !ref || ref.length > 100) return null;
  if(looksLikeId(ref)){
    const profileGroup = await findGroupById(ref);
    return profileGroup ? { profileGroup, current: true } : null;
  }
  const profileGroup = await findGroupBySlug(ref);
  if(profileGroup) return { profileGroup, current: true };
  const old = await findGroupByOldSlug(ref);
  return old ? { profileGroup: old, current: false } : null;
};

/*
  Create
*/

export const createProfileGroup = async ({ actor, name, description, visibility = 'public', joinPolicy = 'open', slug } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['create'] });
  if(denied) return [denied, null];

  const [nameError, cleanedName] = cleanName(name);
  if(nameError) return [nameError, null];
  const [descriptionError, cleanedDescription] = cleanDescription(description);
  if(descriptionError) return [descriptionError, null];
  const [visibilityError, cleanedVisibility] = cleanVisibility(visibility);
  if(visibilityError) return [visibilityError, null];
  const [joinError, cleanedJoin] = cleanJoinPolicy(joinPolicy);
  if(joinError) return [joinError, null];

  const explicit = slug !== undefined && slug !== null && slug !== '';
  const [slugError, cleanedSlug] = explicit ? validateSlug(slug) : [null, null];
  if(slugError) return [slugError, null];
  const base = explicit ? cleanedSlug : slugFromName(cleanedName);

  for(let attempt = 0; attempt < 10; attempt++){
    try {
      const made = await db.transaction(async (tx) => {
        await lockUser(actor, tx);
        if(ctx.limits.maxOwned && await countOwned(actor, tx) >= ctx.limits.maxOwned){
          return [{ code: 429, msg: `You can own at most ${ctx.limits.maxOwned} profile groups` }, null];
        }

        let chosen = base;
        if(explicit){
          if(await slugTaken(base, tx)) return [{ code: 409, msg: 'That address is taken' }, null];
        } else {
          for(let counter = 1; counter < 200; counter++){
            chosen = slugAttempt(base, counter);
            if(!await slugTaken(chosen, tx)) break;
          }
        }

        const now = new Date();
        const profileGroup = await insertGroup({
          id: newId(), slug: chosen, name: cleanedName, description: cleanedDescription,
          visibility: cleanedVisibility, joinPolicy: cleanedJoin, ownerId: actor, createdAt: now, updatedAt: now,
        }, tx);
        await putMember({ profileGroupId: profileGroup.id, userId: actor, role: 'owner', status: 'member', joinedAt: now }, tx);
        return [null, profileGroup];
      });

      const [error, profileGroup] = made;
      if(error) return [error, null];
      await notify('profile-groups:created', { profileGroupId: profileGroup.id, slug: profileGroup.slug, ownerId: actor });
      return [null, await present({ profileGroup, viewer: actor, perms: ctx.perms, limits: ctx.limits })];
    } catch(error) {
      if(!isUniqueViolation(error)) throw error;
      if(explicit) return [{ code: 409, msg: 'That address is taken' }, null];
    }
  }
  return [{ code: 409, msg: 'That address could not be chosen. Try another name' }, null];
};

/*
  Read
*/

/*
  One profile group by id or address. With a `viewer` it is as that person may see it (404 for a secret one they are not in, whatever
  else is true); without one (`viewer` left out), it is the plain row for server-side code that has already decided.
  `current: false` says the address was one the profile group used to have: the screen goes to `slug`.
*/
export const getProfileGroup = async (ref, { viewer } = {}) => {
  if(viewer === undefined){
    const found = await resolveProfileGroup(ref);
    if(!found) return [NOT_FOUND, null];
    const [counts] = await Promise.all([memberCounts([found.profileGroup.id])]);
    return [null, { ...presentOne({ profileGroup: found.profileGroup, row: null, perms: null, memberCount: counts.get(found.profileGroup.id) || 0, limits: null }), ownerId: found.profileGroup.ownerId, current: found.current }];
  }

  const [denied, ctx] = await begin(viewer, { needs: ['view'] });
  if(denied) return [denied, null];

  const found = await resolveProfileGroup(ref);
  if(!found) return [NOT_FOUND, null];
  const row = await findMember(found.profileGroup.id, viewer);
  if(!canSee(found.profileGroup, row, ctx.perms)) return [NOT_FOUND, null];

  return [null, { ...await present({ profileGroup: found.profileGroup, viewer, perms: ctx.perms, limits: ctx.limits }), current: found.current }];
};

/* Profile groups to discover, with a search. Secret ones appear only to their members and the people invited to them. */
export const listProfileGroups = async ({ viewer, query, limit, offset } = {}) => {
  const [denied, ctx] = await begin(viewer, { needs: ['view'] });
  if(denied) return [denied, null];
  if(query !== undefined && query !== null && typeof query !== 'string') return [{ code: 400, msg: 'A search must be text' }, null];

  const paging = page({ limit, offset });
  const term = typeof query === 'string' ? query.trim().slice(0, 100) : '';
  const { rows, total } = await searchGroups({ viewerId: viewer, query: term, ...paging });
  return [null, { profileGroups: await presentMany({ profileGroups: rows, viewer, perms: ctx.perms, limits: ctx.limits }), total, ...paging }];
};

/* Every profile group a person is in, has an invitation to, or has asked to join (a ban is not listed), each with `you` */
export const listMyProfileGroups = async (userId) => {
  const [denied, ctx] = await begin(userId, { needs: ['view'] });
  if(denied) return [denied, null];

  const rows = await listPersonRows(userId, ['member', 'invited', 'requested']);
  const counts = await memberCounts(rows.map(row => row.profileGroup.id));
  return [null, rows.map(({ profileGroup, member }) => presentOne({ profileGroup, row: member, perms: ctx.perms, memberCount: counts.get(profileGroup.id) || 0, limits: ctx.limits }))];
};

/*
  Change
*/

export const updateProfileGroup = async ({ actor, profileGroupId, name, description, slug, visibility, joinPolicy } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['edit'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);

  const changes = {};
  if(name !== undefined){
    const [error, value] = cleanName(name);
    if(error) return [error, null];
    changes.name = value;
  }
  if(description !== undefined){
    const [error, value] = cleanDescription(description);
    if(error) return [error, null];
    changes.description = value;
  }
  if(slug !== undefined){
    const [error, value] = validateSlug(slug);
    if(error) return [error, null];
    changes.slug = value;
  }
  if(visibility !== undefined){
    const [error, value] = cleanVisibility(visibility);
    if(error) return [error, null];
    changes.visibility = value;
  }
  if(joinPolicy !== undefined){
    const [error, value] = cleanJoinPolicy(joinPolicy);
    if(error) return [error, null];
    changes.joinPolicy = value;
  }
  if(!Object.keys(changes).length) return [{ code: 400, msg: 'Nothing to change' }, null];

  const decide = (state) => {
    if(!state.profileGroup || !canSee(state.profileGroup, state.actorRow, ctx.perms)) return [NOT_FOUND, null];
    if(!(ctx.perms.admin || isManager(state.actorRow))) return [NOT_A_MANAGER, null];

    // Only what actually changes: sending back the value it already has is not asking for it
    const real = Object.fromEntries(Object.entries(changes).filter(([field, value]) => state.profileGroup[field] !== value));
    if(ownerOnlyFields.some(field => field in real) && !mayAsOwner(state.actorRow, ctx.perms, 'edit')){
      return [{ code: 403, msg: 'Only the owner can change the address, who can see it, or how people join' }, null];
    }
    return [null, real];
  };

  const [error, result] = await mutate({
    profileGroupId, actor, decide,
    apply: async (tx, state, real) => {
      if(!Object.keys(real).length) return { profileGroup: state.profileGroup, changed: [] };
      if(real.slug && await slugTaken(real.slug, tx, state.profileGroup.id)) return { conflict: true };
      const profileGroup = await updateGroupRow(state.profileGroup.id, real, tx);
      if(real.slug){
        await holdSlug(state.profileGroup.slug, state.profileGroup.id, tx);
        await releaseSlug(real.slug, tx);
      }
      return { profileGroup, changed: Object.keys(real) };
    },
  }).catch((thrown) => {
    if(isUniqueViolation(thrown)) return [{ code: 409, msg: 'That address is taken' }, null];
    throw thrown;
  });

  if(error) return [error, null];
  if(result.conflict) return [{ code: 409, msg: 'That address is taken' }, null];
  if(result.changed.length) await notify('profile-groups:updated', { profileGroupId, changed: result.changed, actor });
  return [null, await present({ profileGroup: result.profileGroup, viewer: actor, perms: ctx.perms, limits: ctx.limits })];
};

/*
  Hand the profile group to another member. The previous owner becomes a moderator. Only the owner (or admin) does it, and it counts
  against the new owner's `profile_groups_max_owned`.
*/
export const transferProfileGroup = async ({ actor, profileGroupId, userId } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['manage'] });
  if(denied) return [denied, null];
  profileGroupId = await idOfRef(profileGroupId);
  if(typeof userId !== 'string' || !userId) return [{ code: 400, msg: 'Say who is to become the owner' }, null];

  const decide = (state) => {
    if(!state.profileGroup || !canSee(state.profileGroup, state.actorRow, ctx.perms)) return [NOT_FOUND, null];
    if(!mayAsOwner(state.actorRow, ctx.perms, 'manage')) return [NOT_THE_OWNER, null];
    if(state.targetRow?.status !== 'member') return [{ code: 404, msg: 'That person is not a member of this profile group' }, null];
    if(state.targetRow.role === 'owner') return [{ code: 409, msg: 'That person is already the owner' }, null];
    if(ctx.limits.maxOwned && state.targetOwned >= ctx.limits.maxOwned) return [{ code: 429, msg: 'That person owns the most profile groups allowed' }, null];
    return [null, null];
  };

  const [error, result] = await mutate({
    profileGroupId, actor, targetId: userId, decide, lockUsers: [userId],
    apply: async (tx, state) => {
      const from = state.profileGroup.ownerId;
      const profileGroup = await updateGroupRow(state.profileGroup.id, { ownerId: userId }, tx);
      await setMemberRole(state.profileGroup.id, userId, 'owner', tx);
      if(from !== userId) await setMemberRole(state.profileGroup.id, from, 'moderator', tx);
      return { profileGroup, from };
    },
  });
  if(error) return [error, null];

  await notify('profile-groups:ownership_changed', { profileGroupId, from: result.from, to: userId, actor });
  return [null, await present({ profileGroup: result.profileGroup, viewer: actor, perms: ctx.perms, limits: ctx.limits })];
};

/*
  Delete: the profile group, its people, and the addresses it held. Only the owner (or admin) does it.
*/
export const deleteProfileGroup = async ({ actor, profileGroupId } = {}) => {
  const [denied, ctx] = await begin(actor, { needs: ['delete'] });
  if(denied) return [denied, null];
  return removeGroup({ ctx, actor, profileGroupId });
};

const removeGroup = async ({ ctx, actor, profileGroupId: ref }) => {
  const profileGroupId = await idOfRef(ref);
  const decide = (state) => {
    if(!state.profileGroup || !canSee(state.profileGroup, state.actorRow, ctx.perms)) return [NOT_FOUND, null];
    if(!mayAsOwner(state.actorRow, ctx.perms, 'delete')) return [NOT_THE_OWNER, null];
    return [null, null];
  };

  const [error, result] = await mutate({
    profileGroupId, actor, decide,
    apply: async (tx, state) => {
      const pending = await listPending(state.profileGroup.id, tx);
      await deleteGroupRows(state.profileGroup.id, tx);
      return { profileGroup: state.profileGroup, pending };
    },
  });
  if(error) return [error, null];

  await clearAllFor(profileGroupId, result.pending);
  await notify('profile-groups:deleted', { profileGroupId, slug: result.profileGroup.slug, name: result.profileGroup.name, ownerId: result.profileGroup.ownerId, actor });
  return [null, { deleted: true, id: profileGroupId }];
};

/*
  The admin screen: every profile group, secret ones included, for someone who holds admin:view. Deleting needs profile-groups:admin.
*/
export const adminListProfileGroups = async ({ actor, query, limit, offset } = {}) => {
  const [denied, ctx] = await begin(actor, { ignoreSwitch: true });
  if(denied) return [denied, null];
  if(!await holds({ id: actor }, 'admin:view')) return [{ code: 403, msg: 'Insufficient permissions' }, null];

  const paging = page({ limit, offset }, 25);
  const term = typeof query === 'string' ? query.trim().slice(0, 100) : '';
  const { rows, total } = await searchGroups({ viewerId: actor, query: term, all: true, ...paging });
  const counts = await memberCounts(rows.map(row => row.id));
  const [, owners] = await getPeople(rows.map(row => row.ownerId));

  return [null, {
    total,
    ...paging,
    canDelete: ctx.perms.admin,
    profileGroups: rows.map((profileGroup, index) => ({
      id: profileGroup.id, slug: profileGroup.slug, name: profileGroup.name, visibility: profileGroup.visibility, joinPolicy: profileGroup.joinPolicy,
      ownerId: profileGroup.ownerId, ownerName: owners?.[index]?.displayName || 'Someone', memberCount: counts.get(profileGroup.id) || 0, createdAt: profileGroup.createdAt,
    })),
  }];
};

export const adminDeleteProfileGroup = async ({ actor, profileGroupId } = {}) => {
  const [denied, ctx] = await begin(actor, { ignoreSwitch: true });
  if(denied) return [denied, null];
  if(!ctx.perms.admin) return [{ code: 403, msg: 'Insufficient permissions' }, null];
  return removeGroup({ ctx, actor, profileGroupId });
};
