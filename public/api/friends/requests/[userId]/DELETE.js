import { account } from '../../../../../server/utils/friends/http.js';
import { cancelFriendRequest } from '../../../../../server/utils/friends/requests.js';
import { decodeParam } from '../../../../../server/utils/profiles/params.js';
import { send } from '../../../../../server/utils/profiles/http.js';

/* Takes back a request you sent to this person: { cancelled: true }. 404 if you have not sent one. Needs friends:manage. */
export default async (request, response) => {
  const [error, session] = await account(request, 'friends:manage');
  if(error) return send(response, [error, null]);

  send(response, await cancelFriendRequest({ userId: session.user.id, to: decodeParam(request.params?.userId) }));
};
