/*
  The tables, one file for each part of the extension so the parts can be built apart. A table's name starts with kempo and says what it
  holds: profile tables kempoProfile*, friendship tables kempoFriendship and kempoBlock, profile group tables kempoProfileGroup*.
  "Profile group" is never shortened to "group": kempo's own groups hold permissions and are a different thing.
*/
export * from './schema/profiles.js';
export * from './schema/friends.js';
export * from './schema/profile-groups.js';
