import { handle, named } from '../../../../../server/utils/profile-groups/http.js';
import { requestToJoinProfileGroup } from '../../../../../server/sdk/profile-groups.js';

/* Ask to join a profile group that approves people. Needs profile-groups:join. Answers { profileGroup } with you.status 'requested'. */
export default handle(async ({ actor, ref }) => named('profileGroup', await requestToJoinProfileGroup({ actor, profileGroupId: ref })));
