import { requireAccount } from '../../../../../server/utils/profiles/gate.js';
import { checkUsername } from '../../../../../server/utils/profiles/usernames.js';
import { send } from '../../../../../server/utils/profiles/http.js';

/*
  Is this username acceptable and free for me right now: { available, reason, username }. For a form that checks as you type. Nothing
  is changed.
*/
export default async (request, response) => {
  const [error, session] = await requireAccount(request, 'username:set');
  if(error) return send(response, [error, null]);
  send(response, await checkUsername({ personId: session.user.id, username: request.body?.username }));
};
