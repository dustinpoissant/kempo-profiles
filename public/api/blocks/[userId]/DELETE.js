import { account } from '../../../../server/utils/friends/http.js';
import { unblock } from '../../../../server/utils/friends/blocks.js';
import { decodeParam } from '../../../../server/utils/profiles/params.js';
import { send } from '../../../../server/utils/profiles/http.js';

/* Lifts a block you made: { blocked: false }. 404 if you have not blocked them. Does not bring back a friendship. Needs blocks:manage. */
export default async (request, response) => {
  const [error, session] = await account(request, 'blocks:manage');
  if(error) return send(response, [error, null]);

  send(response, await unblock({ userId: session.user.id, target: decodeParam(request.params?.userId) }));
};
