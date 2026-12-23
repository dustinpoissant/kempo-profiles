import { findMember, memberCounts, viewerRows } from './store.js';
import { abilitiesOf, isMember, maySeeMembers } from './access.js';

/*
  A profile group as a person is shown it: the profile group, their standing in it, and what they may do. What a person may not know is left
  out: the owner of a private or secret group, to someone who is not in it.
*/

export const presentOne = ({ profileGroup, row, perms, memberCount, limits }) => {
  const knowsOwner = profileGroup.visibility === 'public' || isMember(row) || perms?.admin;
  return {
    id: profileGroup.id,
    slug: profileGroup.slug,
    name: profileGroup.name,
    description: profileGroup.description,
    visibility: profileGroup.visibility,
    joinPolicy: profileGroup.joinPolicy,
    ownerId: knowsOwner ? profileGroup.ownerId : null,
    memberCount,
    createdAt: profileGroup.createdAt,
    updatedAt: profileGroup.updatedAt,
    you: row ? { status: row.status, role: isMember(row) ? row.role : null } : null,
    can: perms ? abilitiesOf(profileGroup, row, perms, { memberCount, limits }) : null,
  };
};

/* Many at once (a list), with two queries however many there are */
export const presentMany = async ({ profileGroups, viewer, perms, limits }) => {
  const ids = profileGroups.map(profileGroup => profileGroup.id);
  const [counts, rows] = await Promise.all([memberCounts(ids), viewerRows(viewer, ids)]);
  return profileGroups.map(profileGroup => presentOne({ profileGroup, row: rows.get(profileGroup.id) || null, perms, memberCount: counts.get(profileGroup.id) || 0, limits }));
};

export const present = async ({ profileGroup, viewer, perms, limits }) => {
  const [counts, row] = await Promise.all([memberCounts([profileGroup.id]), viewer ? findMember(profileGroup.id, viewer) : null]);
  return presentOne({ profileGroup, row, perms, memberCount: counts.get(profileGroup.id) || 0, limits });
};

export { maySeeMembers };
