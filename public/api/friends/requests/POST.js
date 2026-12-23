import { account } from '../../../../server/utils/friends/http.js';
import { requestFriend } from '../../../../server/utils/friends/requests.js';
import { findByUsername, getPeople } from '../../../../server/utils/profiles/people.js';
import { send } from '../../../../server/utils/profiles/http.js';

/*
  Asks someone to be your friend. Body: { userId } or { username } (an exact username, a leading @ is fine; this is how you add a person
  you have not been shown, not a way to browse). Answers { status: 'pending' | 'accepted', person: card }: 'accepted' when they had
  already asked you. Needs friends:request. A person who blocked you, or whom you blocked, is "cannot be found", the same as no one.
*/
export default async (request, response) => {
  const [error, session] = await account(request, 'friends:request');
  if(error) return send(response, [error, null]);

  const body = request.body;
  if(!body || typeof body !== 'object' || Array.isArray(body)) return send(response, [{ code: 400, msg: 'Send { userId } or { username } as JSON' }, null]);

  let to = body.userId;
  if(to === undefined && body.username !== undefined){
    const [findError, card] = await findByUsername(body.username, { viewer: session.user.id, restricted: session.restricted });
    if(findError) return send(response, [findError, null]);
    to = card.id;
  }
  if(typeof to !== 'string' || !to) return send(response, [{ code: 400, msg: 'Say who with userId or username' }, null]);

  const [requestError, result] = await requestFriend({ from: session.user.id, to });
  if(requestError) return send(response, [requestError, null]);

  const [, [person]] = await getPeople([to], { viewer: session.user.id });
  send(response, [null, { ...result, person }], result.status === 'pending' ? 201 : 200);
};
