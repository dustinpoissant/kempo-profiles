# kempo-profiles: the plan

This is the single source of truth for building the extension. Read all of it before writing code. If something here is wrong or missing, fix the plan in the same change and say so in your report.

## What it is

A kempo (CMS) extension that gives a site **people**: a unique **username**, a **display name**, a **profile image** (avatar), public **profile pages**, **friends** (requests and blocks) and **profile groups**. It also gives the other extensions (kempo-chat, kempo-game, later others) one place to ask "who is this person, and may I reach them?".

It is built in three parts, which touch different files so they can be built apart:

| Part | What | Owns |
|---|---|---|
| **A. Profiles** | username, display name, bio, avatar (+ avatar providers), visibility, the people resolver, guest display names, profile pages, admin screen | `server/utils/profiles/`, `server/sdk/profiles.js`, `server/db/schema/profiles.js`, `server/install/profiles.js`, `server/install/defaults.js`, `hooks/`, `public/sdk.js`, `public/api/{me,people,profiles,avatars,avatar-providers,admin}/`, `public/index.page.html`, `public/u/`, `public/components/Profile*.js` (`ProfileAvatar.js` defines `<k-avatar>`, `ProfileCard.js` defines `<k-profile-card>`), `admin/profiles/`, `admin/nav-profiles.global.html`, `docs/profiles.md`, `docs/integration.md`, `tests/helpers/harness.js`, `tests/profiles-*` |
| **B. Friends** | friend requests, friends, blocks, `canContact`, notifications | `server/utils/friends/`, `server/sdk/friends.js`, `server/db/schema/friends.js`, `server/install/friends.js`, `public/api/friends/`, `public/api/blocks/`, `public/friends/`, `public/components/Friend*.js`, `docs/friends.md`, `tests/friends-*` |
| **C. Profile groups** | communities of people with roles, join policies, invitations | `server/utils/profile-groups/`, `server/sdk/profile-groups.js`, `server/db/schema/profile-groups.js`, `server/install/profile-groups.js`, `public/api/profile-groups/`, `public/groups/`, `public/components/ProfileGroup*.js`, `admin/profile-groups/`, `docs/profile-groups.md`, `tests/profile-groups-*` |

`kempo-config.json` (permissions, permission groups, settings, hooks) is already written and shared. Do not rewrite it. If you truly need another permission or setting, append it with a small targeted edit and list it in your report. Do not edit `README.md` (the maintainer assembles it from `docs/`), `package.json` (ask in your report), or another part's files.

## Vocabulary: two different things are called groups

| | Kempo's own **user groups** | This extension's **profile groups** |
|---|---|---|
| What | Hold **permissions**. Members get what the group grants | A **community of people** (like a Facebook group): a page, members, roles, join rules |
| Code | `group`, `userGroup`, `groupPermission`, `system:Users` | **`profileGroup`**, `kempoProfileGroup*`, `profile-groups` |
| Permissions | | `kempo-profiles:profile-groups:*` |
| Routes | | `/profile/api/profile-groups`, `/profile/groups/<slug>` |

Rules, with no exceptions:
- In code, tables, columns, files, permission names, hooks and routes it is **`profile group`** / `profileGroup` / `profile-groups`. Never a bare `group` or `groups` for this feature, anywhere a reader could confuse it with kempo's groups. (`public/groups/` is the URL folder shown to people as "Groups"; it is the one allowed exception, and every file in it says `profileGroup` inside.)
- People see the word "Groups" in the interface. Docs and code comments say "profile group" and, the first time on a page, say they are not kempo user groups.
- The real kempo (permission) groups this extension ships are named `kempo-profiles:Members`, `:Group Creators`, `:Moderators`, `:Administrators` (see Permissions).

## Principles

