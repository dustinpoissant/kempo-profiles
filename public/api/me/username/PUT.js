import { requireAccount } from '../../../../server/utils/profiles/gate.js';
import { setUsername } from '../../../../server/utils/profiles/usernames.js';
import { getOwnProfile } from '../../../../server/utils/profiles/people.js';
import { send } from '../../../../server/utils/profiles/http.js';

/*
  Choose or change your own username. 400 when it breaks a rule or is reserved, 409 when taken or held, 429 inside the cooldown.
  Answers with your profile as it is now.
*/
export default async (request, response) => {
  const [error, session] = await requireAccount(request, 'username:set');
  if(error) return send(response, [error, null]);

  const [setError] = await setUsername({ personId: session.user.id, username: request.body?.username });
  if(setError) return send(response, [setError, null]);
  send(response, await getOwnProfile({ personId: session.user.id }));
};
