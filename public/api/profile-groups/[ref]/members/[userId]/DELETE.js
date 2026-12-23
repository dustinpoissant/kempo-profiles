import { handle } from '../../../../../../server/utils/profile-groups/http.js';
import { removeFromProfileGroup } from '../../../../../../server/sdk/profile-groups.js';

/* Remove a member, or cancel an invitation. Needs profile-groups:members:manage and to be the owner or a moderator (a moderator cannot act on a moderator). */
export default handle(({ actor, ref, userId }) => removeFromProfileGroup({ actor, profileGroupId: ref, userId }));
