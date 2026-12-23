import { handle } from '../../../server/utils/profile-groups/http.js';
import { listProfileGroups } from '../../../server/sdk/profile-groups.js';

/* ?q=&limit=&offset= : the profile groups a person may discover: { profileGroups, total, limit, offset }. Needs profile-groups:view. */
export default handle(({ actor, query, limit, offset }) => listProfileGroups({ viewer: actor, query: query.q, limit, offset }));
