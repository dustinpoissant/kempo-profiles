import { db, lockGroup, lockUser, listAllRowsOf, findHeir, deleteMember, setMemberRole, updateGroupRow, deleteGroupRows, listPending, clearInviter, kempoProfileGroup, eq } from './store.js';
import { clearInvitation, clearRequest, clearAllFor } from './notifications.js';
import { notify } from '../profiles/hooks.js';

/*
  An account was deleted: its people-in-profile-groups rows go. Called by hooks/profiles-deleted.js through server/sdk/profile-groups.js.

  A profile group the person owned is not left without one: the longest-standing moderator, or failing that the longest-standing member,
  becomes the owner (the limits on how many a person may own do not stop this: the deleted person's profile groups have to go
  somewhere), and when nobody is left the profile group is deleted. Everything else about the person (their membership, invitations,
  requests and bans) is removed, and invitations they sent stay valid with nobody named as the inviter.
*/

const handOver = async (profileGroupId, personId) => db.transaction(async (tx) => {
  const profileGroup = await lockGroup(profileGroupId, tx);
  if(!profileGroup) return null;
  await lockUser(personId, tx);

  const heir = await findHeir(profileGroupId, personId, tx);
  if(!heir){
    const pending = await listPending(profileGroupId, tx);
    await deleteGroupRows(profileGroupId, tx);
    return { deleted: true, profileGroup, pending };
  }

  await updateGroupRow(profileGroupId, { ownerId: heir.userId }, tx);
  await setMemberRole(profileGroupId, heir.userId, 'owner', tx);
  await deleteMember(profileGroupId, personId, tx);
  return { deleted: false, profileGroup, heir: heir.userId };
});

export const onPersonDeleted = async (personId) => {
  if(typeof personId !== 'string' || !personId) return;

  // Profile groups the person owns, found by the row and by the profile group itself, in case the two ever disagree
  const rows = await listAllRowsOf(personId);
  const owned = new Set(rows.filter(row => row.status === 'member' && row.role === 'owner').map(row => row.profileGroupId));
  for(const profileGroup of await db.select({ id: kempoProfileGroup.id }).from(kempoProfileGroup).where(eq(kempoProfileGroup.ownerId, personId))) owned.add(profileGroup.id);

  for(const profileGroupId of owned){
    const result = await handOver(profileGroupId, personId);
    if(!result) continue;
    if(result.deleted){
      await clearAllFor(profileGroupId, result.pending);
      await notify('profile-groups:deleted', { profileGroupId, slug: result.profileGroup.slug, name: result.profileGroup.name, ownerId: personId, actor: null, reason: 'account_deleted' });
    } else {
      await notify('profile-groups:ownership_changed', { profileGroupId, from: personId, to: result.heir, actor: null, reason: 'account_deleted' });
      await notify('profile-groups:member_left', { profileGroupId, userId: personId, reason: 'account_deleted' });
    }
  }

  for(const row of rows){
    if(owned.has(row.profileGroupId)) continue;
    await deleteMember(row.profileGroupId, personId);
    if(row.status === 'invited') await clearInvitation(row.profileGroupId, personId);
    if(row.status === 'requested') await clearRequest(row.profileGroupId, personId);
    if(row.status === 'member') await notify('profile-groups:member_left', { profileGroupId: row.profileGroupId, userId: personId, reason: 'account_deleted' });
  }
  await clearInviter(personId);
};
