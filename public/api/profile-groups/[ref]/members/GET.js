import { handle } from '../../../../../server/utils/profile-groups/http.js';
import { listProfileGroupMembers } from '../../../../../server/sdk/profile-groups.js';

/*
  ?status=member|invited|requested|banned&limit=&offset= : { members: [{ userId, person, role, status, joinedAt }], total }. People of
  a private profile group are for its members (403), a secret one is a 404 to anyone else; invited, requested and banned are for the owner and moderators.
*/
export default handle(({ actor, ref, query, limit, offset }) => listProfileGroupMembers({ profileGroupId: ref, viewer: actor, status: query.status || 'member', limit, offset }));
