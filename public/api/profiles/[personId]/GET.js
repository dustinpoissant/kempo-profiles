import { requireSession } from '../../../../server/utils/profiles/gate.js';
import { getProfile } from '../../../../server/utils/profiles/people.js';
import { decodeParam } from '../../../../server/utils/profiles/params.js';
import { send } from '../../../../server/utils/profiles/http.js';

/*
  A profile page's data, as the asker may see it: { profile }. 404 when they may not, whatever the reason (private, friends only, a
  block either way, no such person), so the answer never says which.
*/
export default async (request, response) => {
  const [error, session] = await requireSession(request);
  if(error) return send(response, [error, null]);

  const [profileError, profile] = await getProfile(decodeParam(request.params?.personId), { viewer: session.user.id, restricted: session.restricted });
  send(response, profileError ? [profileError, null] : [null, { profile }]);
};
