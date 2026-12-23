import { requireSession } from '../../../../server/utils/profiles/gate.js';
import { searchPeople } from '../../../../server/utils/profiles/people.js';
import { send } from '../../../../server/utils/profiles/http.js';

/*
  ?q= finds people who chose to be found, by the start of their username or display name: { people: [card...] }. Needs people:search,
  and is limited per person per minute (429).
*/
export default async (request, response) => {
  const [error, session] = await requireSession(request);
  if(error) return send(response, [error, null]);

  const [searchError, people] = await searchPeople({ query: request.query?.q, viewer: session.user.id, restricted: session.restricted });
  send(response, searchError ? [searchError, null] : [null, { people }]);
};
