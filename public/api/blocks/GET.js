import { account, wholeNumber } from '../../../server/utils/friends/http.js';
import { listBlocks } from '../../../server/utils/friends/queries.js';
import { send } from '../../../server/utils/profiles/http.js';

/* The people you have blocked, as cards: { people: [card...] }. ?limit= (1 to 100, default 50) and ?offset=. Needs blocks:manage. */
export default async (request, response) => {
  const [error, session] = await account(request, 'blocks:manage');
  if(error) return send(response, [error, null]);

  const query = request.query || {};
  const [listError, people] = await listBlocks({ userId: session.user.id, limit: wholeNumber(query.limit), offset: wholeNumber(query.offset) });
  send(response, listError ? [listError, null] : [null, { people }]);
};
