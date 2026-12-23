import { pgTable, text, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';

/*
  Friends and blocks. Both are between two *users*: a guest has no friends and no blocks, and a person is held by the same id string
  as everywhere else in this extension (`user.id`). There is no foreign key (like the other kempo extensions), so a deleted account's
  rows are removed by `onPersonDeleted` (see server/sdk/friends.js), which the profiles part calls from its `profiles:deleted` hook.

  kempo creates this extension's tables from the column definitions and does not read the indexes, so server/install/friends.js creates
  them too. They are declared here as well so a database built from this schema (the test database) has them.
*/

/*
  One row for a pair of people, whoever asked whom. `userLow` and `userHigh` are the two user ids in sorted order, so the pair has one
  row however the request was made, and the unique index is what stops two requests made at the same moment from becoming two rows.

  `status`:
    pending   `requestedBy` asked the other and nobody has answered
    accepted  they are friends
    declined  the person asked said no. Nobody is told: to the one who asked it still looks pending (and the row is what stops them
              asking again within a day). Never counted as a friend, and never shown to the person who declined.
*/
export const kempoFriendship = pgTable('kempoFriendship', {
  id: text('id').primaryKey(),
  userLow: text('userLow').notNull(),
  userHigh: text('userHigh').notNull(),
  status: text('status').notNull(),
  requestedBy: text('requestedBy').notNull(),
  createdAt: timestamp('createdAt').notNull(),
  respondedAt: timestamp('respondedAt'),
}, table => [
  uniqueIndex('kempoFriendshipPair').on(table.userLow, table.userHigh),
  index('kempoFriendshipByHigh').on(table.userHigh),
]);

/*
  `blockerId` blocked `blockedId`. One direction in storage, both in effect: nothing in this extension treats a pair differently
  according to who blocked whom, except that only the blocker can see and lift the block.
*/
export const kempoBlock = pgTable('kempoBlock', {
  id: text('id').primaryKey(),
  blockerId: text('blockerId').notNull(),
  blockedId: text('blockedId').notNull(),
  createdAt: timestamp('createdAt').notNull(),
}, table => [
  uniqueIndex('kempoBlockPair').on(table.blockerId, table.blockedId),
  index('kempoBlockByBlocked').on(table.blockedId),
]);

/*
  Every friend request a person sent, kept for a day or two so `friend_requests_per_day` counts a request even after it was cancelled,
  answered or the friendship removed (otherwise sending and cancelling over and over would never be limited).
*/
export const kempoFriendRequestLog = pgTable('kempoFriendRequestLog', {
  id: text('id').primaryKey(),
  senderId: text('senderId').notNull(),
  createdAt: timestamp('createdAt').notNull(),
}, table => [
  index('kempoFriendRequestLogBySender').on(table.senderId, table.createdAt),
]);
