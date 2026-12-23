import { handle, named } from '../../../../server/utils/profile-groups/http.js';
import { listMyProfileGroups } from '../../../../server/sdk/profile-groups.js';

/* Every profile group the person is in, has an invitation to, or has asked to join, each with `you.status`: { profileGroups } */
export default handle(async ({ actor }) => named('profileGroups', await listMyProfileGroups(actor)));
