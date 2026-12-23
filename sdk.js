/*
  Server-side entry point, for other extensions (kempo-chat, kempo-game and so on) that need to show people, reach them, or know who is
  friends with whom. The contract is in PLAN.md. Every function returns [error, data].
*/
export * from './server/sdk/profiles.js';
export * from './server/sdk/friends.js';
export * from './server/sdk/profile-groups.js';
