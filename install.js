import installProfiles from './server/install/profiles.js';
import installFriends from './server/install/friends.js';
import installProfileGroups from './server/install/profile-groups.js';
import installDefaults from './server/install/defaults.js';

/*
  What kempo cannot do from the schema: indexes, columns added after a table existed, data. Idempotent, and run on install and on every update.
  Each part of the extension has its own file in server/install/.
*/
export default async () => {
  await installProfiles();
  await installFriends();
  await installProfileGroups();
  await installDefaults();
};
