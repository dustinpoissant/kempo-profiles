import { randomUUID } from 'crypto';
import { and, asc, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { db, schema } from 'kempo/server/sdk.js';
import { kempoProfileGroup, kempoProfileGroupMember, kempoProfileGroupOldSlug } from '../../db/schema.js';
import { looksLikeId } from './rules.js';

/*
  The rows, and nothing else: no permission decisions, no rules, no hooks, no notifications. The rules work with plain objects and ask
  these functions to read and write them. Each takes the executor to use last (`db`, or a transaction `tx`), because a rule that must
  hold under concurrency runs inside a transaction and may use only that transaction (a call that goes to `db` while a transaction is
  open waits for it, on the in-process database, forever).
*/

export const newId = () => randomUUID();

/* Postgres reports a unique violation as code 23505, and drizzle wraps the driver's error, so the code can be a level down. */
export const isUniqueViolation = (error) => {
  for(let current = error, depth = 0; current && depth < 4; current = current.cause, depth++){
    if(current.code === '23505') return true;
  }
  return false;
};

/*
  Profile groups
*/

export const findGroupById = async (id, exec = db) => {
  if(!looksLikeId(id)) return null;
  const [row] = await exec.select().from(kempoProfileGroup).where(eq(kempoProfileGroup.id, id)).limit(1);
  return row || null;
};

export const findGroupBySlug = async (slug, exec = db) => {
  if(typeof slug !== 'string' || !slug) return null;
  const [row] = await exec.select().from(kempoProfileGroup).where(eq(kempoProfileGroup.slug, slug.toLowerCase())).limit(1);
  return row || null;
};

/* The profile group that once had this address, or null */
export const findGroupByOldSlug = async (slug, exec = db) => {
  if(typeof slug !== 'string' || !slug) return null;
  const [held] = await exec.select().from(kempoProfileGroupOldSlug).where(eq(kempoProfileGroupOldSlug.slug, slug.toLowerCase())).limit(1);
  return held ? findGroupById(held.profileGroupId, exec) : null;
};

/* The id of a profile group named by its id, its address, or an address it used to have; null if there is none */
export const idOfRef = async (ref, exec = db) => {
  if(typeof ref !== 'string' || !ref || ref.length > 100) return null;
  if(looksLikeId(ref)) return ref;
  return (await findGroupBySlug(ref, exec) ?? await findGroupByOldSlug(ref, exec))?.id ?? null;
};

/* Locks the row for the rest of the transaction, so everything that changes this profile group's members runs one at a time. */
export const lockGroup = async (id, exec) => {
  const [row] = await exec.select().from(kempoProfileGroup).where(eq(kempoProfileGroup.id, id)).limit(1).for('update');
  return row || null;
};

/* Locks a person's row (the account), so what counts their profile groups runs one at a time. */
export const lockUser = async (id, exec) => {
  await exec.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, id)).limit(1).for('update');
};

export const slugTaken = async (slug, exec = db, exceptGroupId = null) => {
  const [profileGroup] = await exec.select({ id: kempoProfileGroup.id }).from(kempoProfileGroup).where(eq(kempoProfileGroup.slug, slug)).limit(1);
  if(profileGroup) return true;
  const [held] = await exec.select({ id: kempoProfileGroupOldSlug.profileGroupId }).from(kempoProfileGroupOldSlug).where(eq(kempoProfileGroupOldSlug.slug, slug)).limit(1);
  return Boolean(held) && held.id !== exceptGroupId;
};

export const insertGroup = async (values, exec = db) => {
  const [row] = await exec.insert(kempoProfileGroup).values(values).returning();
  return row;
};

export const updateGroupRow = async (id, changes, exec = db) => {
  const [row] = await exec.update(kempoProfileGroup).set({ ...changes, updatedAt: new Date() }).where(eq(kempoProfileGroup.id, id)).returning();
  return row || null;
};

export const holdSlug = (slug, profileGroupId, exec = db) => exec.insert(kempoProfileGroupOldSlug)
  .values({ slug, profileGroupId, createdAt: new Date() })
  .onConflictDoUpdate({ target: kempoProfileGroupOldSlug.slug, set: { profileGroupId } });

export const releaseSlug = (slug, exec = db) => exec.delete(kempoProfileGroupOldSlug).where(eq(kempoProfileGroupOldSlug.slug, slug));

/* Removes the profile group and everything that hangs off it. */
export const deleteGroupRows = async (id, exec = db) => {
  await exec.delete(kempoProfileGroupMember).where(eq(kempoProfileGroupMember.profileGroupId, id));
  await exec.delete(kempoProfileGroupOldSlug).where(eq(kempoProfileGroupOldSlug.profileGroupId, id));
  await exec.delete(kempoProfileGroup).where(eq(kempoProfileGroup.id, id));
};

