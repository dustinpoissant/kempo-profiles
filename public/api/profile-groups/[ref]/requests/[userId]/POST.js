import { handle } from '../../../../../../server/utils/profile-groups/http.js';
import { respondToProfileGroupRequest } from '../../../../../../server/sdk/profile-groups.js';

/* Approve or turn down a request to join: { approve: true | false }. Needs profile-groups:members:manage and to be the owner or a moderator. */
export default handle(({ actor, ref, userId, body }) => respondToProfileGroupRequest({ actor, profileGroupId: ref, userId, approve: body.approve }));
