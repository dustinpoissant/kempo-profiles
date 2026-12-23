import { requireAccount } from '../../../../server/utils/profiles/gate.js';
import { adminListProfiles } from '../../../../server/utils/profiles/admin.js';
import { send } from '../../../../server/utils/profiles/http.js';

/* ?q=&limit=&offset= the profiles screen's list: { total, profiles }. Needs admin:view. Never an email. */
export default async (request, response) => {
  const [error, session] = await requireAccount(request);
  if(error) return send(response, [error, null]);

  const query = request.query || {};
  send(response, await adminListProfiles({
    actor: session.user.id,
    query: query.q,
    limit: query.limit === undefined ? undefined : Number(query.limit),
    offset: query.offset === undefined ? undefined : Number(query.offset),
  }));
};
