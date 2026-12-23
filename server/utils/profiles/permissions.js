import { isGuestId, userHasPermission, guestHasPermission } from 'kempo/server/sdk.js';

export const PREFIX = 'kempo-profiles:';

/*
  Whether a person (by id, not by session) holds one of this extension's permissions, by its short name ("profile:view"). For code in
  the SDK, which is given ids. A user holds what their groups give them; a guest holds what `system:Guests` holds, and nothing at all
  if restricted; no one (null) is treated as a guest, since that is what a visitor who has not logged in is.
*/
export const holds = async ({ id = null, restricted = false } = {}, name) => {
  const full = name.startsWith(PREFIX) ? name : PREFIX + name;
  if(!id || isGuestId(id)){
    const [error, allowed] = await guestHasPermission(full, { restricted });
    return Boolean(!error && allowed);
  }
  const [error, allowed] = await userHasPermission(id, full);
  return Boolean(!error && allowed);
};
