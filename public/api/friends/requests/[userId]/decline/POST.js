import { account } from '../../../../../../server/utils/friends/http.js';
import { respondToFriendRequest } from '../../../../../../server/utils/friends/requests.js';
import { decodeParam } from '../../../../../../server/utils/profiles/params.js';
import { send } from '../../../../../../server/utils/profiles/http.js';

/*
  Declines the request this person sent you: { status: 'declined' }. They are not told. 404 if they have not asked you (or it was already answered).
  Needs friends:manage. This is also what the Accept and Decline buttons of the friend request notification call, as the person who presses them.
*/
export default async (request, response) => {
  const [error, session] = await account(request, 'friends:manage');
  if(error) return send(response, [error, null]);

  send(response, await respondToFriendRequest({ userId: session.user.id, from: decodeParam(request.params?.userId), accept: false }));
};
