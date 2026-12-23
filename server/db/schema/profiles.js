import { pgTable, text, integer, boolean, timestamp, jsonb, uniqueIndex, index } from 'drizzle-orm/pg-core';

/*
  A person is a signed-in user (`user.id`) or a guest (`guestPublicId(token)`, which starts "guest:"). Every table here that holds a
  person holds that one string, and none of them has a foreign key (like the other kempo extensions), so a deleted account is cleaned up
  by the `user:deleted` hook and a person can be shown for as long as their id is known.

  `kempoProfile` is one row per person who has one. A row is made lazily, the first time anything asks about the person (ensureProfile),
  so a site that installs this extension late needs no migration.
*/
export const kempoProfile = pgTable('kempoProfile', {
  id: text('id').primaryKey(),                              // the person id
  kind: text('kind').notNull(),                             // user | guest

  /*
    `username` is the case the person typed, `usernameLower` is what is compared and what is unique. Null for a guest (guests have no
    username), and for a user never once their profile exists. Postgres lets many rows hold null in a unique index.
  */
  username: text('username'),
  usernameLower: text('usernameLower'),

  displayName: text('displayName'),                         // null: the account's name (or "Guest 1A2B" for a guest)
  bio: text('bio'),

  /*
    The saved choice of avatar: { provider, data }. Null is the default, the generated one. `avatarVersion` goes up with every change
    to the picture or to the name it is drawn from, and is only a cache-buster in the avatar URL.
  */
  avatar: jsonb('avatar'),
  avatarVersion: integer('avatarVersion').notNull().default(0),

  // Null in each of these means "what the site decided" (the default_visibility, discoverable_by_default and contact_policy_default settings)
  visibility: text('visibility'),                           // public | friends | private
  discoverable: boolean('discoverable'),
  contactPolicy: text('contactPolicy'),                     // everyone | friends | nobody

  /*
    The guest's own token (null for a user), which is what lets the display name move to their account when they log in and go when an
    idle guest is deleted. It stays on the server: it is never in a card, a payload or a log.
  */
  guestSessionId: text('guestSessionId'),

  // Null until the person chooses a username themselves, so the first real choice is never held up by the cooldown
  usernameChangedAt: timestamp('usernameChangedAt'),
  createdAt: timestamp('createdAt').notNull(),
  updatedAt: timestamp('updatedAt').notNull(),
}, table => [
  /*
    kempo creates this extension's tables from the column definitions and does not read the indexes, so install.js creates these too;
    they are declared here so a database built from this schema (the test database) has them as well. The unique one is what makes a
    username unique, whatever races.
  */
  uniqueIndex('kempoProfileUsernameLower').on(table.usernameLower),
  index('kempoProfileByGuest').on(table.guestSessionId),
]);

/*
  A username someone gave up (a rename, a release, a deleted account). Nobody else may take it until `holdUntil`, so a name cannot be
  picked up the moment it is let go of by someone posing as its last owner. The person who released it may take it back.
*/
export const kempoProfileUsernameHold = pgTable('kempoProfileUsernameHold', {
  usernameLower: text('usernameLower').primaryKey(),
  releasedBy: text('releasedBy'),                           // null: nobody may take it back (an administrator took it away)
  releasedAt: timestamp('releasedAt').notNull(),
  holdUntil: timestamp('holdUntil').notNull(),
});

/*
  The built-in `upload` avatar provider's storage: the processed image (the browser has already cropped it square and shrunk it, and the
  server checked the bytes). `bytes` is base64 text: drizzle has no bytea type, a custom one behaves differently on the two Postgres
  drivers kempo runs on (postgres-js and PGlite), and an avatar is capped at `avatar_max_bytes` (200 KB by default), so the third of
  extra size does not matter. kempo-files could replace this later.
*/
export const kempoProfileAvatar = pgTable('kempoProfileAvatar', {
  personId: text('personId').primaryKey(),
  contentType: text('contentType').notNull(),               // image/png | image/jpeg | image/webp
  bytes: text('bytes').notNull(),                           // base64
  version: integer('version').notNull().default(1),
  updatedAt: timestamp('updatedAt').notNull(),
});