export const countOwned = async (userId, exec = db) => {
  const [{ count }] = await exec.select({ count: sql`count(*)::int` }).from(kempoProfileGroup).where(eq(kempoProfileGroup.ownerId, userId));
  return count;
};

/*
  Members
*/

export const findMember = async (profileGroupId, userId, exec = db) => {
  if(!profileGroupId || !userId) return null;
  const [row] = await exec.select().from(kempoProfileGroupMember)
    .where(and(eq(kempoProfileGroupMember.profileGroupId, profileGroupId), eq(kempoProfileGroupMember.userId, userId))).limit(1);
  return row || null;
};

/* The rows of several people in one profile group, as a Map by user id */
export const findMembers = async (profileGroupId, userIds, exec = db) => {
  const rows = new Map();
  const unique = [...new Set(userIds.filter(Boolean))];
  if(!unique.length) return rows;
  for(const row of await exec.select().from(kempoProfileGroupMember)
    .where(and(eq(kempoProfileGroupMember.profileGroupId, profileGroupId), inArray(kempoProfileGroupMember.userId, unique)))) rows.set(row.userId, row);
  return rows;
};

export const countByStatus = async (profileGroupId, status, exec = db) => {
  const [{ count }] = await exec.select({ count: sql`count(*)::int` }).from(kempoProfileGroupMember)
    .where(and(eq(kempoProfileGroupMember.profileGroupId, profileGroupId), eq(kempoProfileGroupMember.status, status)));
  return count;
};

/* How many profile groups a person is a member of (invitations, requests and bans do not count) */
export const countJoined = async (userId, exec = db) => {
  const [{ count }] = await exec.select({ count: sql`count(*)::int` }).from(kempoProfileGroupMember)
    .where(and(eq(kempoProfileGroupMember.userId, userId), eq(kempoProfileGroupMember.status, 'member')));
  return count;
};

/* Writes the row for a person in a profile group, whatever it was before. Never changes who created it. */
export const putMember = async ({ profileGroupId, userId, role = 'member', status, invitedBy = null, joinedAt = null }, exec = db) => {
  const now = new Date();
  const [row] = await exec.insert(kempoProfileGroupMember)
    .values({ id: newId(), profileGroupId, userId, role, status, invitedBy, joinedAt, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [kempoProfileGroupMember.profileGroupId, kempoProfileGroupMember.userId],
      set: { role, status, invitedBy, joinedAt, updatedAt: now },
    })
    .returning();
  return row;
};

export const setMemberRole = async (profileGroupId, userId, role, exec = db) => {
  const [row] = await exec.update(kempoProfileGroupMember).set({ role, updatedAt: new Date() })
    .where(and(eq(kempoProfileGroupMember.profileGroupId, profileGroupId), eq(kempoProfileGroupMember.userId, userId))).returning();
  return row || null;
};

export const deleteMember = (profileGroupId, userId, exec = db) => exec.delete(kempoProfileGroupMember)
  .where(and(eq(kempoProfileGroupMember.profileGroupId, profileGroupId), eq(kempoProfileGroupMember.userId, userId)));

/* People of a status, the owner first, then moderators, then the longest-standing. Returns { rows, total }. */
export const listMemberRows = async ({ profileGroupId, status, limit, offset }, exec = db) => {
  const where = and(eq(kempoProfileGroupMember.profileGroupId, profileGroupId), eq(kempoProfileGroupMember.status, status));
  const rank = sql`case ${kempoProfileGroupMember.role} when 'owner' then 0 when 'moderator' then 1 else 2 end`;
  const rows = await exec.select().from(kempoProfileGroupMember).where(where)
    .orderBy(rank, asc(sql`coalesce(${kempoProfileGroupMember.joinedAt}, ${kempoProfileGroupMember.createdAt})`), asc(kempoProfileGroupMember.userId))
    .limit(limit).offset(offset);
  const [{ count }] = await exec.select({ count: sql`count(*)::int` }).from(kempoProfileGroupMember).where(where);
  return { rows, total: count };
};

/* The rows still waiting on an answer: invitations and requests */
export const listPending = (profileGroupId, exec = db) => exec.select().from(kempoProfileGroupMember).where(and(
  eq(kempoProfileGroupMember.profileGroupId, profileGroupId),
  inArray(kempoProfileGroupMember.status, ['invited', 'requested']),
));

/* The user ids of the active owner and moderators: who is told about a request */
export const listManagerIds = async (profileGroupId, exec = db) => (
  await exec.select({ userId: kempoProfileGroupMember.userId }).from(kempoProfileGroupMember).where(and(
    eq(kempoProfileGroupMember.profileGroupId, profileGroupId),
    eq(kempoProfileGroupMember.status, 'member'),
    inArray(kempoProfileGroupMember.role, ['owner', 'moderator']),
  ))
).map(row => row.userId);

