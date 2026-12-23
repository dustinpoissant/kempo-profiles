import { randomInt } from 'crypto';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db, schema } from 'kempo/server/sdk.js';
import { kempoProfile, kempoProfileUsernameHold, kempoProfileAvatar } from '../../db/schema.js';

/*
  The rows, and nothing else: no permission decisions, no rules, no hooks. Everything above this file works with plain objects and
  asks these functions to read and write them. Each takes the executor to use last (`db`, or a transaction `tx`), so the same code
  runs inside a guest merge, which must write through its transaction.
*/

/*
  Postgres reports a unique violation as code 23505, and drizzle wraps the driver's error, so the code can be one level down.
*/
export const isUniqueViolation = (error) => {
  for(let current = error, depth = 0; current && depth < 4; current = current.cause, depth++){
    if(current.code === '23505') return true;
  }
  return false;
};

export const AUTOMATIC = /^user\d+$/;

export const findProfile = async (id, exec = db) => {
  if(!id) return null;
  const [row] = await exec.select().from(kempoProfile).where(eq(kempoProfile.id, id)).limit(1);
  return row || null;
};

export const findProfiles = async (ids, exec = db) => {
  const unique = [...new Set(ids.filter(id => typeof id === 'string' && id))];
  const rows = new Map();
  if(!unique.length) return rows;
  for(const row of await exec.select().from(kempoProfile).where(inArray(kempoProfile.id, unique))) rows.set(row.id, row);
  return rows;
};

export const findProfileByUsername = async (usernameLower, exec = db) => {
  const [row] = await exec.select().from(kempoProfile).where(eq(kempoProfile.usernameLower, usernameLower)).limit(1);
  return row || null;
};

/*
  The account names for these user ids, for the people who have no display name of their own. Only what a screen needs to draw a
  person; never an email or anything else, so nothing here can leak into a payload meant for other people.
*/
export const findAccountNames = async (userIds, exec = db) => {
  const names = new Map();
  const ids = [...new Set(userIds)];
  if(!ids.length) return names;
  for(const row of await exec.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, ids))) names.set(row.id, row.name);
  return names;
};

export const userExists = async (id, exec = db) => {
  const [row] = await exec.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, id)).limit(1);
  return Boolean(row);
};

/*
  A fresh automatic username: "user" and six random digits, then more digits if six keep clashing, so it is never a reason to fail.
*/
export const automaticUsername = (attempt = 0) => {
  const digits = attempt < 8 ? 6 : attempt < 16 ? 8 : 10;
  return `user${String(randomInt(0, 10 ** Math.min(digits, 9))).padStart(digits, '0')}`;
};

/*
  Makes a user's profile row, or finds the one that already exists. Safe to call at the same moment from any number of places: the
  insert does nothing if the person already has a row (another call won) or if the username is taken (a clash of random digits), and
  the two are told apart by looking again. Works inside a transaction, because an insert that does nothing is not an error.
*/
export const insertUserProfile = async ({ id, displayName = null, exec = db }) => {
  for(let attempt = 0; attempt < 40; attempt++){
    const username = automaticUsername(attempt);
    const now = new Date();
    const [inserted] = await exec.insert(kempoProfile).values({
      id, kind: 'user', username, usernameLower: username, displayName, createdAt: now, updatedAt: now,
    }).onConflictDoNothing().returning();
    if(inserted) return { row: inserted, created: true };

    const existing = await findProfile(id, exec);
    if(existing) return { row: existing, created: false };
  }
  throw new Error('Could not find a free automatic username');
};

export const insertGuestProfile = async ({ id, guestSessionId, displayName = null, exec = db }) => {
  const now = new Date();
  const [inserted] = await exec.insert(kempoProfile).values({
    id, kind: 'guest', guestSessionId, displayName, createdAt: now, updatedAt: now,
  }).onConflictDoNothing().returning();
  if(inserted) return { row: inserted, created: true };
  return { row: await findProfile(id, exec), created: false };
};

export const updateProfileRow = async (id, changes, exec = db) => {
  const [row] = await exec.update(kempoProfile).set({ ...changes, updatedAt: new Date() }).where(eq(kempoProfile.id, id)).returning();
  return row || null;
};

export const deleteProfileRow = (id, exec = db) => exec.delete(kempoProfile).where(eq(kempoProfile.id, id));

/*
  Holds
*/

export const findHold = async (usernameLower, exec = db) => {
  const [row] = await exec.select().from(kempoProfileUsernameHold).where(eq(kempoProfileUsernameHold.usernameLower, usernameLower)).limit(1);
  return row || null;
};

export const putHold = async ({ usernameLower, releasedBy, days, exec = db }) => {
  if(!(days > 0)) return null;
  const now = new Date();
  const holdUntil = new Date(now.getTime() + days * 86400000);
  await exec.insert(kempoProfileUsernameHold)
    .values({ usernameLower, releasedBy: releasedBy || null, releasedAt: now, holdUntil })
    .onConflictDoUpdate({ target: kempoProfileUsernameHold.usernameLower, set: { releasedBy: releasedBy || null, releasedAt: now, holdUntil } });
  return holdUntil;
};

export const deleteHold = (usernameLower, exec = db) => exec.delete(kempoProfileUsernameHold).where(eq(kempoProfileUsernameHold.usernameLower, usernameLower));

/* Holds that have run out have no effect and nobody reads them; this only keeps the table from growing. */
export const sweepHolds = (exec = db) => exec.delete(kempoProfileUsernameHold).where(lt(kempoProfileUsernameHold.holdUntil, new Date()));

/*
  Uploaded avatars
*/

export const findUpload = async (personId, exec = db) => {
  const [row] = await exec.select().from(kempoProfileAvatar).where(eq(kempoProfileAvatar.personId, personId)).limit(1);
  return row || null;
};

export const putUpload = async ({ personId, contentType, bytes, exec = db }) => {
  const now = new Date();
  const [row] = await exec.insert(kempoProfileAvatar)
    .values({ personId, contentType, bytes, version: 1, updatedAt: now })
    .onConflictDoUpdate({ target: kempoProfileAvatar.personId, set: { contentType, bytes, version: sql`${kempoProfileAvatar.version} + 1`, updatedAt: now } })
    .returning({ version: kempoProfileAvatar.version });
  return row.version;
};

export const deleteUpload = (personId, exec = db) => exec.delete(kempoProfileAvatar).where(eq(kempoProfileAvatar.personId, personId));

export { db, and, eq, sql, kempoProfile };
