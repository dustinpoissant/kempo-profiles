import { account } from '../../../../server/utils/friends/http.js';
import { removeFriend } from '../../../../server/utils/friends/requests.js';
import { decodeParam } from '../../../../server/utils/profiles/params.js';
import { send } from '../../../../server/utils/profiles/http.js';

/* Ends a friendship with this person: { removed: true }. 404 if you are not friends. Needs friends:manage. */
export default async (request, response) => {
  const [error, session] = await account(request, 'friends:manage');
  if(error) return send(response, [error, null]);

  send(response, await removeFriend({ userId: session.user.id, friendId: decodeParam(request.params?.userId) }));
};
