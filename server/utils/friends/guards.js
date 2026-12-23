import { isGuestId } from 'kempo/server/sdk.js';
import { readBoolean } from '../profiles/settings.js';
import { userExists } from '../profiles/store.js';

/*
  What every friends operation asks first. All return `null` to go on, or the `[error, null]` to answer with.
*/

export const NOT_FOUND = () => [{ code: 404, msg: 'That person cannot be found' }, null];

export const turnedOff = async () => (
  await readBoolean('friends_enabled') ? null : [{ code: 403, msg: 'Friends are turned off' }, null]
);

/* Friends are for accounts. Anything that is not a user id (a guest, nothing, a number) is refused. */
export const mustBeAccount = (id) => {
  if(typeof id !== 'string' || !id) return [{ code: 400, msg: 'A person is required' }, null];
  if(isGuestId(id)) return [{ code: 403, msg: 'Guests cannot do that. Sign in first' }, null];
  return null;
};

/* The other person: must be an account that exists. A guest or a stranger is "cannot be found", the same answer either way. */
export const mustBeFound = async (id) => {
  if(typeof id !== 'string' || !id || isGuestId(id)) return NOT_FOUND();
  return await userExists(id) ? null : NOT_FOUND();
};
