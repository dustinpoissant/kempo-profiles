import { account } from '../../../../server/utils/friends/http.js';
import { block } from '../../../../server/utils/friends/blocks.js';
import { decodeParam } from '../../../../server/utils/profiles/params.js';
import { send } from '../../../../server/utils/profiles/http.js';

/*
  Blocks this person: { blocked: true, alreadyBlocked }. Safe to repeat. It ends any friendship and any request between you, and they
  cannot find, see, ask or contact you from now on (nor you them). They are not told. Needs blocks:manage.
*/
export default async (request, response) => {
  const [error, session] = await account(request, 'blocks:manage');
  if(error) return send(response, [error, null]);

  send(response, await block({ userId: session.user.id, target: decodeParam(request.params?.userId) }));
};
