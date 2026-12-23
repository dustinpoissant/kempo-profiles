import { handle, named } from '../../../../../server/utils/profile-groups/http.js';
import { transferProfileGroup } from '../../../../../server/sdk/profile-groups.js';

/* Hand the profile group to a member: { userId }. The owner becomes a moderator. Needs profile-groups:members:manage and to be the owner. */
export default handle(async ({ actor, ref, body }) => named('profileGroup', await transferProfileGroup({ actor, profileGroupId: ref, userId: body.userId })));
