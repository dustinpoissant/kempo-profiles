import { requireSession } from '../../../server/utils/profiles/gate.js';
import { getPeople } from '../../../server/utils/profiles/people.js';
import { send } from '../../../server/utils/profiles/http.js';

const MAX = 100;

/*
  Cards for people: ?ids=a,b,c answers { people: [card...] } in the same order. Any signed-in person or guest may ask, because a game or
  a chat needs to say who is in it; a card holds a name, a username, a picture and a link and nothing else. Someone who has blocked the
  asker, or is blocked by them, is a placeholder.
*/
export default async (request, response) => {
  const [error, session] = await requireSession(request);
  if(error) return send(response, [error, null]);

  const ids = String(request.query?.ids || '').split(',').map(id => id.trim()).filter(Boolean);
  if(!ids.length) return send(response, [{ code: 400, msg: 'Say which people with ?ids=' }, null]);
  if(ids.length > MAX) return send(response, [{ code: 400, msg: `Ask for at most ${MAX} people at a time` }, null]);

  const [peopleError, people] = await getPeople(ids, { viewer: session.user.id, restricted: session.restricted });
  send(response, peopleError ? [peopleError, null] : [null, { people }]);
};
