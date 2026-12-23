import { handle, named } from '../../../../../server/utils/profile-groups/http.js';
import { joinProfileGroup } from '../../../../../server/sdk/profile-groups.js';

/* Join an open profile group, or one you have an invitation to. Needs profile-groups:join. Answers { profileGroup }. */
export default handle(async ({ actor, ref }) => named('profileGroup', await joinProfileGroup({ actor, profileGroupId: ref })));
