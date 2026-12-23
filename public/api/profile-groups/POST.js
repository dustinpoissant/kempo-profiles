import { handle, named } from '../../../server/utils/profile-groups/http.js';
import { createProfileGroup } from '../../../server/sdk/profile-groups.js';

/*
  Create a profile group and become its owner: { name, description?, visibility?: public|private|secret, joinPolicy?: open|request|invite,
  slug? }. The address is made from the name unless a slug is sent (409 if taken). Needs profile-groups:create. Answers 201 { profileGroup }.
*/
export default handle(async ({ actor, body }) => named('profileGroup', await createProfileGroup({
  actor, name: body.name, description: body.description, visibility: body.visibility, joinPolicy: body.joinPolicy, slug: body.slug,
})), { success: 201 });
