import { requireAccount } from '../../../../../server/utils/profiles/gate.js';
import { adminUpdateProfile } from '../../../../../server/utils/profiles/admin.js';
import { decodeParam } from '../../../../../server/utils/profiles/params.js';
import { send } from '../../../../../server/utils/profiles/http.js';

const FIELDS = ['username', 'displayName', 'bio', 'clearAvatar'];

/* Force a change to someone's profile: { username, displayName, bio, clearAvatar }. Needs admin:profiles:edit. */
export default async (request, response) => {
  const [error, session] = await requireAccount(request);
  if(error) return send(response, [error, null]);

  const body = request.body && typeof request.body === 'object' ? request.body : {};
  const changes = Object.fromEntries(FIELDS.filter(field => Object.hasOwn(body, field)).map(field => [field, body[field]]));
  send(response, await adminUpdateProfile({ actor: session.user.id, personId: decodeParam(request.params?.personId), ...changes }));
};
