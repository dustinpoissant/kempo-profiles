import { handle } from '../../../../../server/utils/profile-groups/http.js';
import { inviteToProfileGroup } from '../../../../../server/sdk/profile-groups.js';

/* Invite a person by { userId } or exact { username }. Needs profile-groups:members:manage and to be the owner or a moderator. Answers { userId, status: 'invited' }. */
export default handle(({ actor, ref, body }) => inviteToProfileGroup({ actor, profileGroupId: ref, userId: body.userId, username: body.username }));
