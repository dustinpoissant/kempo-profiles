import { requireSession } from '../../../server/utils/profiles/gate.js';
import { buildMe } from '../../../server/utils/profiles/me.js';
import { send } from '../../../server/utils/profiles/http.js';

/*
  Who the page is, always answered 200: { signedIn, guest, card, profile?, abilities, settings }. Someone with no login and no guest is
  `signedIn: false` with every ability false. Never a token or an email.
*/
export default async (request, response) => {
  const [, session] = await requireSession(request);
  send(response, [null, await buildMe(session)]);
};
