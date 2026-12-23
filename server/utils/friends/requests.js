import { readNumber } from '../profiles/settings.js';
import { notify } from '../profiles/hooks.js';
import {
  withLocks, findFriendship, insertPending, reopen, answer, deleteFriendship, countFriends, requestsSentToday, logRequest, blockedEitherWay,
  DECLINED_WAIT_MS,
} from './store.js';
import { turnedOff, mustBeAccount, mustBeFound, NOT_FOUND } from './guards.js';
import { canContact, FRIEND_REQUEST } from './contact.js';
import { raiseRequest, raiseAccepted, clearRequest } from './notifications.js';

/*
  Friend requests, and the friendships they make. Each change runs under a lock on both people (see withLocks), so the rules that look
  at the whole (a pair has one row, a person has at most max_friends friends, a request while a block lands) hold however many
  happen at once. Settings and permissions are read before the lock, and the events and notifications go out after it is released:
  a handler that is slow or fails never holds anyone up or undoes a friendship.
*/

const ALREADY_SENT = [{ code: 409, msg: 'You have already sent that person a request' }, null];
const ALREADY_FRIENDS = [{ code: 409, msg: 'You are already friends' }, null];

const limitMessage = (max, mine) => `${mine ? 'You have' : 'That person has'} reached the limit of ${max} friends`;

/* Whether either person is already at the friend limit (0 is unlimited). Returns the refusal, or null. */
const overLimit = async ({ people, max, exec }) => {
  if(!max) return null;
  for(const [index, person] of people.entries()){
    if(await countFriends(person, exec) >= max) return [{ code: 409, msg: limitMessage(max, index === 0) }, null];
  }
  return null;
};

/*
  `from` asks `to` to be friends. Answers { status: 'pending' } (a request now waits for them) or { status: 'accepted' } (they had
  already asked `from`, so the two wishes meet and it is done).
*/
export const requestFriend = async ({ from, to } = {}) => {
  const off = await turnedOff() || mustBeAccount(from);
  if(off) return off;
  if(typeof to !== 'string' || !to) return [{ code: 400, msg: 'A person is required' }, null];
  if(from === to) return [{ code: 400, msg: 'You cannot send a friend request to yourself' }, null];
  if(await mustBeFound(from)) return [{ code: 404, msg: 'Person not found' }, null];
  const missing = await mustBeFound(to);
  if(missing) return missing;

  // A block and the site's own rules (the guard hook) answer as if the person were not there, or say why, but never "you are blocked"
  const [contactError, contact] = await canContact({ from, to, kind: FRIEND_REQUEST });
  if(contactError) return [contactError, null];
  if(!contact.allowed){
    if(contact.reason === 'blocked') return NOT_FOUND();
    return [{ code: 403, msg: contact.reason === 'vetoed' && contact.message ? contact.message : 'That person is not accepting friend requests' }, null];
  }

  const maxFriends = await readNumber('max_friends');
  const perDay = await readNumber('friend_requests_per_day');

  const outcome = await withLocks([from, to], async (tx) => {
    // A block that landed since the check above
    if(await blockedEitherWay(from, to, tx)) return { error: NOT_FOUND() };

    const existing = await findFriendship(from, to, tx);

    if(existing?.status === 'accepted') return { error: ALREADY_FRIENDS };

    // They asked first, or asked and were declined by this person who now asks back: the two wishes meet
    const theirs = existing && existing.requestedBy === to && (existing.status === 'pending' || existing.status === 'declined');
    if(theirs){
      const limited = await overLimit({ people: [from, to], max: maxFriends, exec: tx });
      if(limited) return { error: limited };
      const accepted = await answer({ id: existing.id, status: 'accepted', from: ['pending', 'declined'], exec: tx });
      return accepted ? { status: 'accepted', requester: to } : { error: ALREADY_FRIENDS };
    }

    if(existing && existing.requestedBy === from){
      // Still waiting, or declined (which the one who asked is never told): either way "already sent", until a day has passed since a no
      const mayAskAgain = existing.status === 'declined' && Date.now() - new Date(existing.respondedAt).getTime() >= DECLINED_WAIT_MS;
      if(!mayAskAgain) return { error: ALREADY_SENT };
    }

    if(perDay && await requestsSentToday(from, tx) >= perDay) return { error: [{ code: 429, msg: 'You have sent too many friend requests today. Try again tomorrow' }, null] };
    const full = await overLimit({ people: [from], max: maxFriends, exec: tx });
    if(full) return { error: full };

    const row = existing ? await reopen({ id: existing.id, from, exec: tx }) : await insertPending({ from, to, exec: tx });
    if(!row) return { error: ALREADY_SENT };
    await logRequest(from, tx);
    return { status: 'pending' };
  });
  if(outcome.error) return outcome.error;

  if(outcome.status === 'accepted'){
    await clearRequest({ from: to, to: from });
    await notify('friends:accepted', { from: to, to: from });
    await raiseAccepted({ from: to, to: from });
  } else {
    await notify('friends:requested', { from, to });
    await raiseRequest({ from, to });
  }
  return [null, { status: outcome.status }];
};

