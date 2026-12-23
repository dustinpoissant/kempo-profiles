import { requireSession } from '../../../server/utils/profiles/gate.js';
import { listAvatarProviders } from '../../../server/utils/profiles/avatars.js';
import { send } from '../../../server/utils/profiles/http.js';

/* The avatar providers a person can choose from: [{ id, label, builtIn }]. */
export default async (request, response) => {
  const [error] = await requireSession(request);
  if(error) return send(response, [error, null]);
  const [, providers] = await listAvatarProviders();
  send(response, [null, { providers }]);
};
