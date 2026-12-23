import { handle } from '../../../../../server/utils/profile-groups/http.js';
import { leaveProfileGroup } from '../../../../../server/sdk/profile-groups.js';

/* Leave a profile group (or withdraw a request to join). The owner cannot. Needs profile-groups:join. Answers { left: true, id }. */
export default handle(({ actor, ref }) => leaveProfileGroup({ actor, profileGroupId: ref }));
