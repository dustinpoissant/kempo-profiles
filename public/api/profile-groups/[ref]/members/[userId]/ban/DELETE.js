import { handle } from '../../../../../../../server/utils/profile-groups/http.js';
import { unbanFromProfileGroup } from '../../../../../../../server/sdk/profile-groups.js';

/* Lift a ban. Needs profile-groups:members:manage and to be the owner or a moderator. */
export default handle(({ actor, ref, userId }) => unbanFromProfileGroup({ actor, profileGroupId: ref, userId }));
