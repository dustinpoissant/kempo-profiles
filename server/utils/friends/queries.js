import { isGuestId } from 'kempo/server/sdk.js';
import { readNumber } from '../profiles/settings.js';
import { getPeople } from '../profiles/people.js';
import { blockedEitherWay, blockedAmongIds, friendsAmongIds, findFriendship, countFriends, hasBlocked, listFriendIds, listBlockedIds } from './store.js';
import { turnedOff, mustBeAccount, NOT_FOUND, mustBeFound } from './guards.js';

/*
  Reading. `isBlocked`, `areFriends` and `friendCount` are what the profiles part asks (see server/utils/profiles/relations.js), so
  they answer from what is stored whether or not friends are switched on: turning the feature off stops anything new, and does not
  lift a block or hide a friendship that exists.
*/

const usable = (...ids) => ids.every(id => typeof id === 'string' && id && !isGuestId(id));

/* True if either has blocked the other. A guest has no blocks, so never. */
export const isBlocked = async (a, b) => {
  if(!usable(a, b) || a === b) return [null, false];
  return [null, await blockedEitherWay(a, b)];
};

export const areFriends = async (a, b) => {
  if(!usable(a, b) || a === b) return [null, false];
  return [null, (await findFriendship(a, b))?.status === 'accepted'];
};

/*
  Which of these people have blocked the person or been blocked by them: [null, ids]. For code that checks a page of people at once
  (the profiles search) instead of asking `isBlocked` for each. Guests and unknown ids are never in the answer.
*/
export const blockedAmong = async (userId, ids) => {
  if(!usable(userId) || !Array.isArray(ids)) return [null, []];
  return [null, await blockedAmongIds(userId, [...new Set(ids.filter(id => usable(id) && id !== userId))])];
};

/* Which of these people are the person's accepted friends: [null, ids]. Like `blockedAmong`. */
export const friendsAmong = async (userId, ids) => {
  if(!usable(userId) || !Array.isArray(ids)) return [null, []];
  return [null, await friendsAmongIds(userId, [...new Set(ids.filter(id => usable(id) && id !== userId))])];
};

export const friendCount = async (userId) => {
  if(!usable(userId)) return [null, 0];
  return [null, await countFriends(userId)];
};

const page = async ({ limit, offset }) => {
  const max = 100;
  const wanted = limit === undefined ? 50 : limit;
  const skip = offset === undefined ? 0 : offset;
  if(!Number.isInteger(wanted) || wanted < 1 || wanted > max) return [{ code: 400, msg: `limit must be a whole number from 1 to ${max}` }, null];
  if(!Number.isInteger(skip) || skip < 0) return [{ code: 400, msg: 'offset must be a whole number, 0 or more' }, null];
  return [null, { limit: wanted, offset: skip }];
};

const KINDS = { accepted: 'accepted', incoming: 'incoming', outgoing: 'outgoing' };

/*
  A person's friends as cards. `status`: 'accepted' (the default), 'incoming' (requests waiting for their answer) or 'outgoing'
  (requests they made and have not been answered, which includes any that were declined: nobody is told that).
*/
export const listFriends = async ({ userId, status = 'accepted', limit, offset } = {}) => {
  const off = await turnedOff() || mustBeAccount(userId);
  if(off) return off;
  const kind = KINDS[status];
  if(!kind) return [{ code: 400, msg: 'status must be accepted, incoming or outgoing' }, null];
  const [pageError, paging] = await page({ limit, offset });
  if(pageError) return [pageError, null];

  const ids = await listFriendIds({ userId, kind, ...paging });
  return getPeople(ids, { viewer: userId });
};

/* The people this person has blocked, as plain cards (they are the ones who may see who they blocked). */
export const listBlocks = async ({ userId, limit, offset } = {}) => {
  const off = await turnedOff() || mustBeAccount(userId);
  if(off) return off;
  const [pageError, paging] = await page({ limit, offset });
  if(pageError) return [pageError, null];

  return getPeople(await listBlockedIds({ blockerId: userId, ...paging }));
};

/*
  How `userId` stands to `personId`, for the buttons on a profile page: { friends, request, blocked }.
    request: 'sent' (they asked this person, answered or not, a decline is not revealed), 'received' (this person asked them), or null
    blocked: whether `userId` has blocked them
  404 when the other person has blocked `userId`, the same answer as for no such person.
*/
export const relationOf = async ({ userId, personId } = {}) => {
  const bad = await turnedOff() || mustBeAccount(userId);
  if(bad) return bad;
  if(userId === personId) return [{ code: 400, msg: 'That is you' }, null];
  const missing = await mustBeFound(personId);
  if(missing) return missing;
  if(await hasBlocked(personId, userId)) return NOT_FOUND();

  const row = await findFriendship(userId, personId);
  const request = !row || row.status === 'accepted' ? null
    : row.requestedBy === userId ? 'sent'
      : row.status === 'pending' ? 'received' : null;
  return [null, { friends: row?.status === 'accepted', request, blocked: await hasBlocked(userId, personId), maxFriends: await readNumber('max_friends') }];
};
