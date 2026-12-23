import { or, ilike, desc, count, eq, sql as drizzleSql } from 'drizzle-orm';
import { isGuestId, schema } from 'kempo/server/sdk.js';
import { db, findProfile, updateProfileRow, deleteUpload, kempoProfile } from './store.js';
import { holds } from './permissions.js';
import { ensureUserProfile } from './ensure.js';
import { cleanDisplayName, cleanBio } from './edit.js';
import { readConfig } from './settings.js';
import { setUsername, releaseUsernameRow } from './usernames.js';
import { notify } from './hooks.js';

/*
  What an administrator (or a moderator) may do to other people's profiles. Unlike the self-service operations, which the routes guard,
  these take the person acting and check `admin:profiles:edit` themselves, so no caller can forget to.
*/

const allowed = async (actor, permission) => (
  typeof actor === 'string' && actor && !isGuestId(actor) && await holds({ id: actor }, permission)
);

const denied = [{ code: 403, msg: 'Insufficient permissions' }, null];

const LIKE = text => `%${text.replace(/[\\%_]/g, character => `\\${character}`)}%`;

/*
  The profiles screen's list. Never an email. `accountName` is the account's own name, which is what a person with no display name is
  shown as.
*/
export const adminListProfiles = async ({ actor, query = '', limit = 200, offset = 0 } = {}) => {
  if(!await allowed(actor, 'admin:view')) return denied;

  const term = typeof query === 'string' ? query.trim().slice(0, 100) : '';
  const size = Math.max(1, Math.min(Number.isInteger(limit) ? limit : 200, 500));
  const skip = Math.max(0, Number.isInteger(offset) ? offset : 0);

  const where = term
    ? or(
      ilike(kempoProfile.username, LIKE(term)),
      ilike(kempoProfile.displayName, LIKE(term)),
      ilike(schema.user.name, LIKE(term)),
      eq(kempoProfile.id, term),
    )
    : undefined;

  const rows = await db
    .select({
      id: kempoProfile.id, kind: kempoProfile.kind, username: kempoProfile.username, displayName: kempoProfile.displayName,
      accountName: schema.user.name, bio: kempoProfile.bio, avatar: kempoProfile.avatar, visibility: kempoProfile.visibility,
      createdAt: kempoProfile.createdAt, updatedAt: kempoProfile.updatedAt,
    })
    .from(kempoProfile)
    .leftJoin(schema.user, eq(schema.user.id, kempoProfile.id))
    .where(where)
    .orderBy(desc(kempoProfile.createdAt))
    .limit(size)
    .offset(skip);

  const [{ total }] = await db.select({ total: count() }).from(kempoProfile).leftJoin(schema.user, eq(schema.user.id, kempoProfile.id)).where(where);

  return [null, {
    total,
    profiles: rows.map(({ avatar, bio, ...row }) => ({ ...row, hasBio: Boolean(bio), avatarProvider: avatar?.provider || 'generated' })),
  }];
};

/*
  Force a change: a new username (no cooldown, the old one held against its old owner too), a display name, and clearing the bio or
  the picture. `displayName: null` and `bio: null` clear them, `clearAvatar: true` removes the picture.
*/
export const adminUpdateProfile = async ({ actor, personId, username, displayName, bio, clearAvatar } = {}) => {
  if(!await allowed(actor, 'admin:profiles:edit')) return denied;
  if(typeof personId !== 'string' || !personId) return [{ code: 400, msg: 'A person is required' }, null];

  const row = isGuestId(personId) ? await findProfile(personId) : (await ensureUserProfile(personId))[1];
  if(!row) return [{ code: 404, msg: 'Person not found' }, null];

  const config = await readConfig();
  const changes = {};
  const changed = [];

  if(displayName !== undefined){
    const [error, clean] = cleanDisplayName(displayName, config.displayNameMaxLength);
    if(error) return [error, null];
    changes.displayName = clean;
    changed.push('displayName');
  }
  if(bio !== undefined){
    if(isGuestId(personId)) return [{ code: 400, msg: 'A guest has no bio' }, null];
    const [error, clean] = cleanBio(bio, config.bioMaxLength);
    if(error) return [error, null];
    changes.bio = clean;
    changed.push('bio');
  }
  if(clearAvatar === true){
    changes.avatar = null;
    changes.avatarVersion = drizzleSql`${kempoProfile.avatarVersion} + 1`;
    changed.push('avatar');
  }

  if(username !== undefined){
    const [error] = await setUsername({ personId, username, force: true, actor });
    if(error) return [error, null];
  }
  if(changed.length){
    if(clearAvatar === true) await deleteUpload(personId);
    if(changes.displayName !== undefined && changes.avatarVersion === undefined) changes.avatarVersion = drizzleSql`${kempoProfile.avatarVersion} + 1`;
    await updateProfileRow(personId, changes);
    await notify('profiles:updated', { personId, changed, actor });
  }
  if(!changed.length && username === undefined) return [{ code: 400, msg: 'Nothing to change' }, null];

  const after = await findProfile(personId);
  return [null, { id: after.id, username: after.username, displayName: after.displayName, hasBio: Boolean(after.bio), avatarProvider: after.avatar?.provider || 'generated' }];
};

export const releaseUsername = async ({ actor, username } = {}) => {
  if(!await allowed(actor, 'admin:profiles:edit')) return denied;
  const [error, released] = await releaseUsernameRow(username);
  if(error) return [error, null];
  if(released.personId) await notify('profiles:updated', { personId: released.personId, changed: ['username'], actor });
  return [null, released];
};
