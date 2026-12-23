import { requireAccount } from '../../../../server/utils/profiles/gate.js';
import { setAvatar } from '../../../../server/utils/profiles/avatars.js';
import { getOwnProfile } from '../../../../server/utils/profiles/people.js';
import { send } from '../../../../server/utils/profiles/http.js';

/*
  Choose your picture: { provider, data }. For the built-in `upload` provider, `data` is the picture as base64 text (a data: URL is
  fine), or { image: base64 }; `provider` may be left out when there is an `image`. Any other provider is whatever an extension
  registered. Sent as JSON, since that is what kempo-server reads cleanly. Answers with your profile as it is now.
*/
export default async (request, response) => {
  const [error, session] = await requireAccount(request, 'profile:edit');
  if(error) return send(response, [error, null]);

  const body = request.body && typeof request.body === 'object' ? request.body : {};
  const provider = body.provider ?? (body.image !== undefined ? 'upload' : undefined);
  const data = body.data !== undefined ? body.data : body.image;

  const [setError] = await setAvatar({ personId: session.user.id, provider, data });
  if(setError) return send(response, [setError, null]);
  send(response, await getOwnProfile({ personId: session.user.id }));
};
