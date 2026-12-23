import { requireSession, requirePermission } from '../../../server/utils/profiles/gate.js';
import { updateProfile } from '../../../server/utils/profiles/edit.js';
import { send } from '../../../server/utils/profiles/http.js';

const FIELDS = ['displayName', 'bio', 'visibility', 'discoverable', 'contactPolicy'];

/*
  Change your own display name, bio, visibility, discoverability and contact policy; send only what changes (null puts one back to the
  site's choice). A signed-in person needs profile:edit. A guest may set only displayName, and only while the site lets guests have
  one (a guest needs no permission for that, since system:Guests holds none by default), and never when restricted.
*/
export default async (request, response) => {
  const [error, session] = await requireSession(request);
  if(error) return send(response, [error, null]);

  const body = request.body;
  if(!body || typeof body !== 'object' || Array.isArray(body)) return send(response, [{ code: 400, msg: 'Send the fields to change as JSON' }, null]);

  if(session.user.guest){
    if(session.restricted) return send(response, [{ code: 403, msg: 'Insufficient permissions' }, null]);
  } else {
    const [permissionError] = await requirePermission(session, 'profile:edit');
    if(permissionError) return send(response, [permissionError, null]);
  }

  const changes = Object.fromEntries(FIELDS.filter(field => Object.hasOwn(body, field)).map(field => [field, body[field]]));
  send(response, await updateProfile({ personId: session.user.id, guestSessionId: session.guestSessionId, ...changes }));
};
