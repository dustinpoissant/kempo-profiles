import { handle, named } from '../../../../server/utils/profile-groups/http.js';
import { getProfileGroup } from '../../../../server/sdk/profile-groups.js';

/* One profile group by id or address, as the person may see it: { profileGroup }. `current: false` means the address was an old one. 404 for a secret one they are not in. */
export default handle(async ({ actor, ref }) => named('profileGroup', await getProfileGroup(ref, { viewer: actor })));
