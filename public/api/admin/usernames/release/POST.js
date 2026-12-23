import { requireAccount } from '../../../../../server/utils/profiles/gate.js';
import { releaseUsername } from '../../../../../server/utils/profiles/admin.js';
import { send } from '../../../../../server/utils/profiles/http.js';

/* Free a username that is in use (its owner is given a new automatic one) or held. Needs admin:profiles:edit. */
export default async (request, response) => {
  const [error, session] = await requireAccount(request);
  if(error) return send(response, [error, null]);
  send(response, await releaseUsername({ actor: session.user.id, username: request.body?.username }));
};
