import { getGuest, guestPublicId, isGuestId } from 'kempo/server/sdk.js';
import { findProfile, insertUserProfile, insertGuestProfile, userExists } from './store.js';
import { notify } from './hooks.js';

/*
  Getting a person's profile row, making it the first time anyone asks. Lazy on purpose: a site that installs this extension with ten
  thousand accounts needs no migration, and a person who is never shown never costs a row.
*/

/*
  A user's profile, with the automatic username it is born with. 404 if there is no such user.
*/
export const ensureUserProfile = async (personId) => {
  if(typeof personId !== 'string' || !personId || isGuestId(personId)) return [{ code: 400, msg: 'A user id is required' }, null];

  const existing = await findProfile(personId);
  if(existing) return [null, existing];

  if(!await userExists(personId)) return [{ code: 404, msg: 'Person not found' }, null];

  const { row, created } = await insertUserProfile({ id: personId });
  if(created) await notify('profiles:created', { personId, kind: 'user' });
  return [null, row];
};

/*
  A guest is only ever given with its own token: the public id has to be the one that token makes, and the guest has to exist, so no
  one can write a profile for a guest id they do not hold.
*/
export const resolveGuest = async ({ personId, guestSessionId }) => {
  if(typeof guestSessionId !== 'string' || !guestSessionId || guestPublicId(guestSessionId) !== personId){
    return [{ code: 400, msg: 'A guest has to be given with its own session' }, null];
  }
  const [error] = await getGuest({ token: guestSessionId });
  if(error) return [error.code === 404 ? { code: 404, msg: 'Guest not found' } : error, null];
  return [null, { sessionId: guestSessionId }];
};

export const ensureGuestProfile = async ({ personId, guestSessionId }) => {
  const [error] = await resolveGuest({ personId, guestSessionId });
  if(error) return [error, null];

  const { row, created } = await insertGuestProfile({ id: personId, guestSessionId });
  if(created) await notify('profiles:created', { personId, kind: 'guest' });
  return [null, row];
};

/*
  Either kind. For a guest the session is needed to make a missing row; a row that exists is returned without it.
*/
export const ensureProfile = async (personId, { guestSessionId } = {}) => {
  if(typeof personId !== 'string' || !personId) return [{ code: 400, msg: 'A person is required' }, null];
  if(!isGuestId(personId)) return ensureUserProfile(personId);

  const existing = await findProfile(personId);
  if(existing) return [null, existing];
  return ensureGuestProfile({ personId, guestSessionId });
};