/*
  `userId` answers the request `from` sent them. Declining tells nobody: the request is remembered as declined (so it cannot be asked
  again for a day) and looks, to the one who asked, as if it simply was never answered.
*/
export const respondToFriendRequest = async ({ userId, from, accept } = {}) => {
  const off = await turnedOff() || mustBeAccount(userId);
  if(off) return off;
  if(typeof from !== 'string' || !from) return [{ code: 400, msg: 'A person is required' }, null];
  if(typeof accept !== 'boolean') return [{ code: 400, msg: 'accept must be true or false' }, null];

  const gone = [{ code: 404, msg: 'That request cannot be found' }, null];
  const maxFriends = await readNumber('max_friends');

  const outcome = await withLocks([userId, from], async (tx) => {
    const row = await findFriendship(userId, from, tx);
    if(!row || row.status !== 'pending' || row.requestedBy !== from) return { error: gone };
    if(await blockedEitherWay(userId, from, tx)) return { error: gone };

    if(accept){
      const limited = await overLimit({ people: [userId, from], max: maxFriends, exec: tx });
      if(limited) return { error: limited };
    }
    const done = await answer({ id: row.id, status: accept ? 'accepted' : 'declined', exec: tx });
    return done ? { status: accept ? 'accepted' : 'declined' } : { error: gone };
  });
  if(outcome.error) return outcome.error;

  await clearRequest({ from, to: userId });
  if(outcome.status === 'accepted'){
    await notify('friends:accepted', { from, to: userId });
    await raiseAccepted({ from, to: userId });
  }
  return [null, { status: outcome.status }];
};

/* `userId` takes back a request they sent (also one that was declined, which they were never told). */
export const cancelFriendRequest = async ({ userId, to } = {}) => {
  const off = await turnedOff() || mustBeAccount(userId);
  if(off) return off;
  if(typeof to !== 'string' || !to) return [{ code: 400, msg: 'A person is required' }, null];

  const removed = await withLocks([userId, to], tx => deleteFriendship({ a: userId, b: to, statuses: ['pending', 'declined'], requestedBy: userId, exec: tx }));
  if(!removed.length) return [{ code: 404, msg: 'That request cannot be found' }, null];

  await clearRequest({ from: userId, to });
  return [null, { cancelled: true }];
};

/* `userId` ends a friendship. The other person is not told. They can be asked again. */
export const removeFriend = async ({ userId, friendId } = {}) => {
  const off = await turnedOff() || mustBeAccount(userId);
  if(off) return off;
  if(typeof friendId !== 'string' || !friendId) return [{ code: 400, msg: 'A person is required' }, null];

  const removed = await withLocks([userId, friendId], tx => deleteFriendship({ a: userId, b: friendId, statuses: ['accepted'], exec: tx }));
  if(!removed.length) return [{ code: 404, msg: 'You are not friends with that person' }, null];

  await notify('friends:removed', { userId, friendId });
  return [null, { removed: true }];
};
