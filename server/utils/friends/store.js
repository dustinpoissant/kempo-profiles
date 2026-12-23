import { randomUUID } from 'crypto';
import { and, desc, eq, inArray, lt, gte, or, sql } from 'drizzle-orm';
import { db } from 'kempo/server/sdk.js';
import { kempoFriendship, kempoBlock, kempoFriendRequestLog } from '../../db/schema.js';

/*
  The rows, and nothing else: no permission decisions, no rules, no hooks. Everything above this file works with plain objects. Each
  function takes the executor to use last (`db`, or a transaction `tx`), so the rules can run inside one transaction.

  Inside a transaction use only `tx`: on the in-process test database a query through `db` waits for the transaction to end, which it
  never would.
*/

/* The pair in sorted order, so two people are one row whoever asked whom */
export const pairOf = (a, b) => (a < b ? [a, b] : [b, a]);

const pairWhere = (a, b) => {
  const [low, high] = pairOf(a, b);
  return and(eq(kempoFriendship.userLow, low), eq(kempoFriendship.userHigh, high));
};

const involving = userId => or(eq(kempoFriendship.userLow, userId), eq(kempoFriendship.userHigh, userId));

export const otherOf = (row, userId) => (row.userLow === userId ? row.userHigh : row.userLow);

/*
  Serialises everything that concerns these people: the rest of the work runs with an advisory lock on each of them, taken in sorted
  order so two of these never wait on each other. That is what makes "the last seat", "two requests at the same moment" and "a request
  while the other blocks" come out one way and not two.
*/
export const withLocks = (ids, work) => db.transaction(async (tx) => {
  for(const id of [...new Set(ids)].sort()) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${id}))`);
  return work(tx);
});

/*
  Friendships
*/

export const findFriendship = async (a, b, exec = db) => {
  const [row] = await exec.select().from(kempoFriendship).where(pairWhere(a, b)).limit(1);
  return row || null;
};

export const insertPending = async ({ from, to, exec = db }) => {
  const [low, high] = pairOf(from, to);
  const [row] = await exec.insert(kempoFriendship)
    .values({ id: randomUUID(), userLow: low, userHigh: high, status: 'pending', requestedBy: from, createdAt: new Date(), respondedAt: null })
    .onConflictDoNothing().returning();
  return row || null;
};

/* Asks again after a request was declined: the same row, now pending and from this person */
export const reopen = async ({ id, from, exec = db }) => {
  const [row] = await exec.update(kempoFriendship)
    .set({ status: 'pending', requestedBy: from, createdAt: new Date(), respondedAt: null })
    .where(and(eq(kempoFriendship.id, id), eq(kempoFriendship.status, 'declined'))).returning();
  return row || null;
};

/* Answers a request. Only a row still in one of the `from` states changes, so two answers at once cannot both win. */
export const answer = async ({ id, status, from = ['pending'], exec = db }) => {
  const [row] = await exec.update(kempoFriendship)
    .set({ status, respondedAt: new Date() })
    .where(and(eq(kempoFriendship.id, id), inArray(kempoFriendship.status, from))).returning();
  return row || null;
};

export const deleteFriendship = async ({ a, b, statuses, requestedBy, exec = db }) => {
  const conditions = [pairWhere(a, b)];
  if(statuses) conditions.push(inArray(kempoFriendship.status, statuses));
  if(requestedBy) conditions.push(eq(kempoFriendship.requestedBy, requestedBy));
  return exec.delete(kempoFriendship).where(and(...conditions)).returning();
};

export const countFriends = async (userId, exec = db) => {
  const [row] = await exec.select({ count: sql`count(*)`.mapWith(Number) }).from(kempoFriendship)
    .where(and(eq(kempoFriendship.status, 'accepted'), involving(userId)));
  return row.count;
};

/* Which of these people are accepted friends of this person (for a search that has many to check). */
export const friendsAmongIds = async (userId, ids, exec = db) => {
  if(!ids.length) return [];
  const rows = await exec.select().from(kempoFriendship).where(and(
    eq(kempoFriendship.status, 'accepted'),
    or(
      and(eq(kempoFriendship.userLow, userId), inArray(kempoFriendship.userHigh, ids)),
      and(eq(kempoFriendship.userHigh, userId), inArray(kempoFriendship.userLow, ids)),
    ),
  ));
  return rows.map(row => otherOf(row, userId));
};

/* The other person in each row, newest first. `kind`: accepted friends, requests to this person, or requests this person made. */
export const listFriendIds = async ({ userId, kind, limit, offset, exec = db }) => {
  const where = kind === 'accepted' ? and(eq(kempoFriendship.status, 'accepted'), involving(userId))
    : kind === 'incoming' ? and(eq(kempoFriendship.status, 'pending'), involving(userId), sql`${kempoFriendship.requestedBy} <> ${userId}`)
      // A declined request still shows as waiting to the one who asked: nobody is told it was declined
      : and(inArray(kempoFriendship.status, ['pending', 'declined']), eq(kempoFriendship.requestedBy, userId));
  const rows = await exec.select().from(kempoFriendship).where(where)
    .orderBy(desc(sql`coalesce(${kempoFriendship.respondedAt}, ${kempoFriendship.createdAt})`), kempoFriendship.id).limit(limit).offset(offset);
  return rows.map(row => otherOf(row, userId));
};

export const friendshipsOf = async (userId, exec = db) => exec.select().from(kempoFriendship).where(involving(userId));

export const deleteFriendshipsOf = (userId, exec = db) => exec.delete(kempoFriendship).where(involving(userId)).returning();

/*
  Blocks
*/

export const hasBlocked = async (blockerId, blockedId, exec = db) => {
  const [row] = await exec.select({ id: kempoBlock.id }).from(kempoBlock)
    .where(and(eq(kempoBlock.blockerId, blockerId), eq(kempoBlock.blockedId, blockedId))).limit(1);
  return Boolean(row);
};

/* True if either of them has blocked the other */
export const blockedEitherWay = async (a, b, exec = db) => {
  const [row] = await exec.select({ id: kempoBlock.id }).from(kempoBlock).where(or(
    and(eq(kempoBlock.blockerId, a), eq(kempoBlock.blockedId, b)),
    and(eq(kempoBlock.blockerId, b), eq(kempoBlock.blockedId, a)),
  )).limit(1);
  return Boolean(row);
};

/* Which of these people have blocked this person or been blocked by them (for a search that has many to check). */
export const blockedAmongIds = async (userId, ids, exec = db) => {
  if(!ids.length) return [];
  const rows = await exec.select().from(kempoBlock).where(or(
    and(eq(kempoBlock.blockerId, userId), inArray(kempoBlock.blockedId, ids)),
    and(eq(kempoBlock.blockedId, userId), inArray(kempoBlock.blockerId, ids)),
  ));
  return rows.map(row => (row.blockerId === userId ? row.blockedId : row.blockerId));
};

export const insertBlock = async ({ blockerId, blockedId, exec = db }) => {
  const [row] = await exec.insert(kempoBlock).values({ id: randomUUID(), blockerId, blockedId, createdAt: new Date() }).onConflictDoNothing().returning();
  return row || null;
};

export const deleteBlock = async ({ blockerId, blockedId, exec = db }) => exec.delete(kempoBlock)
  .where(and(eq(kempoBlock.blockerId, blockerId), eq(kempoBlock.blockedId, blockedId))).returning();

export const listBlockedIds = async ({ blockerId, limit, offset, exec = db }) => {
  const rows = await exec.select({ blockedId: kempoBlock.blockedId }).from(kempoBlock).where(eq(kempoBlock.blockerId, blockerId))
    .orderBy(desc(kempoBlock.createdAt), kempoBlock.id).limit(limit).offset(offset);
  return rows.map(row => row.blockedId);
};

export const deleteBlocksOf = (userId, exec = db) => exec.delete(kempoBlock)
  .where(or(eq(kempoBlock.blockerId, userId), eq(kempoBlock.blockedId, userId))).returning();

/*
  The requests a person sent in the last day, for friend_requests_per_day
*/

const DAY = 86400000;

export const requestsSentToday = async (senderId, exec = db) => {
  const [row] = await exec.select({ count: sql`count(*)`.mapWith(Number) }).from(kempoFriendRequestLog)
    .where(and(eq(kempoFriendRequestLog.senderId, senderId), gte(kempoFriendRequestLog.createdAt, new Date(Date.now() - DAY))));
  return row.count;
};

export const logRequest = async (senderId, exec = db) => {
  await exec.insert(kempoFriendRequestLog).values({ id: randomUUID(), senderId, createdAt: new Date() });
  // Nothing reads an entry older than a day; keeping two days is only so a clock that is a little off does not matter
  await exec.delete(kempoFriendRequestLog).where(lt(kempoFriendRequestLog.createdAt, new Date(Date.now() - 2 * DAY)));
};

export const deleteLogOf = (userId, exec = db) => exec.delete(kempoFriendRequestLog).where(eq(kempoFriendRequestLog.senderId, userId));

export const DECLINED_WAIT_MS = DAY;

export { db };
