import { withLocks, deleteFriendshipsOf, deleteBlocksOf, deleteLogOf, db } from './store.js';
import { clearAllOf } from './notifications.js';
import { notify } from '../profiles/hooks.js';

/*
  An account was deleted: every friendship and request with them, every block they made or that was made on them, and the notifications
  with their name on them. Called by the profiles part's `profiles:deleted` hook.

  The people who were their friends are told with `friends:removed`, once for each, since a chat room or a game made for friends
  would otherwise never learn the friend was gone.
*/
export const onPersonDeleted = async (personId) => {
  if(typeof personId !== 'string' || !personId) return [{ code: 400, msg: 'A person is required' }, null];

  const { friendships } = await withLocks([personId], async (tx) => {
    const friendships = await deleteFriendshipsOf(personId, tx);
    await deleteBlocksOf(personId, tx);
    await deleteLogOf(personId, tx);
    return { friendships };
  });
  await clearAllOf(personId);

  for(const row of friendships.filter(entry => entry.status === 'accepted')){
    await notify('friends:removed', { userId: personId, friendId: row.userLow === personId ? row.userHigh : row.userLow, reason: 'deleted' });
  }
  return [null, { removed: friendships.length }];
};
