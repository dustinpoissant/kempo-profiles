import { getSession, currentUserHasPermission, guestHasPermission, guestPublicId } from 'kempo/server/sdk.js';

/*
  Who is asking, and whether they may. Every route starts here, so a check is never written out longhand in one file and forgotten
  in another.

  Someone asking is either a signed-in user or a guest, a visitor who has not logged in (kempo's guest sessions). Either way the route
  is handed the same thing, so nothing below this file needs to know which:

    { token, user: { id, name, guest }, guestSessionId, restricted }

  For a user, `user.id` is their id. For a guest it is their *public* guest id, `guestPublicId(token)`: a one-way hash that starts
  "guest:". `token` and `guestSessionId` are the guest's own secret and stay on the server: they are only here so that a guest's display
  name can be saved against it and moved to their account when they log in.

  A person may do something only if a permission says so (`kempo-profiles:...`). A guest holds what `system:Guests` holds, and a
  restricted guest holds nothing. Nothing here decides that for the site.
*/

export const PREFIX = 'kempo-profiles:';

export const requireSession = async (request) => {
  const token = request.cookies?.session_token;
  if(token){
    const [error, session] = await getSession({ token });
    if(!error && session?.user){
      return [null, { token, user: { id: session.user.id, name: session.user.name, guest: false }, guestSessionId: null, restricted: false }];
    }
  }

  const guestToken = request.guest?.token;
  if(guestToken){
    return [null, {
      token: guestToken,
      user: { id: guestPublicId(guestToken), name: 'Guest', guest: true },
      guestSessionId: guestToken,
      restricted: Boolean(request.restricted),
    }];
  }

  return [{ code: 401, msg: 'Authentication required' }, null];
};

/*
  Whether this person holds a permission, by its short name ("profile:view"). Takes the session `requireSession` gave. Tests the
  same thing for a user and for a guest, so a route never has to ask which one it has.
*/
export const hasPermission = async (session, name) => {
  const full = name.startsWith(PREFIX) ? name : PREFIX + name;
  if(session && typeof session === 'object' && session.user?.guest){
    const [error, allowed] = await guestHasPermission(full, { restricted: session.restricted });
    return Boolean(!error && allowed);
  }
  const [error, allowed] = await currentUserHasPermission(typeof session === 'string' ? session : session?.token, full);
  return Boolean(!error && allowed);
};

export const requirePermission = async (session, name) => {
  if(await hasPermission(session, name)) return [null, true];

  // The reason matters to the person: a guest is told to sign in, not that they lack a permission they could never have asked for
  if(session && typeof session === 'object' && session.user?.guest) return [{ code: 403, msg: 'Guests cannot do that. Sign in first' }, null];
  return [{ code: 403, msg: 'Insufficient permissions' }, null];
};

/*
  The common case: someone, signed in or a guest, who holds a permission.
*/
export const requireAllowed = async (request, permission) => {
  const [sessionError, session] = await requireSession(request);
  if(sessionError) return [sessionError, null];

  const [permissionError] = await requirePermission(session, permission);
  if(permissionError) return [permissionError, null];

  return [null, session];
};

/*
  Someone who is signed in, not a guest, and holds a permission. Usernames, friends and profile groups are for accounts.
*/
export const requireAccount = async (request, permission) => {
  const [sessionError, session] = await requireSession(request);
  if(sessionError) return [sessionError, null];
  if(session.user.guest) return [{ code: 403, msg: 'Guests cannot do that. Sign in first' }, null];

  if(permission){
    const [permissionError] = await requirePermission(session, permission);
    if(permissionError) return [permissionError, null];
  }
  return [null, session];
};
