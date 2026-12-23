import { requireSession } from '../../../../../server/utils/profiles/gate.js';
import { findByUsername } from '../../../../../server/utils/profiles/people.js';
import { decodeParam } from '../../../../../server/utils/profiles/params.js';
import { send } from '../../../../../server/utils/profiles/http.js';

/* One person's card from their exact username (a leading @ is fine): { person }. 404 for no one, and for someone who blocked the asker. */
export default async (request, response) => {
  const [error, session] = await requireSession(request);
  if(error) return send(response, [error, null]);

  const [findError, person] = await findByUsername(decodeParam(request.params?.username), { viewer: session.user.id, restricted: session.restricted });
  send(response, findError ? [findError, null] : [null, { person }]);
};
