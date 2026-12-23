import { requireSession, requirePermission } from '../profiles/gate.js';

/*
  What the friends routes share. Friends are for accounts: nobody is 401, a guest (restricted or not) is 403 with a message that says
  to sign in, and an account needs the permission the route names. Every route starts here so no check is written out longhand in one
  file and forgotten in another.
*/
export const account = async (request, permission) => {
  const [sessionError, session] = await requireSession(request);
  if(sessionError) return [sessionError, null];
  if(session.user.guest) return [{ code: 403, msg: 'Guests cannot do that. Sign in first' }, null];
  const [permissionError] = await requirePermission(session, permission);
  if(permissionError) return [permissionError, null];
  return [null, session];
};

/* Whichever of these permissions the person holds is enough (a page that draws buttons for each of them). */
export const accountWithAny = async (request, permissions) => {
  let last = null;
  for(const permission of permissions){
    const [error, session] = await account(request, permission);
    if(!error) return [null, session];
    last = error;
    if(error.code !== 403 || /sign in/i.test(error.msg)) break;
  }
  return [last, null];
};

/* A query string value as a whole number, `undefined` when it is not there and NaN when it is there and is not one (so the SDK says 400). */
export const wholeNumber = (value) => {
  if(value === undefined || value === '') return undefined;
  return /^\d+$/.test(String(value)) ? Number(value) : NaN;
};
