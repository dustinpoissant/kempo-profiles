import { notify } from '../profiles/hooks.js';
import { withLocks, insertBlock, deleteBlock, deleteFriendship } from './store.js';
import { turnedOff, mustBeAccount, mustBeFound } from './guards.js';
import { clearRequest } from './notifications.js';

/*
  Blocking. One direction in storage, both in effect: the blocked person cannot find, see, ask or contact the blocker, and the blocker
  cannot do any of that to them either until they unblock. It ends any friendship and any request between the two, and unblocking
  does not bring them back. The blocked person is not told.
*/

export const block = async ({ userId, target } = {}) => {
  const off = await turnedOff() || mustBeAccount(userId);
  if(off) return off;
  if(typeof target !== 'string' || !target) return [{ code: 400, msg: 'A person is required' }, null];
  if(userId === target) return [{ code: 400, msg: 'You cannot block yourself' }, null];
  const missing = await mustBeFound(target);
  if(missing) return missing;

  const { added, ended } = await withLocks([userId, target], async (tx) => ({
    added: await insertBlock({ blockerId: userId, blockedId: target, exec: tx }),
    ended: await deleteFriendship({ a: userId, b: target, exec: tx }),
  }));

  // Both ways: a request the blocker had sent the blocked person is gone too, and so is the notification of it
  await clearRequest({ from: userId, to: target });
  await clearRequest({ from: target, to: userId });

  if(added) await notify('friends:blocked', { blockerId: userId, blockedId: target });
  if(ended.some(row => row.status === 'accepted')) await notify('friends:removed', { userId, friendId: target, reason: 'blocked' });
  return [null, { blocked: true, alreadyBlocked: !added }];
};

export const unblock = async ({ userId, target } = {}) => {
  const off = await turnedOff() || mustBeAccount(userId);
  if(off) return off;
  if(typeof target !== 'string' || !target) return [{ code: 400, msg: 'A person is required' }, null];

  const removed = await withLocks([userId, target], tx => deleteBlock({ blockerId: userId, blockedId: target, exec: tx }));
  if(!removed.length) return [{ code: 404, msg: 'You have not blocked that person' }, null];

  await notify('friends:unblocked', { blockerId: userId, blockedId: target });
  return [null, { blocked: false }];
};
