import { requireAccount } from '../../../../server/utils/profiles/gate.js';
import { clearAvatar } from '../../../../server/utils/profiles/avatars.js';
import { getOwnProfile } from '../../../../server/utils/profiles/people.js';
import { send } from '../../../../server/utils/profiles/http.js';

/* Back to the generated picture. Answers with your profile as it is now. */
export default async (request, response) => {
  const [error, session] = await requireAccount(request, 'profile:edit');
  if(error) return send(response, [error, null]);

  const [clearError] = await clearAvatar({ personId: session.user.id });
  if(clearError) return send(response, [clearError, null]);
  send(response, await getOwnProfile({ personId: session.user.id }));
};
