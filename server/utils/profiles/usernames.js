import { isGuestId } from 'kempo/server/sdk.js';
import { readConfig } from './settings.js';
import {
  db, findProfile, findProfileByUsername, findHold, putHold, deleteHold, sweepHolds, updateProfileRow, isUniqueViolation, AUTOMATIC, automaticUsername,
  kempoProfile, eq,
} from './store.js';
import { ensureUserProfile } from './ensure.js';
import { notify } from './hooks.js';

/*
  Usernames: unique, case-insensitive, shown in the case the person typed. A username is how people are found and linked to
  (/profile/u/<username>), so the rules are strict, and a name someone let go of is held so it cannot be taken to pose as them.

  Everything in this file is true whoever asks. Whether the caller may change a username at all (`username:set`) is the route's
  business, and an administrator's forced change is in admin.js.
*/

const WORD = /^[a-z0-9_]+$/;

/*
  Format and reserved words only: nothing here reads a person or the table, so a form can check as the person types. Returns
  `[null, { username, usernameLower }]`.
*/
export const validateUsername = async (value, config = null) => {
  if(typeof value !== 'string') return [{ code: 400, msg: 'A username must be text' }, null];

  const { usernameMinLength: min, usernameMaxLength: max, reservedUsernames } = config || await readConfig();
  const username = value.trim();
  const lower = username.toLowerCase();

  if(!username) return [{ code: 400, msg: 'Choose a username' }, null];
  if(username.length < min) return [{ code: 400, msg: `A username needs at least ${min} characters` }, null];
  if(username.length > max) return [{ code: 400, msg: `A username can be at most ${max} characters` }, null];
  if(!WORD.test(lower)) return [{ code: 400, msg: 'A username can use only letters, numbers and underscores' }, null];
  if(lower.startsWith('_') || lower.endsWith('_')) return [{ code: 400, msg: 'A username cannot start or end with an underscore' }, null];
  if(lower.includes('__')) return [{ code: 400, msg: 'A username cannot have two underscores in a row' }, null];

  // The automatic form (user and digits) is how names are given out, so it is never "reserved", whatever the list says
  if(!AUTOMATIC.test(lower) && reservedUsernames.includes(lower)) return [{ code: 400, msg: 'That username is not available' }, null];

  return [null, { username, usernameLower: lower }];
};

const heldAgainst = (hold, personId) => Boolean(hold && hold.holdUntil > new Date() && hold.releasedBy !== personId);

const isAutomatic = profile => profile.usernameChangedAt === null && AUTOMATIC.test(profile.usernameLower || '');

/*
  Is this username free for this person right now: valid, not someone else's, not held. Used by the form that checks as you type and
  by setUsername before it tries. `available` is false with a `reason` the person can read.
*/
export const checkUsername = async ({ personId, username }) => {
  const [error, valid] = await validateUsername(username);
  if(error) return [null, { available: false, reason: error.msg, username: null }];

  const owner = await findProfileByUsername(valid.usernameLower);
  if(owner && owner.id !== personId) return [null, { available: false, reason: 'That username is taken', username: valid.username }];
  if(owner && owner.id === personId && owner.username === valid.username) return [null, { available: true, reason: null, username: valid.username, current: true }];

  if(heldAgainst(await findHold(valid.usernameLower), personId)) return [null, { available: false, reason: 'That username is not available right now', username: valid.username }];
  return [null, { available: true, reason: null, username: valid.username }];
};

const COOLDOWN = (profile, days) => {
  if(!days || !profile.usernameChangedAt) return null;
  const until = new Date(profile.usernameChangedAt.getTime() + days * 86400000);
  return until > new Date() ? until : null;
};

/* When this person may next change their username, or null if they may now. */
export const usernameChangeableAt = (profile, config) => COOLDOWN(profile, config.usernameChangeCooldownDays);

class Refused extends Error {
  constructor(error){ super(error.msg); this.error = error; }
}

