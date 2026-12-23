/*
  The friends part of the server SDK. See PLAN.md for the contract and docs/friends.md for each function.

  Every function returns [error, data]. An error is { code, msg } with the status an HTTP route would answer: 400 bad input, 403 not
  allowed (a guest, or friends turned off), 404 not found (also for a person who blocked the asker, which is never said), 409
  conflict, 429 limits.

  Like the profiles SDK these are data operations: who may do a kind of thing at all (friends:request, friends:manage, blocks:manage)
  is checked by the HTTP routes, which are where a person acts for themselves.
*/
export { requestFriend, respondToFriendRequest, cancelFriendRequest, removeFriend } from '../utils/friends/requests.js';
export { block, unblock } from '../utils/friends/blocks.js';
export { isBlocked, areFriends, blockedAmong, friendsAmong, friendCount, listFriends, listBlocks, relationOf } from '../utils/friends/queries.js';
export { canContact } from '../utils/friends/contact.js';
export { onPersonDeleted } from '../utils/friends/cleanup.js';
