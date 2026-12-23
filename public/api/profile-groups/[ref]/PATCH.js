import { handle, named } from '../../../../server/utils/profile-groups/http.js';
import { updateProfileGroup } from '../../../../server/sdk/profile-groups.js';

/*
  Change a profile group: any of { name, description, slug, visibility, joinPolicy }. Needs profile-groups:edit and to be its owner or a
  moderator; a moderator may change only name and description. Answers { profileGroup }.
*/
export default handle(async ({ actor, ref, body }) => named('profileGroup', await updateProfileGroup({
  actor, profileGroupId: ref, name: body.name, description: body.description, slug: body.slug, visibility: body.visibility, joinPolicy: body.joinPolicy,
})));
