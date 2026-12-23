import { guestPublicId } from 'kempo/server/sdk.js';
import { deleteProfileRow } from '../server/utils/profiles/store.js';

/*
  An idle guest is being deleted, inside the transaction that deletes it. Their display name goes with them. (A guest has no picture,
  no username, no friends and no profile groups, so there is nothing else to remove.)
*/
export default async ({ tx, guestSessionId }) => {
  const guestId = guestPublicId(guestSessionId);
  if(!guestId) return;
  await deleteProfileRow(guestId, tx);
};
