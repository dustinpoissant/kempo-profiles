import { handle } from '../../../../../server/utils/profile-groups/http.js';
import { listInvitableFriends } from '../../../../../server/sdk/profile-groups.js';

/* Your friends who could be invited: { available, people: [card] }. `available` is false when the friends part is not installed. */
export default handle(({ actor, ref, limit }) => listInvitableFriends({ actor, profileGroupId: ref, limit }));
