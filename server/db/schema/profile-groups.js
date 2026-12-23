import { pgTable, text, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';

/*
  PROFILE groups: communities of people, like the groups of a social network. They are NOT kempo's user groups (`group`, `userGroup`,
  `groupPermission`), which hold permissions. Nothing here says "group" on its own: every table, column and name is `profileGroup`.

  A person is a user id. Profile groups are for signed-in users only, so none of these tables ever holds a guest, and none of them has a
  foreign key (like the other kempo extensions): a deleted account is cleaned up by `onPersonDeleted` and a deleted profile group by
  `deleteProfileGroup`.

  kempo builds this extension's tables from the column definitions and does not read the indexes declared beside them, so
  server/install/profile-groups.js creates them too (the unique ones are what keep a slug unique and a person in a profile group once,
  whatever races). They are declared here as well so a database built from this schema (the test database) has them.
*/

export const kempoProfileGroup = pgTable('kempoProfileGroup', {
  id: text('id').primaryKey(),
  /*
    The address of the profile group (/profile/groups/<slug>). Lower-case letters, numbers and single hyphens. Made from the name when
    the profile group is created, and changed only by an owner; the one it had before is kept in kempoProfileGroupOldSlug so old links still land.
  */
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  visibility: text('visibility').notNull(),                 // public | private | secret
  joinPolicy: text('joinPolicy').notNull(),                 // open | request | invite
  ownerId: text('ownerId').notNull(),
  createdAt: timestamp('createdAt').notNull(),
  updatedAt: timestamp('updatedAt').notNull(),
}, table => [
  uniqueIndex('kempoProfileGroupSlug').on(table.slug),
  index('kempoProfileGroupByOwner').on(table.ownerId),
]);

/*
  One row for each person and profile group they have any standing in. `status` says which: `member` (in, with a `role`), `invited` (has
  an invitation), `requested` (asked to join, waiting), `banned` (may not join, request or find it if secret). `role` is only meaningful
  while the status is `member`: a person who is banned has `member` here and is not one.

  `joinedAt` is when they became a member, which is how "the longest-standing moderator or member" is found when ownership has to move.
*/
export const kempoProfileGroupMember = pgTable('kempoProfileGroupMember', {
  id: text('id').primaryKey(),
  profileGroupId: text('profileGroupId').notNull(),
  userId: text('userId').notNull(),
  role: text('role').notNull().default('member'),           // owner | moderator | member
  status: text('status').notNull(),                         // member | invited | requested | banned
  invitedBy: text('invitedBy'),
  joinedAt: timestamp('joinedAt'),
  createdAt: timestamp('createdAt').notNull(),
  updatedAt: timestamp('updatedAt').notNull(),
}, table => [
  uniqueIndex('kempoProfileGroupMemberOnce').on(table.profileGroupId, table.userId),
  index('kempoProfileGroupMemberByUser').on(table.userId),
]);

/*
  Slugs a profile group used to have. A link made with one still finds the profile group (which says where it is now), and nobody else can take
  the slug, so a link can never be pointed somewhere new. Removed with the profile group.
*/
export const kempoProfileGroupOldSlug = pgTable('kempoProfileGroupOldSlug', {
  slug: text('slug').primaryKey(),
  profileGroupId: text('profileGroupId').notNull(),
  createdAt: timestamp('createdAt').notNull(),
}, table => [
  index('kempoProfileGroupOldSlugByGroup').on(table.profileGroupId),
]);
