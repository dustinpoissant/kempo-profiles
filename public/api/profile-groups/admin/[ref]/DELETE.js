import { handle } from '../../../../../server/utils/profile-groups/http.js';
import { adminDeleteProfileGroup } from '../../../../../server/sdk/profile-groups.js';

/* Delete any profile group. Needs profile-groups:admin. Answers { deleted: true, id }. */
export default handle(({ actor, ref }) => adminDeleteProfileGroup({ actor, profileGroupId: ref }));
