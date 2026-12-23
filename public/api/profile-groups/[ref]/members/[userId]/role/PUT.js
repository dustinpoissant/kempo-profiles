import { handle } from '../../../../../../../server/utils/profile-groups/http.js';
import { setProfileGroupRole } from '../../../../../../../server/sdk/profile-groups.js';

/* Set a member's role: { role: 'moderator' | 'member' }. Needs profile-groups:members:manage and to be the owner. */
export default handle(({ actor, ref, userId, body }) => setProfileGroupRole({ actor, profileGroupId: ref, userId, role: body.role }));
