import { and, eq, or } from 'drizzle-orm';
import { db, ok, expect, refused } from './harness.js';
import { kempoFriendship, kempoBlock, kempoFriendRequestLog } from '../../server/db/schema.js';
import { requestFriend, respondToFriendRequest } from '../../server/sdk/friends.js';

/*
  Helpers for the friends suites, on top of the harness (which the profiles suites share and this one only reads).
*/

export { kempoFriendship, kempoBlock, kempoFriendRequestLog };

/* Empties the friends tables. purgeData() in the harness removes the users; the rows that name them are this part's to remove. */
export const purgeFriends = async () => {
  await db.delete(kempoFriendRequestLog).catch(() => {});
  await db.delete(kempoBlock).catch(() => {});
  await db.delete(kempoFriendship).catch(() => {});
};

/* `a` asks `b`, `b` accepts. Returns nothing: fails the test if either step does. */
export const befriend = async (a, b) => {
  ok(await requestFriend({ from: a.id, to: b.id }), 'the request');
  ok(await respondToFriendRequest({ userId: b.id, from: a.id, accept: true }), 'the accept');
};

export const friendshipRow = async (a, b) => {
  const [row] = await db.select().from(kempoFriendship).where(or(
    and(eq(kempoFriendship.userLow, a.id), eq(kempoFriendship.userHigh, b.id)),
    and(eq(kempoFriendship.userLow, b.id), eq(kempoFriendship.userHigh, a.id)),
  ));
  return row || null;
};

export const friendshipRows = () => db.select().from(kempoFriendship);
export const blockRows = () => db.select().from(kempoBlock);

/* Makes a request look like it was declined a while ago, or sent a while ago. */
export const ageFriendship = async (a, b, milliseconds) => {
  const row = await friendshipRow(a, b);
  expect(row, 'there should be a row to age');
  await db.update(kempoFriendship).set({
    createdAt: new Date(new Date(row.createdAt).getTime() - milliseconds),
    respondedAt: row.respondedAt ? new Date(new Date(row.respondedAt).getTime() - milliseconds) : null,
  }).where(eq(kempoFriendship.id, row.id));
};

export const ageRequestLog = (senderId, milliseconds) => db.update(kempoFriendRequestLog)
  .set({ createdAt: new Date(Date.now() - milliseconds) }).where(eq(kempoFriendRequestLog.senderId, senderId));

export const status = async (a, b) => (await friendshipRow(a, b))?.status ?? null;

export { ok, refused, expect };
