import { handle, named } from '../../../../../server/utils/profile-groups/http.js';
import { respondToProfileGroupInvite } from '../../../../../server/sdk/profile-groups.js';

/* Answer your invitation: { accept: true | false }. Accepting answers { profileGroup }; declining { declined: true, id }. Needs profile-groups:join. */
export default handle(async ({ actor, ref, body }) => {
  const [error, data] = await respondToProfileGroupInvite({ actor, profileGroupId: ref, accept: body.accept });
  return error ? [error, null] : [null, body.accept === true ? { profileGroup: data } : data];
});
