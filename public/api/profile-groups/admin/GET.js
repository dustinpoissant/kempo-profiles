import { handle } from '../../../../server/utils/profile-groups/http.js';
import { adminListProfileGroups } from '../../../../server/sdk/profile-groups.js';

/* ?q=&limit=&offset= : every profile group, secret ones too, with its owner and member count: { profileGroups, total, canDelete }. Needs admin:view. */
export default handle(({ actor, query, limit, offset }) => adminListProfileGroups({ actor, query: query.q, limit, offset }));
