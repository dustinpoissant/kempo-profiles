import { handle } from '../../../../server/utils/profile-groups/http.js';
import { deleteProfileGroup } from '../../../../server/sdk/profile-groups.js';

/* Delete a profile group and everything in it. Needs profile-groups:delete and to be its owner. Answers { deleted: true, id }. */
export default handle(({ actor, ref }) => deleteProfileGroup({ actor, profileGroupId: ref }));