- **A kempo extension, no core changes.** Follow `kempo/docs/extensions/creating-extensions.md`. Read `kempo-chat` (closest in shape: HTTP layer, jobs, hooks, notifications, guests) and `kempo-game` (guest handling, public ids, the guest merge/expire hooks, the `gate.js` identity pattern, the test harness) as the reference implementations, and copy their patterns.
- **Kempo version:** needs kempo >= 4.19.0 (guests on the realtime socket, `guestPublicId`).
- **Identity.** A *person* is a signed-in user (`user.id`) or a guest (`guestPublicId(token)`, `guest:` + hash; the guest's own token never leaves the server, never appears in a payload, a roster or a log). Every table that holds a person stores that one string. Use the `gate.js` pattern from kempo-game for HTTP: `requireSession` returns `{ token, user: { id, name, guest }, guestSessionId, restricted }`.
- **Guests** have a profile row (display name only, if the setting allows) but **no username, no friends, no profile groups, no blocks** (those routes answer 403 with a message that says to sign in). Their display name moves to the account on login (`guest:merged`) and goes when an idle guest is deleted (`guest:expired`), exactly as kempo-game's nicknames did. A restricted guest does nothing.
- **Idempotent installs.** `install.js` runs on install and every update; it must be safe to run any number of times. Never overwrite a setting or permission a site owner changed.
- **UI follows the kempo-ui conventions.** Invoke the `kempo-ui-conventions` skill before writing a page or component. In short: use kempo-ui components, `<k-icon>` for icons, kempo-css classes and **no custom CSS**, hints between a label and its input, Toast for feedback, a single choice saves itself, a form has one Save button. Icons must exist in kempo's or kempo-ui's icon sets (a test in kempo-game checks this; copy it).
- **Errors** are `[error, data]` tuples from the SDK and `{ error }` JSON from routes with the status the tuple's code says: 400 bad input, 401 no session, 403 not allowed, 404 not found (also for things the caller may not know exist), 409 conflict, 429 limits.
- **Privacy by default.** Never return an email. Never confirm that an account exists to someone who cannot see it. Search finds only people who chose to be found. A blocked person cannot see, find, request or contact the person who blocked them.
- **Don't build the avatar editor, don't build chat.** Plan the seams (below) and leave them.

## The identity card and the resolver (the heart of part A)

Everything else asks for people through the SDK. A **card** is what any screen needs to draw a person:

```js
{ id, kind: 'user' | 'guest', username: 'sam_42' | null, displayName: 'Sam', avatarUrl: '/profile/api/avatars/<id>?v=3', profileUrl: '/profile/u/sam_42' | null }
```

- `displayName` falls back: the profile's display name, then (users) the account `name`, then (guests) `Guest ` + last four characters of the id.
- `profileUrl` is `null` for a guest, for someone whose profile the viewer may not open, and when the profile has no username (never happens for users once a profile exists).
- `avatarUrl` is a stable URL (see Avatars). Always present: the generated avatar is the default.
- A card never contains email, bio, visibility or friends.

### SDK contract (server side, `sdk.js`; every call returns `[error, data]`)

Part A (`server/sdk/profiles.js`):
- `getPeople(ids, { viewer? })` -> `[null, cards]` in the same order as `ids`; unknown ids get a placeholder card (`displayName: 'Someone'`). Creates missing profiles lazily (`ensureProfile`) so a site that installs the extension late works with no migration. Accepts user ids and guest public ids. If `viewer` is given and a block exists either way, the card is the placeholder.
- `ensureProfile(personId)` -> the profile row. For a user creates `username` = `user` + six random digits (retry with fresh digits on a clash, never fail), no display name (so the account name shows).
- `getProfile(personId, { viewer })` -> the full profile `{ ...card, bio, visibility, discoverable, contactPolicy, friendCount?, you: bool }`, honouring visibility, blocks and the viewer's permissions. 404 when the viewer may not see it.
- `findByUsername(username, { viewer })` -> card or 404.
- `searchPeople({ query, viewer, limit })` -> cards. Only discoverable people whose profile page the viewer may open (visibility hides search, as the section on visibility says), never the viewer's blockers, rate limited per viewer (`search_per_minute`), at most `search_results_max`. Matches username prefix and display name prefix.
- `updateProfile({ personId, displayName, bio, visibility, discoverable, contactPolicy })`, `setUsername({ personId, username })` (validation, reserved words, hold, cooldown, uniqueness case-insensitively; returns 409 with a clear message), `setAvatar({ personId, provider, data })`, `clearAvatar`.
- `validateUsername(username)` -> `[error, normalised]` (pure, so a form can check as you type; also exposed over HTTP).
- `listAvatarProviders()`.
- Admin (`admin:profiles:edit`): `adminUpdateProfile`, `releaseUsername`.

Part B (`server/sdk/friends.js`): `requestFriend`, `respondToFriendRequest`, `cancelFriendRequest`, `removeFriend`, `listFriends({ userId, status, limit, offset })` (cards), `areFriends(a, b)`, `friendCount(userId)` (`[null, number]`, read by profiles for `friendCount`), `block`, `unblock`, `listBlocks`, `isBlocked(a, b)` (true if **either** blocked the other), and:
- `canContact({ from, to, kind })` -> `[null, { allowed: bool, reason?: 'blocked'|'policy'|'guest'|'vetoed' }]`. `kind` is a free string chosen by the caller (`'message'`, `'game'`, `'friend-request'`, `'profile-group-invite'`). Order: guests may be contacted only if the policy is `everyone` and they are not blocked; a block either way denies; then the target's `contactPolicy` (their choice, else `contact_policy_default`): `everyone`, `friends` (must be accepted friends), `nobody`. Then fires the guard hook `profiles:before_contact` (see Hooks) so a site-specific extension can veto.

Part C (`server/sdk/profile-groups.js`): `createProfileGroup`, `getProfileGroup`, `listProfileGroups({ viewer, query, limit, offset })`, `listMyProfileGroups(userId)`, `updateProfileGroup`, `deleteProfileGroup`, `transferProfileGroup`, `joinProfileGroup`, `requestToJoinProfileGroup`, `inviteToProfileGroup`, `respondToProfileGroupInvite`, `respondToProfileGroupRequest`, `removeFromProfileGroup`, `banFromProfileGroup`, `unbanFromProfileGroup`, `setProfileGroupRole`, `leaveProfileGroup`, `listProfileGroupMembers`, `isProfileGroupMember(groupId, userId)`, `getProfileGroupRole(groupId, userId)`. Cards for people come from `getPeople`.

All three parts also export a **browser SDK**: `public/sdk.js` (served at `/profile/sdk.js`, written by A, which B and C extend only through their own file: `public/friends-sdk.js` and `public/profile-groups-sdk.js`), mirroring the server names, returning `[error, data]`.

## Part A: profiles

### Tables (`server/db/schema/profiles.js`)

- `kempoProfile`: `id` text pk (a person id), `kind` ('user'|'guest'), `username` text null (display case), `usernameLower` text null **unique** (null allowed many times), `displayName` text null, `bio` text null, `avatar` jsonb null (`{ provider, data }`), `avatarVersion` int default 0, `visibility` text null (null = site default), `discoverable` boolean null (null = site default), `contactPolicy` text null (null = site default), `guestSessionId` text null (the guest's token, server only, indexed), `usernameChangedAt` timestamp null, `createdAt`, `updatedAt`.
- `kempoProfileUsernameHold`: `usernameLower` pk, `releasedBy` text null, `releasedAt`, `holdUntil`. A username someone gave up (rename, release, account deleted) cannot be taken by anyone else until `holdUntil`; its previous owner may take it back.
- `kempoProfileAvatar`: `personId` pk, `contentType`, `bytes` (store the processed image; drizzle has no bytea, use a custom type or base64 text, and say which you chose in the docs), `version`, `updatedAt`. The built-in `upload` provider's storage. No dependency on kempo-files: the browser crops to a square and shrinks it (kempo-ui's `<k-image-crop>`), the server checks the magic bytes (png, jpeg, webp only), the size (`avatar_max_bytes`) and refuses anything else. Document that kempo-files could replace this later.

### Usernames

- Lower-case letters, digits and underscore, never starting or ending with `_`, no `__`, length `username_min_length`..`username_max_length`. Compared and stored unique in lower case; shown in the case the person typed.
- Refuse names in `reserved_usernames` (whole word, case-insensitive) **except** the automatic form `user` + digits.
- Refuse a name held by someone else (`kempoProfileUsernameHold`). Honour `username_change_cooldown_days` (a person's first real choice, replacing the automatic one, is not subject to the cooldown).
- A rename places the old name on hold. Deleting an account does the same.
- Anyone with `username:set` may change their own; `admin:profiles:edit` may force a rename and release a name.

### Avatars: planned for an extension that does not exist yet

An **avatar provider** turns a person's saved `avatar` data into an image. Providers:
- `generated` (built in, the default): a deterministic SVG from the person id (initial of the display name on a colour from the id hash). No storage.
- `upload` (built in): the processed image in `kempoProfileAvatar`.
- **Other extensions register providers** in their own `kempo-config.json`, read from the extension table the way kempo-game reads game types (so nothing loads at startup and disabling the extension removes its providers):

```json
"profiles": { "avatarProviders": [ { "name": "builder", "label": "Avatar builder", "module": "./avatar.js" } ] }
```

The module exports `resolve({ personId, data }) -> { svg } | { redirect } | { image, contentType }` and optionally `validate(data) -> [error, data]`. The provider id is `<extension>:<name>`. Treat `module` paths exactly as kempo-game does (inside the package, `./`, loaded once and cached).
- One stable URL serves everyone's avatar: `GET /profile/api/avatars/:personId` (`?v=` is only a cache-buster). It picks the provider, sends `Cache-Control: public, max-age=86400` with an ETag, and falls back to `generated` if a provider is gone or throws. It never reveals more than the image.
- Do **not** build an avatar editor or any provider besides the two built-ins. Document the provider contract in `docs/integration.md` with a worked example.

### Visibility, discoverability, contact policy

- `visibility`: `public` (anyone holding `profile:view`, guests included if the site grants it), `friends`, `private`. A profile page of a person who blocked the viewer is a 404. The site default is the `default_visibility` setting.
- A **card** (name, username, avatar) is always resolvable by the server for any caller, because games and chat need it to function; what visibility hides is the profile **page**, the **bio**, the friends list and search.
- `discoverable` gates search. `contactPolicy` is read by `canContact` (part B).

### HTTP (`/profile/api/...`) and pages

- `GET /me` (always 200: `{ signedIn, guest, card, profile?, abilities, settings: { guestDisplayNames, friendsEnabled, profileGroupsEnabled, usernameRules } }`; never a token), `PATCH /me` (display name, bio, visibility, discoverable, contactPolicy; a guest may only set `displayName`, and only when `guest_display_names` is on), `PUT /me/username`, `POST /me/username/check`, `PUT /me/avatar` (multipart or base64 JSON; whichever kempo-server handles cleanly), `DELETE /me/avatar`, `GET /avatar-providers`.
- `GET /people?ids=` (cards), `GET /people/search?q=`, `GET /people/by-username/:username`, `GET /profiles/:personId`.
- `GET /avatars/:personId`.
- Pages (public scope `profile`): `/profile/` (edit my profile: display name, username, avatar upload with crop, bio, visibility, discoverability, contact policy; for a guest only the display name, plus a note and links to log in or register), `/profile/u/[username]` (the public profile page: avatar, display name, `@username`, bio; Add friend / Block buttons appear when part B is present and the viewer is a signed-in user), a `<k-profile-card>` component and a `<k-avatar>` component other extensions' pages can use.
- Admin: `admin/profiles/index.page.html`, a kempo-ui table of profiles (search, edit username/display name, clear bio/avatar, release a username), gated by `admin:view` / `admin:profiles:edit`, with its own `admin/nav-profiles.global.html`. Copy the pattern from kempo-game's admin.

### Defaults (`server/install/defaults.js`, part A)

On the **first** install only (record that it happened, as kempo-chat does): grant the `Members` permissions to `system:Users`, and `profile:view` to `system:Guests` (public profiles are meant to be public). Group creation (`Group Creators`) is **not** granted to anyone. Never repeat on update.

### Guest hooks (`hooks/guest-merged.js`, `hooks/guest-expired.js`)

Follow kempo-game's hooks exactly: write through `tx`, handle the account already having a profile (a guest's display name moves to the account only when the account has none), return nothing sensitive, and remove the guest's profile row and avatar on expiry. Also remove or hold a deleted account's profile: find kempo's account-deletion event in `kempo/docs` (search "delete") and register for it in `kempo-config.json`; if there is none, say so in the report.

## Part B: friends

### Tables (`server/db/schema/friends.js`)

- `kempoFriendship`: `id` pk, `userLow`, `userHigh` (the two user ids in sorted order, so a pair is one row), `status` ('pending'|'accepted'|'declined'), `requestedBy`, `createdAt`, `respondedAt`. Unique on (`userLow`,`userHigh`). Index each side. `declined` is how "declining is silent, and may be re-sent after a day" is remembered: the row is never shown to the person who declined and looks pending to the requester.
- `kempoBlock`: `id` pk, `blockerId`, `blockedId`, `createdAt`. Unique on (`blockerId`,`blockedId`).
- `kempoFriendRequestLog`: `id` pk, `senderId`, `createdAt`. One row per request sent, kept two days, so `friend_requests_per_day` is not escaped by cancelling and asking again.

### Rules

- Only signed-in users (guests: 403). Both users must exist. No requests to yourself. `friends_enabled` off makes every route 403 "Friends are turned off".
- `canContact` applies the target's `contactPolicy` to every `kind` **except `'friend-request'`** (a person who takes contact from friends only could otherwise never be asked to be one); blocks and the `profiles:before_contact` hook still apply to it. `isBlocked`, `areFriends` and `friendCount` read what is stored even when `friends_enabled` is off (only writes and routes are 403), so switching the feature off never lifts a block. `listFriends` `status` is `accepted` (default), `incoming` or `outgoing`; `relationOf({ userId, personId })` answers the profile page buttons.
- A request is refused when either has blocked the other (answer **404-like** to the blocked sender: "That person cannot be found", never "you are blocked"), when `friend_requests_per_day` or `max_friends` would be exceeded, when `canContact(kind:'friend-request')` denies, or when one already exists (409). A request to someone who already requested you **accepts** it.
- Accept, decline, cancel, remove. Declining is silent to the requester (they just see it never accepted); a declined request may be re-sent after a day.
- Blocking removes the friendship and any pending request between the two, and is one-directional in storage but two-directional in effect (`isBlocked` is true either way; `canContact` denies both ways; search, profile pages and cards hide each from the other). Unblocking does not restore the friendship.
- **Notifications** (kempo's notification system, read `kempo/docs/notifications.md` and `docs/extensions/sdk.md#notifications`): a friend request raises a notification to the recipient with Accept and Decline actions that call the API, `dedupeKey` per (sender, recipient), `owner: 'kempo-profiles'`; accepting tells the requester. Remove the notification when the request is answered or cancelled. Guard the call so a kempo without notifications still works.
- Friend lists page `/profile/friends/` with `k-tabs`: Friends, Requests (incoming and outgoing), Blocked. Use `<k-avatar>` and cards. Search to add a friend by exact username (not by browsing).

### Events (see Hooks): `friends:requested`, `friends:accepted`, `friends:removed`, `friends:blocked`, `friends:unblocked`.

## Part C: profile groups

### Tables (`server/db/schema/profile-groups.js`)

- `kempoProfileGroup`: `id` pk, `slug` text **unique** (lower-case, url-safe, derived from the name, editable by an owner, immutable once set to avoid broken links unless an owner renames it, with the old slug held), `name`, `description`, `visibility` ('public'|'private'|'secret'), `joinPolicy` ('open'|'request'|'invite'), `ownerId`, `createdAt`, `updatedAt`.
- `kempoProfileGroupMember`: `id` pk, `profileGroupId`, `userId`, `role` ('owner'|'moderator'|'member'), `status` ('member'|'invited'|'requested'|'banned'), `invitedBy`, `createdAt`, `updatedAt`. Unique on (`profileGroupId`,`userId`). Index `userId`.

### Rules

- **Site permissions** decide *whether a person may do a kind of thing at all*; the **role inside the profile group** decides *where*. An action needs both, except `profile-groups:admin` which overrides the role check:
  - create -> `profile-groups:create` (becomes `owner`; counts against `profile_groups_max_owned`).
  - view/discover -> `profile-groups:view`. `public`: listed and readable by anyone with `view`. `private`: listed and its name/description readable, but members and content only for members. `secret`: invisible (404) to non-members, including in search.
  - join / request / accept invitation / leave -> `profile-groups:join`. Join policy `open`: anyone may join; `request`: asks, an owner or moderator approves; `invite`: only by invitation. Respect `profile_groups_max_joined` and `profile_groups_max_members`.
  - edit settings -> `profile-groups:edit` AND role owner or moderator (moderators may edit name/description/visibility only if you decide; document the decision, default: owner only for visibility and join policy).
  - add / invite / remove / ban / unban / approve / deny / set role -> `profile-groups:members:manage` AND role owner or moderator; a moderator cannot act on the owner or another moderator; only the owner sets roles and transfers ownership.
  - delete -> `profile-groups:delete` AND owner.
- The owner cannot leave without transferring ownership or deleting the group.
- Invitations check `canContact({ kind: 'profile-group-invite' })` and the invitee's blocks. A banned person cannot join, request, or find a `secret` group. Invite by exact username or from the inviter's friends (via part B's SDK when present; part C must work without part B installed, test both).
- Guests: 403.
- **Notifications** for an invitation (Accept/Decline) and for a request (to owners and moderators), same style as part B.
- Pages: `/profile/groups/` (my groups, discover public groups with search, create), `/profile/groups/[slug]` (header, members with roles and avatars, join/leave/request buttons by state, and a manage section for those who may: edit, members table with remove/ban/role, pending requests, invitations). Admin: `admin/profile-groups/index.page.html`, a table of every profile group with delete and a member count, gated by `admin:view`/`profile-groups:admin`, with its own nav global file.

### Events: `profile-groups:created`, `:deleted`, `:member_joined`, `:member_left`, `:member_removed`, `:member_banned`, `:role_changed`, `:ownership_changed`, `:invited`, `:requested`. Guard: `profile-groups:before_join` (`{ profileGroupId, userId, stage }`, throw `{ code, msg }` to refuse).

## Permissions, permission groups, settings

Declared in `kempo-config.json` (already written; read it). Summary:

| Permission group (a real kempo user group) | Holds |
|---|---|
| `kempo-profiles:Members` | `profile:view`, `profile:edit`, `username:set`, `people:search`, `friends:request`, `friends:manage`, `blocks:manage`, `profile-groups:view`, `profile-groups:join` |
| `kempo-profiles:Group Creators` | `profile-groups:create`, `:edit`, `:members:manage`, `:delete` |
| `kempo-profiles:Moderators` | `admin:view`, `admin:profiles:edit`, `profile-groups:admin` |
| `kempo-profiles:Administrators` | everything |

Every route and SDK entry that needs a permission checks it (`requirePermission`-style, guest-aware like kempo-game's `gate.js`: a guest holds what `system:Guests` holds). Never rely on a page being hidden.

Settings are in `kempo-config.json` (22). Read them with kempo's `getSetting`, not by caching forever: a changed setting takes effect without a restart. A setting is never overwritten by an update.

## Hooks

**Consumed** (declared in `kempo-config.json`): `guest:merged`, `guest:expired`, and the account-deletion event if kempo has one.

**Fired** (fire with `triggerHook`, never let a handler's failure break the action, as kempo-game's `notify` does): `profiles:created`, `profiles:updated` (`{ personId, changed: [...] }`), `profiles:username_changed` (`{ personId, from, to }`), `friends:*`, `profile-groups:*` as above. **Guards** (throw `{ code, msg }` to refuse; use `{ bail: true }` as kempo-game's `guard` does): `profiles:before_contact` (`{ from, to, kind }`), `profile-groups:before_join`.

## Planning for kempo-chat and kempo-game (do not implement them)

Documented in `docs/integration.md`, with the exact calls:
- **Showing people:** every extension replaces reading `schema.user.name` with `getPeople`. kempo-chat's `namesOf` and kempo-game's `findNames` are the two first customers.
- **Reaching people:** chat calls `canContact({ from, to, kind: 'message' })` before starting a direct conversation, and games call it with `kind: 'game'` before an invitation. A "friends only" site, blocks and a person's own policy then work everywhere with no code in chat or games.
- **A picker:** kempo-chat builds its own user picker from `searchPeople`, `listFriends` and `findByUsername` (this extension ships **no** picker component, only the SDK and `<k-avatar>`/`<k-profile-card>`).
- **Chat rooms from profile groups:** `listProfileGroupMembers` and `isProfileGroupMember` are the seam: a later chat room can say "members of profile group X", and listen to `profile-groups:member_*` events to stay in step.
- **Mentions:** `findByUsername` resolves `@username`.
- **Realtime:** nothing here needs it. A later presence feature would use a channel declared by this extension; leave room, build nothing.

## What Part A decided and what Parts B and C may rely on

Built and tested in Part A (`docs/profiles.md` is the reference; this is what the other parts must know).

- **Seam to the friends part.** Profiles never import friends code statically. `server/utils/profiles/relations.js` dynamically imports `server/sdk/friends.js` and calls `isBlocked(a, b)`, `areFriends(a, b)` and `friendCount(userId)` (each `[error, value]`) **if they are exported**, and answers `false, false, null` when they are not. Part B must export those three with exactly those signatures. Tests stand in for it with `useRelations(provider)` (exported by the harness).
- **Cleaning up after a deleted account.** `hooks/user-deleted.js` (kempo's `user:deleted`) removes the profile and picture, holds the username, then fires `profiles:deleted { personId }`. kempo-config.json can name one file per event, so `hooks/profiles-deleted.js` (declared for it) calls `onPersonDeleted(personId)` from `server/sdk/friends.js` and `server/sdk/profile-groups.js` **if they export it**. Parts B and C: export `onPersonDeleted` and remove your rows for that person there. Do not declare a hook for the event yourselves.
- **Permission checks for viewers.** `server/utils/profiles/gate.js` (`requireSession`, `requirePermission`, `requireAccount(request, permission?)`, `requireAllowed`) and `permissions.js` (`holds({ id, restricted }, 'short:name')`) are the shared way to ask. Parts B and C should import them rather than copy them.
- **Search limit.** `search_per_minute` of 0 is unlimited (its description in kempo-config.json now says so).
- **First-install marker.** `defaults.js` writes the `kempo-profiles:admin:view` permission row last and treats its absence as "first install"; the `system:Users` grants include the friends and profile-groups permissions of `Members`.
- **Admin nav.** Part A's nav entry uses `group="Profiles"`; Part C's `admin/nav-profile-groups.global.html` should use the same group so the two form one menu.
- **Locations on the profile page** (for Part B's Add friend / Block buttons): `profile-view-scripts`, `profile-view-actions`, `profile-view-extra`. The contributed element sets `slot="actions"` or `slot="extra"` itself and finds the person with `closest('k-profile-view')` (`.personId`, `.profile`).
- **Harness API** is documented at the top of `tests/helpers/harness.js`.

## What Part C decided (profile groups)

Built and tested in Part C (`docs/profile-groups.md` is the reference).

- **A third table**, `kempoProfileGroupOldSlug`, holds the addresses a profile group left, so an old link still finds it and nobody else can take the address. `kempoProfileGroupMember` has an extra `joinedAt` column: it is what "longest-standing" means when ownership has to move.
- **`profile-groups:admin` stands in for `view`, `edit`, `members:manage` and `delete`** (not `create` or `join`) as well as overriding the role, so the Moderators user group can act everywhere. It never removes or bans an owner.
- **The SDK checks both the permission and the role.** Routes only say who is asking (guest 403, nobody 401). A profile group is named by its id or its address in every SDK function and route (`{ref}`), so a route cannot tell a secret profile group from a missing one before the SDK has checked the permission.
- **A site permission is checked before the profile group is looked up**, so a person without it is told 403 for every profile group alike. A person with it is told 404 for a secret one they are not in.
- **Settings**: moderators change name and description; address, visibility and join policy are the owner's. Inviting is the only way to "add" a person. Handing over counts against the new owner's `profile_groups_max_owned`.
- **Seams to Part B** (`server/utils/profile-groups/friends.js`, all dynamic, all optional): `canContact` with kind `profile-group-invite`, and `listFriends` for "invite a friend". Part B's `listFriends({ userId, status: 'accepted', limit, offset })` must answer a list of cards (a `{ friends }` or `{ people }` wrapper is tolerated).
- Two events beyond the plan: `profile-groups:updated` and `profile-groups:member_unbanned`.

## What the kempo-search integration decided

Built and tested after the three parts (`docs/integration.md#kempo-search` is the reference).

- **One more type, one more hook, one more setting.** `kempo-config.json` declares the search type `person` (`search_types`), the `search:query` hook (`hooks/search.js`) and `search_hook_per_minute` (120; 0 is unlimited), and suggests kempo-search in `suggestedPeers`. kempo-search is a devDependency only, for the tests. Only `hooks/search.js` mentions it, and loads its `scoreText` when it runs; `server/utils/profiles/search-hook.js` holds the rules and has a written-out `scoreText` for when it cannot be loaded.
- **One query for both searches.** `findFindable` in `people.js` is what `searchPeople` (the start of a name) and the hook (any part of a name, with a total) both call, so the privacy rules cannot drift apart: discoverable, never the searcher, never a block either way, never a guest, never an email, and **the searcher must be able to open the profile page** (public, or friends-only for a friend; never private; nobody for a searcher without `profile:view`). That last rule was in the plan ("visibility hides search") but not in `searchPeople`; it is now in both.
- **The friends seam is batched.** `relations.blockedAmong(viewer, ids)` and `friendsAmong(viewer, ids)` ask the friends part (`blockedAmong`, `friendsAmong`, new in `server/sdk/friends.js`) once for a whole scan, and ask `isBlocked` / `areFriends` one at a time of a stand-in that has only those. A friends part that fails hides everyone from search (blocks) or makes nobody a friend.
- **A visitor who is not signed in** is what kempo-search calls "no user, no permissions" (it does not see guest sessions): the handler gives them what `system:Guests` holds, and no blocks. They share one rate-limit bucket per server process.

## Testing and quality bar

- Unit tier on PGlite, as kempo-game does (`npm test`, `scripts/run-tests.js`). Part A writes `tests/helpers/harness.js` (install the extension the way a site does with kempo's `installExtension`, make users and guests, purge data) by adapting kempo-game's; parts B and C use it read-only and put their own helpers in their own files. Run `npm run link:local` first so kempo, kempo-server and kempo-ui come from the sibling checkouts.
- Every rule above has a test, including: refusals (each 4xx), guests, a restricted guest, blocks in both directions, the guest merge and expiry, concurrent requests where a race is possible (last seat, duplicate request, duplicate username), permissions on every route (a route test with fake request objects, as in kempo-game's `guests.node-test.js`), and idempotent install (run it twice).
- A test that every literal `<k-icon name>` used by a page or component exists in a set kempo serves (copy kempo-game's `icons.node-test.js`).
- Check each property by breaking it: a test that cannot fail is not a test.
- Verify pages in a real browser when you can (puppeteer is in kempo-game's `node_modules`; use it from a scratch script, not from this repo). Do not start or restart any server: a dev server for the games site runs on 9881 and is not yours.

## Done means

Code, tests green (`npm test`, and say how many), docs written in `docs/` (what it is, every route, SDK function, hook, permission and setting your part added, with examples), no TODOs left in code, and a short report: what was built, what you decided where this plan was silent (and why), what you could not do, and anything the maintainer must look at.

## Boundaries for whoever builds this

- Work only in `C:\Users\dusti\dev\kempo-profiles`. Read the other repos under `C:\Users\dusti\dev\` for reference; **do not edit them**.
- **Do not push, publish, create releases, or touch GitHub.** Do not commit unless told to; leave the working tree for the maintainer.
- **Do not start, stop or restart any server or container.** Use PGlite.
- Do not edit another part's files (list above). If you need something from them, say so in your report.
