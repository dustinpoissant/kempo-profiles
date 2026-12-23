# Profiles

kempo-profiles gives a kempo site **people**: a unique username, a display name, a picture, a bio, public profile pages, and one place the other extensions ask "who is this?". This page is the reference for the profiles part: usernames, display names, pictures, privacy, guests, the people resolver, the HTTP routes, the browser SDK, the components, the admin screen, permissions, settings and hooks. Friends and blocks are in [friends.md](friends.md), profile groups in [profile-groups.md](profile-groups.md), and how another extension uses all of it in [integration.md](integration.md).

A word that appears throughout: kempo has its own **user groups**, which hold permissions. This extension also has **profile groups**, which are communities of people. They are different things; the profiles part touches only the first kind (its four permission groups, below).

Requires kempo 4.19.0 or later (guests on the realtime socket, `guestPublicId`).

## People and ids

A **person** is a signed-in user, whose id is `user.id`, or a guest, whose id is `guestPublicId(token)`: `guest:` and a hash. Every table that holds a person holds that one string. A guest's own token never appears in a card, a payload, a roster or a log; it is kept on the server only, so a guest's display name can follow them to their account.

A person's **profile** is a row in `kempoProfile`. It is made the first time anything asks about the person (`getPeople`, `ensureProfile`, a profile page), so a site that installs this extension late has nothing to migrate.

## The identity card

A card is what any screen needs to draw a person, and nothing more:

```js
{
  id: '7e96358350db34da61dc6abd20e52b07',
  kind: 'user',                                   // 'user' | 'guest'
  username: 'sam_42',                             // null for a guest
  displayName: 'Sam',
  avatarUrl: '/profile/api/avatars/7e96...?v=3',  // always present
  profileUrl: '/profile/u/sam_42',                // null when there is no page the viewer may open
}
```

- `displayName` is the profile's display name, then (users) the account name, then (guests) `Guest` and the last four characters of the id in capitals (`Guest 1A2B`). A guest's own name is shown only while the `guest_display_names` setting is on.
- `profileUrl` is `null` for a guest, for a person whose profile the viewer may not open (private, friends only, or the viewer lacks `profile:view`), and for a placeholder.
- A **placeholder** (`displayName: 'Someone'`, no username, no link, the plain generated picture at `/profile/api/avatars/someone`) stands in for an id nobody knows, and for a person who has blocked the viewer or been blocked by them.
- A card never holds an email, a bio, a visibility choice or friends.

A card is always resolvable for any caller. Games and chat need to say who is in them, so what visibility hides is the profile page, the bio, the friends list and search, not the card.

## Usernames