/* The rows that give a person standing anywhere, with their profile group */
export const listPersonRows = async (userId, statuses, exec = db) => {
  const rows = await exec.select({ member: kempoProfileGroupMember, profileGroup: kempoProfileGroup })
    .from(kempoProfileGroupMember)
    .innerJoin(kempoProfileGroup, eq(kempoProfileGroup.id, kempoProfileGroupMember.profileGroupId))
    .where(and(eq(kempoProfileGroupMember.userId, userId), inArray(kempoProfileGroupMember.status, statuses)))
    .orderBy(asc(kempoProfileGroup.name));
  return rows;
};

/* Member counts for many profile groups at once, as a Map by profile group id */
export const memberCounts = async (ids, exec = db) => {
  const counts = new Map(ids.map(id => [id, 0]));
  if(!ids.length) return counts;
  const rows = await exec.select({ id: kempoProfileGroupMember.profileGroupId, count: sql`count(*)::int` }).from(kempoProfileGroupMember)
    .where(and(inArray(kempoProfileGroupMember.profileGroupId, ids), eq(kempoProfileGroupMember.status, 'member')))
    .groupBy(kempoProfileGroupMember.profileGroupId);
  for(const row of rows) counts.set(row.id, row.count);
  return counts;
};

/* The viewer's rows in many profile groups, as a Map by profile group id */
export const viewerRows = async (userId, ids, exec = db) => {
  const rows = new Map();
  if(!userId || !ids.length) return rows;
  for(const row of await exec.select().from(kempoProfileGroupMember)
    .where(and(eq(kempoProfileGroupMember.userId, userId), inArray(kempoProfileGroupMember.profileGroupId, ids)))) rows.set(row.profileGroupId, row);
  return rows;
};

const escapeLike = text => text.replace(/[\\%_]/g, character => `\\${character}`);

/*
  Profile groups to discover: the public and private ones, and a secret one only for a person who is a member of it or invited to it.
  `all` lists every profile group, for the admin screen. Matches the start of a word of the name, or the slug or description.
*/
export const searchGroups = async ({ viewerId, query, limit, offset, all = false }, exec = db) => {
  const pattern = query ? `%${escapeLike(query.toLowerCase())}%` : null;
  const visible = all ? sql`true` : sql`(
    ${kempoProfileGroup.visibility} <> 'secret'
    or exists (select 1 from "kempoProfileGroupMember" m where m."profileGroupId" = ${kempoProfileGroup.id} and m."userId" = ${viewerId} and m."status" in ('member', 'invited'))
  )`;
  const matching = pattern
    ? sql`(lower(${kempoProfileGroup.name}) like ${pattern} escape '\\' or ${kempoProfileGroup.slug} like ${pattern} escape '\\' or lower(${kempoProfileGroup.description}) like ${pattern} escape '\\')`
    : sql`true`;
  const where = and(visible, matching);

  const rows = await exec.select().from(kempoProfileGroup).where(where)
    .orderBy(sql`(select count(*) from "kempoProfileGroupMember" m where m."profileGroupId" = ${kempoProfileGroup.id} and m."status" = 'member') desc`, asc(kempoProfileGroup.name), asc(kempoProfileGroup.id))
    .limit(limit).offset(offset);
  const [{ count }] = await exec.select({ count: sql`count(*)::int` }).from(kempoProfileGroup).where(where);
  return { rows, total: count };
};

/* Every membership row of a person, for cleaning up after a deleted account */
export const listAllRowsOf = (userId, exec = db) => exec.select().from(kempoProfileGroupMember).where(eq(kempoProfileGroupMember.userId, userId));

/* The member who has been in longest, a moderator before anyone else, other than `exceptUserId` */
export const findHeir = async (profileGroupId, exceptUserId, exec = db) => {
  const [row] = await exec.select().from(kempoProfileGroupMember).where(and(
    eq(kempoProfileGroupMember.profileGroupId, profileGroupId),
    eq(kempoProfileGroupMember.status, 'member'),
    ne(kempoProfileGroupMember.userId, exceptUserId),
  )).orderBy(
    sql`case ${kempoProfileGroupMember.role} when 'moderator' then 0 else 1 end`,
    asc(sql`coalesce(${kempoProfileGroupMember.joinedAt}, ${kempoProfileGroupMember.createdAt})`),
    asc(kempoProfileGroupMember.userId),
  ).limit(1);
  return row || null;
};

export const clearInviter = (userId, exec = db) => exec.update(kempoProfileGroupMember).set({ invitedBy: null }).where(eq(kempoProfileGroupMember.invitedBy, userId));

export const accountExists = async (id, exec = db) => {
  if(typeof id !== 'string' || !id) return false;
  const [row] = await exec.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, id)).limit(1);
  return Boolean(row);
};

export { db, and, eq, or, desc, sql, kempoProfileGroup, kempoProfileGroupMember, kempoProfileGroupOldSlug };
