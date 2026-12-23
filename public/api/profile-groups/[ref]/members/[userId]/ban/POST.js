import { handle } from '../../../../../../../server/utils/profile-groups/http.js';
import { banFromProfileGroup } from '../../../../../../../server/sdk/profile-groups.js';

/* Ban a person from the profile group. Needs profile-groups:members:manage and to be the owner or a moderator (a moderator cannot act on a moderator). */
export default handle(({ actor, ref, userId }) => banFromProfileGroup({ actor, profileGroupId: ref, userId }));
