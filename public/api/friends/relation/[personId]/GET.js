import { accountWithAny } from '../../../../../server/utils/friends/http.js';
import { relationOf } from '../../../../../server/utils/friends/queries.js';
import { decodeParam } from '../../../../../server/utils/profiles/params.js';
import { send } from '../../../../../server/utils/profiles/http.js';

/*
  How you stand to this person, for the buttons on their profile page: { friends, request: 'sent' | 'received' | null, blocked }.
  `blocked` is whether YOU blocked THEM. 404 for no such person and for a person who blocked you. Needs any of friends:request,
  friends:manage or blocks:manage.
*/
export default async (request, response) => {
  const [error, session] = await accountWithAny(request, ['friends:manage', 'friends:request', 'blocks:manage']);
  if(error) return send(response, [error, null]);

  send(response, await relationOf({ userId: session.user.id, personId: decodeParam(request.params?.personId) }));
};
