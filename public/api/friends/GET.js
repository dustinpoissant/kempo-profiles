import { account, wholeNumber } from '../../../server/utils/friends/http.js';
import { listFriends } from '../../../server/utils/friends/queries.js';
import { send } from '../../../server/utils/profiles/http.js';

/*
  Your friends as cards: { people: [card...] }. ?status= is accepted (the default), incoming (requests waiting for your answer) or
  outgoing (requests you made); ?limit= (1 to 100, default 50) and ?offset= page through them. Needs friends:manage.
*/
export default async (request, response) => {
  const [error, session] = await account(request, 'friends:manage');
  if(error) return send(response, [error, null]);

  const query = request.query || {};
  const [listError, people] = await listFriends({
    userId: session.user.id, status: query.status || 'accepted', limit: wholeNumber(query.limit), offset: wholeNumber(query.offset),
  });
  send(response, listError ? [listError, null] : [null, { people }]);
};