- Letters, numbers and underscores. Never starting or ending with an underscore, never two in a row. Length `username_min_length` to `username_max_length` (3 to 20).
- Compared and kept unique in lower case, shown in the case the person typed (`Sam_42` and `sam_42` are one username).
- Names in `reserved_usernames` are refused, whole word, in any case. `admins` is allowed when `admin` is reserved. A name that is `user` and digits is how automatic names look and is never reserved, whatever the list says.
- A person who has never chosen one has an **automatic** username, `user` and six random digits (more digits in the rare case of repeated clashes). It is made with the profile and can always be replaced.
- A person's first real choice replaces the automatic name and is not held up by the cooldown. After that, a change waits `username_change_cooldown_days` (30; 0 for no wait). Changing only the capitals of your own name is not a rename: no cooldown, no hold.
- A rename puts the old username on **hold** for `username_hold_days` (90; 0 for no hold). Nobody else can take it until the hold ends; the person who let it go may take it back. Deleting an account holds the username it chose the same way. An automatic name is never held.
- Two people asking for the same name at once: the database's unique index lets one in and the other is told 409. The hold is checked after the name is taken, inside the same transaction, so a name let go of a moment ago cannot be taken before its hold is written.
- An administrator may force a rename (no cooldown; the old name is held against its old owner as well) and release a name (see [Admin](#admin)).

## Display name and bio

Both are optional. `null` or an empty string clears one: the display name falls back to the account name, and the bio is emptied.

| Field | Rule |
|---|---|
| Display name | Whitespace collapsed and trimmed. Up to `display_name_max_length` (30) characters, counted as characters (an emoji is one). No control or invisible formatting characters. A newline becomes a space. |
| Bio | Trimmed, `\r\n` becomes `\n`. Up to `bio_max_length` (300) characters. Line breaks allowed, other control characters not. |

Text is stored as typed and is escaped when drawn: the components render it as text, never as HTML.

## Visibility, discoverability and contact policy

Each is a person's own choice, or `null` meaning "what the site decided".

| Field | Values | Site default setting | Used by |
|---|---|---|---|
| `visibility` | `public`, `friends`, `private` | `default_visibility` (`public`) | Who can open the profile page and read the bio |
| `discoverable` | `true`, `false` | `discoverable_by_default` (`false`) | Whether search finds the person |
| `contactPolicy` | `everyone`, `friends`, `nobody` | `contact_policy_default` (`everyone`) | `canContact` in the friends part, which chat and games ask before starting something |

- `public` means anyone who holds `profile:view`, guests included where the site gives `system:Guests` that permission (it does by default). `friends` needs an accepted friendship (the friends part). `private` is the owner only.
- A profile that the viewer may not open is a 404 whatever the reason, and the answer is the same as for no such person. A person who has blocked the viewer, or been blocked by them, is a 404 too.
- Search never reveals a person who did not choose to be found. An exact username lookup does find them: that is how a friend request by username and an `@mention` work.

## Pictures

An **avatar provider** turns the data a person saved into an image. The picture of any person is always at one stable address, `/profile/api/avatars/<person id>`; `?v=` is only a cache-buster that goes up when the picture or the name it is drawn from changes.

Built in:

| Provider | What it is |
|---|---|
| `generated` | The default. A deterministic SVG: the first letter or digit of the name on a colour taken from the id. Nothing stored. |
| `upload` | A picture the person uploaded. The browser crops it square and shrinks it (`<k-image-crop>`); the server then checks it. Stored in `kempoProfileAvatar` as base64 text, because drizzle has no bytea type and the two Postgres drivers kempo runs on treat custom ones differently. At most `avatar_max_bytes` (200 KB) per picture, so the extra third is small. [kempo-files](https://github.com/dustinpoissant/kempo-files) could replace this storage later. |

How an upload is checked, whatever the request claims: the first bytes decide the type, and only PNG, JPEG and WebP are accepted (never SVG, which can carry script). Over the size limit is a 413, a wrong type or bad base64 is a 400.

Other extensions register providers in their own `kempo-config.json`; see [integration.md](integration.md#add-an-avatar-provider). The provider id is `<extension>:<name>`. Disabling the extension removes its providers, and the people who chose one fall back to the generated picture.

The picture address answers with `Cache-Control: public, max-age=86400` and an `ETag` (and 304 to a matching `If-None-Match`). It answers 200 with a picture for an id nobody has, so the address never says whether someone exists. If a provider is gone, throws, or answers nonsense, the generated picture is sent and the cause goes to the log, not to the browser. A redirect from a provider is followed only to a path on the site (`/x`, not `//x`) or an `http` or `https` address. SVG is sent with a `Content-Security-Policy` that forbids script, and every picture with `X-Content-Type-Options: nosniff`.

There is no avatar editor in this extension. A later extension will register a provider that has one.

## Guests

A guest (a visitor who has not logged in) has a profile row only if they chose a display name. They have no username, picture, bio, friends, blocks or profile groups: those routes answer 403 with a message telling them to sign in.

- Choosing a name needs no permission (`system:Guests` holds none by default) but is behind the `guest_display_names` setting (on by default). Turning it off stops guests naming themselves and hides names they had chosen (their cards show `Guest 1A2B` again); turning it on brings them back.
- A **restricted** guest does nothing.
- When a guest logs in or registers, their name moves to the account (`guest:merged`), unless the account already has a display name of its own, which wins. An account with no profile yet gets one, with its automatic username. The guest's row is removed.
- When an idle guest is deleted, their row goes (`guest:expired`).
- The guest's session token is stored beside the row, never returned.

## Permissions

Declared in `kempo-config.json`. Every route and the SDK entries that depend on who is asking check them; a page being hidden is never the only protection.

| Permission | Allows |
|---|---|
| `kempo-profiles:profile:view` | Open other people's profile pages and read their profiles (each profile's visibility still applies) |
| `kempo-profiles:profile:edit` | Edit your own display name, bio, picture and privacy choices |
| `kempo-profiles:username:set` | Choose or change your own username |
| `kempo-profiles:people:search` | Search for people (only those who chose to be found) |
| `kempo-profiles:friends:request`, `friends:manage`, `blocks:manage` | The friends part, see [friends.md](friends.md) |
| `kempo-profiles:profile-groups:*` | The profile groups part, see [profile-groups.md](profile-groups.md) |
| `kempo-profiles:admin:view` | See the People screen in the admin |
| `kempo-profiles:admin:profiles:edit` | Force a rename, clear a display name, bio or picture, release a username |

A user holds what their kempo user groups give them (members of `system:Administrators` hold everything). A guest holds what `system:Guests` holds, and a restricted guest holds nothing.

The extension ships four real kempo **user groups** (permission groups):

| Group | Holds |
|---|---|
| `kempo-profiles:Members` | `profile:view`, `profile:edit`, `username:set`, `people:search`, `friends:request`, `friends:manage`, `blocks:manage`, `profile-groups:view`, `profile-groups:join` |
| `kempo-profiles:Group Creators` | `profile-groups:create`, `:edit`, `:members:manage`, `:delete` |
| `kempo-profiles:Moderators` | `admin:view`, `admin:profiles:edit`, `profile-groups:admin` |
| `kempo-profiles:Administrators` | Every permission above |

**First install only** (never on an update, and never giving back what a site took away): every permission of `Members` is given to `system:Users`, and `profile:view` to `system:Guests`, because public profiles are meant to be public. `Group Creators` is given to nobody; add `system:Users` to it to let everyone create profile groups. The install records that it happened by writing the `kempo-profiles:admin:view` permission last: if a first install stopped half way, the next one finishes it.

## Settings

Read on every use, so a change in the admin takes effect without a restart. An update never overwrites one a site changed. The profiles part uses these (the friends and profile groups settings are in their pages):

| Setting | Default | Meaning |
|---|---|---|
| `guest_display_names` | `true` | Guests may choose a display name; it moves to their account if they log in |
| `default_visibility` | `public` | Who can open a profile when its owner has not chosen: `public`, `friends`, `private` |
| `discoverable_by_default` | `false` | Whether search finds people who have not chosen |
| `contact_policy_default` | `everyone` | Who may start a conversation or game with someone who has not chosen: `everyone`, `friends`, `nobody` |
| `friends_enabled` | `true` | Friend requests, friends and blocks (read by `/me` and the friend count) |
| `profile_groups_enabled` | `true` | Profile groups (read by `/me`) |
| `username_min_length` | `3` | The shortest username |
| `username_max_length` | `20` | The longest username |
| `username_change_cooldown_days` | `30` | Days between username changes. 0 is no wait |
| `username_hold_days` | `90` | Days a username nobody uses any more stays unavailable. 0 releases it at once |
| `reserved_usernames` | `["admin","administrator","root","system","support","help","moderator","mod","staff","kempo","profile","profiles","u","api","me","you","guest","user","null","undefined"]` | Usernames nobody may choose (json list, lower case) |
| `display_name_max_length` | `30` | The longest display name |
| `bio_max_length` | `300` | The longest bio |
| `avatar_max_bytes` | `204800` | The largest uploaded picture, after the browser has cropped and shrunk it |
| `search_results_max` | `20` | The most people one search returns |
| `search_per_minute` | `30` | Searches one person may make a minute. 0 is unlimited |
| `search_hook_per_minute` | `120` | Searches for people one person may make a minute through kempo-search (see [kempo-search](integration.md#kempo-search)). Separate from `search_per_minute` because kempo-search's search box asks as someone types, so a few seconds of typing would use up 30. 0 is unlimited |

## Server SDK

`import { getPeople } from 'kempo-profiles/sdk'`. Every function returns `[error, data]`, where `error` is `null` or `{ code, msg }`. Codes: 400 bad input, 403 not allowed, 404 not found (also for what the caller may not know exists), 409 conflict, 413 too large, 429 limits.

The data operations (`updateProfile`, `setUsername`, `setAvatar`, `clearAvatar`) take a `personId` and do not check a permission: the routes check `profile:edit` and `username:set`, and server-side code that calls them has decided it is allowed. The functions where *who is asking* changes the answer take a `viewer` and check what they may see; the admin functions take an `actor` and check their permission.

Options named `restricted` say the viewer is a restricted guest (the HTTP layer passes the request's flag). `viewer` is a person id, or `null` for a visitor who has not got a guest (treated as a guest).

| Function | Returns |
|---|---|
| `getPeople(ids, { viewer?, restricted? })` | Cards in the order of `ids`, one per id, duplicates included. Up to 1000 ids (400 beyond). An unknown or non-text id is a placeholder. Users with no profile get one on the way. With a `viewer`, anyone blocked from or by them is a placeholder, and `profileUrl` is `null` where they may not open the page. Without one, a card is the plain card and `profileUrl` is set only for `public` profiles |
| `ensureProfile(personId, { guestSessionId? })` | The profile row, made if missing (404 for no such user; for a guest `guestSessionId` is needed to make one and must be that guest's own token, else 400/404). The row never has the token |
| `getProfile(personId, { viewer, restricted? })` | `{ ...card, bio, visibility, discoverable, contactPolicy, friendCount?, you }`, the effective choices. `viewer` must be given (400 if the key is missing). 403 if the viewer lacks `profile:view` (except for their own), 404 when they may not see it (private, friends only, blocked either way, no such person, a guest). `friendCount` appears when the friends part is installed and `friends_enabled` is on |
| `getOwnProfile({ personId, guestSessionId?, restricted? })` | A person's own profile for an editor: the card, the effective choices, `chosen` (the raw choices, `null` meaning the site's), `displayNameChosen`, `accountName`, `avatarProvider`, `usernameChangeableAt` (a date or `null`), `you: true`. For a guest: the card, `displayNameChosen`, `canChooseName` |
| `findByUsername(username, { viewer?, restricted? })` | One card. Any case, a leading `@` is fine. 404 for no one and for someone blocked from or by the viewer (the same answer). With a `viewer` who lacks `profile:view`, 403 |
| `searchPeople({ query, viewer, restricted?, limit? })` | Cards. `viewer` is required and needs `people:search` (403). Query 2 to 50 characters (400). Matches the start of the username and of the shown name; only people who are discoverable and whose profile page the viewer may open (public ones, friends-only ones for a friend, none that are private, and none at all for a viewer without `profile:view`); never the viewer, never anyone blocked from or by them; at most `search_results_max`, or `limit` if smaller; the whole name first. The same people, by the same rules, are what [kempo-search](integration.md#kempo-search) finds 429 beyond `search_per_minute` a minute (counted in memory by each server process) |
| `updateProfile({ personId, guestSessionId?, displayName?, bio?, visibility?, discoverable?, contactPolicy? })` | The person's own profile (as `getOwnProfile`). A field left out is untouched; `null` puts one back to the site's choice. 400 for a bad value or nothing to change. A guest may send only `displayName` (403 for anything else, and 403 when `guest_display_names` is off) |
| `setUsername({ personId, username })` | `{ username, changed }`. 400 breaks a rule or reserved, 403 guest, 404 no such user, 409 taken or held, 429 inside the cooldown |
| `validateUsername(username)` | `{ username, usernameLower }` or 400. Format and reserved words only; nothing is read about people, so a form can use it as you type |
| `checkUsername({ personId, username })` | `{ available, reason, username }` including taken and held. Never an error for a bad name: `available: false` and a `reason` |
| `setAvatar({ personId, provider, data })` | `{ provider, version }`. `upload`: `data` is base64 text, a `data:` URL, or `{ image }`. `generated` clears. Another provider: its own `data`, checked by its `validate`, at most 20 KB as JSON. 400 unknown provider or bad picture, 403 guest, 413 too large |
| `clearAvatar({ personId })` | `{ provider: 'generated', version }` |
| `listAvatarProviders()` | `[{ id, label, builtIn }]`: the two built in, then other extensions' |
| `adminListProfiles({ actor, query?, limit?, offset? })` | `{ total, profiles }`, needs `admin:view`. Up to 500 per call; matches username, display name, account name or an exact id. No emails, no bios (only `hasBio`) |
| `adminUpdateProfile({ actor, personId, username?, displayName?, bio?, clearAvatar? })` | `{ id, username, displayName, hasBio, avatarProvider }`, needs `admin:profiles:edit` (403). A forced username ignores the cooldown and is held against its old owner too. `displayName` and `bio` accept `null` to clear. Works on a guest's display name |
| `releaseUsername({ actor, username })` | `{ released, personId }`, needs `admin:profiles:edit`. A name in use goes back to an automatic name for its owner and is free at once; a held name's hold is removed. 404 if it is neither |

## HTTP routes

All under `/profile/api`. Bodies are JSON. Errors are `{ "error": "message" }` with the status of the SDK's error. A route with no session and no guest answers 401, except `GET /me` and `GET /avatars/:personId`.

| Route | Needs | Answers |
|---|---|---|
| `GET /me` | nothing | Always 200: `{ signedIn, guest, card, profile?, abilities, settings }`. `abilities` is a set of booleans (`viewProfiles`, `editProfile`, `setUsername`, `searchPeople`, `requestFriends`, `manageFriends`, `manageBlocks`, `viewProfileGroups`, `joinProfileGroups`, `createProfileGroups`, `administerProfiles`, `setDisplayName`). `settings` is `{ guestDisplayNames, friendsEnabled, profileGroupsEnabled, usernameRules: { minLength, maxLength, changeCooldownDays }, displayNameMaxLength, bioMaxLength, avatarMaxBytes, defaultVisibility }`. Nobody has every ability false and `card: null`. Never a token or an email |
| `PATCH /me` | `profile:edit`; a guest needs no permission but may send only `displayName`, and not when restricted | Your profile. Body: any of `displayName`, `bio`, `visibility`, `discoverable`, `contactPolicy` |
| `PUT /me/username` | account with `username:set` | Your profile. Body `{ username }` |
| `POST /me/username/check` | account with `username:set` | `{ available, reason, username }`. Body `{ username }`. Changes nothing |
| `PUT /me/avatar` | account with `profile:edit` | Your profile. Body `{ provider, data }`, or `{ image }` (base64 or data URL) meaning the `upload` provider. JSON because that is what kempo-server reads cleanly |
| `DELETE /me/avatar` | account with `profile:edit` | Your profile, back to the generated picture |
| `GET /avatar-providers` | someone asking | `{ providers: [{ id, label, builtIn }] }` |
| `GET /people?ids=a,b,c` | someone asking | `{ people: [card] }`. 1 to 100 ids (400 otherwise) |
| `GET /people/search?q=` | `people:search` | `{ people: [card] }` |
| `GET /people/by-username/:username` | `profile:view` | `{ person: card }` |
| `GET /profiles/:personId` | `profile:view` | `{ profile }` as `getProfile` |
| `GET /avatars/:personId` | nothing | The picture (or a 302 to it), see [Pictures](#pictures). The id may be percent-encoded (a guest id has a colon) |
| `GET /admin/profiles?q=&limit=&offset=` | `admin:view` | `{ total, profiles }` |
| `PATCH /admin/profiles/:personId` | `admin:profiles:edit` | As `adminUpdateProfile`. Body any of `username`, `displayName`, `bio`, `clearAvatar` |
| `POST /admin/usernames/release` | `admin:profiles:edit` | As `releaseUsername`. Body `{ username }` |

## Browser SDK

`import { ... } from '/profile/sdk.js'`. The same names as the server SDK where there is one, every call resolving to `[error, data]` (`error` is `{ code, msg }`; `code` 0 means the network failed). The friends and profile groups parts add to it from `/profile/friends-sdk.js` and `/profile/profile-groups-sdk.js`, which import `request`, `json` and `enc` from here.

| Export | Does |
|---|---|
| `whoAmI()` | `GET /me` |
| `updateProfile(changes)` | `PATCH /me`; resolves with your profile |
| `setUsername(username)`, `checkUsername(username)` | The two username routes |
| `setAvatar(image, provider = 'upload')` | `image` is a Blob or File (cropped square and small) or base64 text; resolves with your profile |
| `chooseAvatar(provider, data)` | Choose another extension's provider |
| `clearAvatar()`, `listAvatarProviders()` | `listAvatarProviders` resolves with the list itself |
| `avatarUrl(id)` | The address of anyone's picture. Pure, no request |
| `getPeople(ids)` | Cards in order |
| `getPerson(id)` | One card. Every call in the same 10 ms is sent as one request, and an answer is remembered for the page's life |
| `forgetPerson(id?)` | Drops what `getPerson` remembered (all of it with no id). Call it after changing your own profile |
| `getProfile(personId)`, `findByUsername(username)`, `searchPeople(query)` | Resolve with the profile, a card, and a list of cards |
| `adminListProfiles({ query, limit, offset })`, `adminUpdateProfile(personId, changes)`, `adminReleaseUsername(username)` | The admin routes |
| `request(path, options)`, `json(method, body)`, `enc`, `BASE` | The plumbing the other parts reuse |

## Pages and components

| Address | What |
|---|---|
| `/profile/` | Edit your profile: display name and bio (one Save button), username (checked as you type, own button), picture (crop, then Save picture), and privacy (each choice saves itself). A guest sees only the display name, while the site allows it, and links to log in or register |
| `/profile/u/<username>` | A person's page: picture, display name, `@username`, bio, the friend count when there is one. 404 text for a page the viewer may not see |

Components, each a custom element that other extensions' pages can use:

| Element (file) | Use |
|---|---|
| `<k-avatar>` (`/profile/components/ProfileAvatar.js`) | A round picture. Attributes: `person-id`, `src` (a card's `avatarUrl`, which carries the cache-buster), `name` (alt text), `size` (pixels, default 40) |
| `<k-profile-card>` (`/profile/components/ProfileCard.js`) | A person on a line: picture, name (a link when `profileUrl` is set), `@username`. Attributes `person-id`, `size`, `hide-username`; property `.card` (set it to skip the request); slots `actions` (end of the line) and the default slot (under the name); event `profile-card-loaded` ({ card }). Many cards on a page are fetched as one request |
| `<k-profile-editor>` (`ProfileEditor.js`) | The editor behind `/profile/`; fires `profile-saved` ({ profile }) |
| `<k-profile-view>` (`ProfileView.js`) | The profile page. Attribute `username` (read from the address when absent); sets `person-id` and the `.profile` property when loaded; event `profile-view-loaded`; slots `actions` and `extra` |

Locations on the profile page that other extensions fill with a `*.global.html` file (the contributed element names its own slot with `slot="actions"` or `slot="extra"`):

| Location | Where | What belongs in it |
|---|---|---|
| `profile-view-scripts` | In the page, outside the profile view | The `<script type="module">` that defines your element |
| `profile-view-actions` | Inside `<k-profile-view>`, the buttons beside the person | `Add friend`, `Block`, `Message` |
| `profile-view-extra` | Inside `<k-profile-view>`, below the bio | More about the person |

This extension ships no user picker. An extension that needs one (chat) builds it from `searchPeople`, `findByUsername` and the friends list, and draws people with `<k-profile-card>`.

## Admin

**People** (`/admin/extension/kempo-profiles/profiles/`, nav group Profiles): a table of everyone with a profile, a search box (username, display name, account name), and a dialog per row to change the display name, force a username, clear the bio, remove the picture or release the username. Needs `admin:view` to see it and `admin:profiles:edit` to change anything. Emails are never shown. A profile exists only once someone has been shown, so an account never seen is not listed yet.

## Hooks

Consumed (declared in `kempo-config.json`):

| Event | What it does |
|---|---|
| `guest:merged` | Moves the guest's display name to the account (unless it has its own), makes the account's profile if it has none, removes the guest's row. Writes through the merge's transaction; returns `{ moved, personId }` |
| `guest:expired` | Removes the guest's row, inside the deleting transaction |
| `user:deleted` | Removes the profile and picture, holds the username if the person chose it, then fires `profiles:deleted` |
| `profiles:deleted` | Calls `onPersonDeleted(personId)` from the friends and profile groups SDK files, for those that export it, so each part removes its rows for the person. A failure in one is logged and the other still runs |

Fired, with `triggerHook`; a handler's failure never breaks the action:

| Event | Data |
|---|---|
| `profiles:created` | `{ personId, kind }` |
| `profiles:updated` | `{ personId, changed: [...], actor? }`, `changed` holding any of `displayName`, `bio`, `visibility`, `discoverable`, `contactPolicy`, `avatar`, `username` |
| `profiles:username_changed` | `{ personId, from, to, actor }` (`actor` is `null` unless an administrator did it) |
| `profiles:deleted` | `{ personId }`. Any extension that keeps something about a person removes it here |

Guard hooks (throw `{ code, msg }` to refuse; `{ bail: true }`): `profiles:before_contact` belongs to the friends part (`canContact`), `profile-groups:before_join` to the profile groups part.

## Tables

| Table | Holds |
|---|---|
| `kempoProfile` | `id` (the person), `kind`, `username`, `usernameLower` (unique; null for guests), `displayName`, `bio`, `avatar` (`{ provider, data }`), `avatarVersion`, `visibility`, `discoverable`, `contactPolicy` (null: the site's choice), `guestSessionId` (the guest's token, server only, indexed), `usernameChangedAt`, `createdAt`, `updatedAt` |
| `kempoProfileUsernameHold` | `usernameLower`, `releasedBy` (null: nobody may take it back), `releasedAt`, `holdUntil` |
| `kempoProfileAvatar` | `personId`, `contentType`, `bytes` (base64), `version`, `updatedAt` |

kempo creates tables from the column definitions and does not read indexes, so `install.js` creates them: the unique index on `usernameLower` (what makes a username unique), one on `guestSessionId`, and one on `usernameLower` for prefix search. It checks before creating, so it is safe to run on every install and update.
