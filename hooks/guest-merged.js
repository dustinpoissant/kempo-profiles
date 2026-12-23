import { guestPublicId } from 'kempo/server/sdk.js';
import { findProfile, insertUserProfile, updateProfileRow, deleteProfileRow } from '../server/utils/profiles/store.js';

/*
  A guest logged in or registered. Kempo fires this inside the same transaction as the merge and undoes the whole merge if it throws,
  so every write goes through `tx` and nothing here may leave a profile half moved. (It also reads nothing through `db`, which would
  wait for the transaction it is inside.)

  A guest has a profile row only if they chose a display name. That name moves to the account, unless the account already has one of
  its own, which wins. The account gets its profile (and automatic username) now if it has none yet. The guest's row always goes.

  It returns what it did, for `guest:merged:committed` handlers.
*/
export default async ({ tx, guestSessionId, userId }) => {
  const guestId = guestPublicId(guestSessionId);
  if(!guestId || !userId) return { moved: false };

  const guest = await findProfile(guestId, tx);
  if(!guest) return { moved: false };

  let moved = false;
  if(guest.displayName){
    const { row, created } = await insertUserProfile({ id: userId, displayName: guest.displayName, exec: tx });
    moved = created;
    if(!created && !row.displayName){
      await updateProfileRow(userId, { displayName: guest.displayName }, tx);
      moved = true;
    }
  }

  await deleteProfileRow(guestId, tx);
  return { moved, personId: userId };
};