/*
  Changes a username. `force` is for an administrator: no cooldown, and the old name is held against its old owner as well.

  The name is taken first and the hold checked afterwards, inside the same transaction. Two people who ask for a name at the same
  moment cannot both get it (the unique index lets one in and makes the other wait, then fail), and a name that was let go of a
  moment ago cannot be taken just before its hold is written, because the check sees the hold once the name is free to take.
*/
export const setUsername = async ({ personId, username, force = false, actor = null } = {}) => {
  if(!personId) return [{ code: 400, msg: 'A person is required' }, null];
  if(isGuestId(personId)) return [{ code: 403, msg: 'Guests cannot have a username. Sign in first' }, null];

  const config = await readConfig();
  const [validError, valid] = await validateUsername(username, config);
  if(validError) return [validError, null];

  const [ensureError, profile] = await ensureUserProfile(personId);
  if(ensureError) return [ensureError, null];

  if(profile.usernameLower === valid.usernameLower && profile.username === valid.username) return [null, { username: profile.username, changed: false }];

  const casingOnly = profile.usernameLower === valid.usernameLower;
  if(!force && !casingOnly){
    const until = COOLDOWN(profile, config.usernameChangeCooldownDays);
    if(until) return [{ code: 429, msg: `You changed your username recently. You can change it again on ${until.toISOString().slice(0, 10)}` }, null];
  }

  const now = new Date();
  const holdDays = config.usernameHoldDays;
  const previous = profile.usernameLower;

  try {
    await db.transaction(async (tx) => {
      const [updated] = await tx.update(kempoProfile)
        .set({
          username: valid.username,
          usernameLower: valid.usernameLower,
          usernameChangedAt: force ? profile.usernameChangedAt : now,
          updatedAt: now,
        })
        .where(eq(kempoProfile.id, personId))
        .returning({ id: kempoProfile.id });
      if(!updated) throw new Refused({ code: 404, msg: 'Profile not found' });

      if(casingOnly) return;

      const hold = await findHold(valid.usernameLower, tx);
      if(heldAgainst(hold, personId)) throw new Refused({ code: 409, msg: 'That username is not available right now' });
      if(hold) await deleteHold(valid.usernameLower, tx);

      if(previous && !isAutomatic(profile)) await putHold({ usernameLower: previous, releasedBy: force ? null : personId, days: holdDays, exec: tx });
    });
  } catch(error) {
    if(error instanceof Refused) return [error.error, null];
    if(isUniqueViolation(error)) return [{ code: 409, msg: 'That username is taken' }, null];
    throw error;
  }

  await sweepHolds().catch(() => {});
  await notify('profiles:username_changed', { personId, from: profile.username, to: valid.username, actor });
  await notify('profiles:updated', { personId, changed: ['username'] });
  return [null, { username: valid.username, changed: true }];
};

/*
  An administrator frees a username. If someone has it, they are given a new automatic one, and the name is let go with no hold
  (an administrator who releases a name wants it usable); if it is only held, the hold goes. Either way it is free afterwards.
*/
export const releaseUsernameRow = async (username) => {
  const [error, valid] = await validateUsername(username, { usernameMinLength: 1, usernameMaxLength: 200, reservedUsernames: [] });
  if(error) return [error, null];

  const owner = await findProfileByUsername(valid.usernameLower);
  const hold = await findHold(valid.usernameLower);
  if(!owner && !hold) return [{ code: 404, msg: 'That username is not in use or held' }, null];

  if(owner){
    for(let attempt = 0; attempt < 40; attempt++){
      const replacement = automaticUsername(attempt);
      try {
        await db.transaction(async (tx) => {
          await tx.update(kempoProfile).set({ username: replacement, usernameLower: replacement, usernameChangedAt: null, updatedAt: new Date() }).where(eq(kempoProfile.id, owner.id));
          await deleteHold(valid.usernameLower, tx);
        });
        break;
      } catch(failure) {
        if(!isUniqueViolation(failure)) throw failure;
      }
    }
  } else {
    await deleteHold(valid.usernameLower);
  }
  return [null, { released: valid.usernameLower, personId: owner?.id || null }];
};

export { findProfile };
