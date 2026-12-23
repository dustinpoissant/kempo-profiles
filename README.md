# kempo-profiles

People for [kempo](https://github.com/dustinpoissant/kempo): a unique **username**, a **display name**, an **avatar**, public **profile pages**, **friends** with requests and blocks, and **profile groups**. It also gives the other extensions (kempo-chat, kempo-game and whatever comes next) one place to ask "who is this person, and may I reach them?".

Kempo itself knows a person by an opaque id, an email address and a `name` that is not unique. This adds the rest.

- **Usernames and display names.** A unique, case-insensitive username (`sam_42`) and a free-form display name. Existing users get an automatic username (`user` and six digits) the first time anyone looks them up, so installing it on a site that already has users needs no migration. They can change it later, as long as it stays unique.
- **Avatars.** A generated picture by default, or an uploaded one. Another extension can add its own kind of avatar (a character builder, say) by declaring an avatar provider; this extension builds none of those.
- **Guests too.** A visitor who has not logged in can choose a display name (behind a setting, on by default). It moves to their account if they log in. Guests have no username, friends or profile groups.
- **Public profiles** at `/profile/u/<username>`, with a visibility choice (public, friends, private) and a choice whether to be found by search.
- **Found through kempo-search.** With [kempo-search](https://github.com/dustinpoissant/kempo-search) installed, a visitor can search for people by username or display name from its search box, results page and `/search-api` (the `person` type), under the same rules as the SDK search. It is optional: kempo-profiles works without it. See [docs/integration.md](docs/integration.md#kempo-search).
- **Friends and blocks.** Requests with notifications, friends, and blocks that hide each person from the other everywhere. `canContact` answers "may this person start a conversation or a game with that one?", for other extensions to ask.
- **Profile groups.** Communities of people (public, private or secret; open, request or invite-only to join; owners, moderators and members), like Facebook groups. **They are not kempo's own groups**, which hold permissions: see [Two kinds of groups](#two-kinds-of-groups).
- **An SDK** that other extensions use to show people (`getPeople`), find them (`findByUsername`, `searchPeople`), and ask about relationships (`areFriends`, `isBlocked`, `canContact`). It ships no user picker; kempo-chat builds its own from these.

## Contents

- [Install](#install)
- [Two kinds of groups](#two-kinds-of-groups)
- [Showing and reaching people](#showing-and-reaching-people)
- [Pages](#pages)
- [Permissions and permission groups](#permissions-and-permission-groups)
- [Settings](#settings)
- [Hooks](#hooks)
- [Documentation](#documentation)
- [Tests](#tests)
- [Not included](#not-included)

## Install

```bash
npm install kempo-profiles
```

Then install it from **Admin, then Extensions**. Needs kempo 4.19 or later (guests on the realtime socket).

Installing gives the `Members` permissions to everyone signed in (`system:Users`) and lets guests view public profiles, the first time only. Creating profile groups is **not** given to anyone: add `system:Users` to the `kempo-profiles:Group Creators` permission group to let everybody, or add people one at a time.

## Two kinds of groups

| | Kempo's own **user groups** | This extension's **profile groups** |
|---|---|---|
| What | Hold **permissions**; whoever is in one gets what it grants | A **community of people**: a page, members, roles, join rules |
| In code | `group`, `userGroup`, `system:Users` | `profileGroup`, `kempoProfileGroup*`, `profile-groups` |
| Permissions | | `kempo-profiles:profile-groups:*` |
| Routes | | `/profile/api/profile-groups`, `/profile/groups/<slug>` |

People see "Groups" in the interface. Everywhere else, here and in the code, it is "profile group". The permission groups this extension ships are real kempo user groups and are named `kempo-profiles:...`.

## Showing and reaching people

```javascript
import { getPeople, findByUsername, searchPeople } from 'kempo-profiles/sdk';
import { canContact, areFriends } from 'kempo-profiles/sdk';

// Cards for anyone: users and guests, in the order asked
const [, cards] = await getPeople([userId, guestPublicId]);
// { id, kind, username, displayName, avatarUrl, profileUrl }

// May this person start a chat or a game with that one?
const [, { allowed, reason }] = await canContact({ from, to, kind: 'message' });
```

Everything returns `[error, data]`. A card never holds an email, a bio or a visibility setting. The display name falls back to the account's name, and a guest with none is "Guest 4F2A". An extension that shows names should call `getPeople` instead of reading the user table, so a person is the same everywhere. How kempo-chat and kempo-game plug in, and how another extension adds an avatar provider, is in [docs/integration.md](docs/integration.md).

## Pages

| Page | |
|---|---|
| `/profile/` | Edit my profile: display name, username, avatar, bio, who may see it, whether I can be found. A guest sees only the display name, with links to log in |
| `/profile/u/<username>` | A person's public profile, with Add friend and Block buttons for signed-in people |
| `/profile/friends/` | My friends, the requests I sent and received, and the people I blocked; add a friend by exact username |
| `/profile/groups/` | My profile groups, discovering public ones, and creating one |
| `/profile/groups/<slug>` | A profile group: members and roles, join or leave, and for owners and moderators the settings, requests, invitations and bans |
| `/admin/profiles/`, `/admin/profile-groups/` | Admin screens, under one **Profiles** menu |

`<k-avatar>` and `<k-profile-card>` are available to other extensions' pages.

## Permissions and permission groups

Every permission starts `kempo-profiles:`. A *site* permission says whether someone may do a kind of thing at all; the *role inside a profile group* says where. An action in a profile group needs both, except `profile-groups:admin`, which overrides the role.

| Permission group | Holds |
|---|---|
| `kempo-profiles:Members` | `profile:view`, `profile:edit`, `username:set`, `people:search`, `friends:request`, `friends:manage`, `blocks:manage`, `profile-groups:view`, `profile-groups:join` |
| `kempo-profiles:Group Creators` | `profile-groups:create`, `:edit`, `:members:manage`, `:delete` |
| `kempo-profiles:Moderators` | `admin:view`, `admin:profiles:edit`, `profile-groups:admin` |
| `kempo-profiles:Administrators` | all of them |

## Settings

Under Admin, Settings. A setting is read live, so a change takes effect without a restart. The main ones:

| Setting | Default | |
|---|---|---|
| `guest_display_names` | on | Let guests choose a display name |
| `default_visibility` | `public` | Who may open a profile page until its owner chooses: `public`, `friends`, `private` |
| `discoverable_by_default` | off | Whether a person can be found by search until they choose |
| `contact_policy_default` | `everyone` | Who may start a conversation or game with a person until they choose |
| `friends_enabled`, `profile_groups_enabled` | on | Turn a part off |
| `username_min_length` / `_max_length` | 3 / 20 | |
| `username_change_cooldown_days` | 30 | Wait between renames |
| `username_hold_days` | 90 | How long a name nobody uses stays unavailable, so nobody can pose as its last owner |
| `reserved_usernames` | a list | Names nobody may choose |
| `search_per_minute` | 30 | Searches one person may make a minute through the SDK. 0 is unlimited |
| `search_hook_per_minute` | 120 | The same through kempo-search, whose search box asks as you type. 0 is unlimited |
| `max_friends`, `friend_requests_per_day` | 500, 30 | |
| `profile_groups_max_owned`, `_joined`, `_members` | 10, 50, 500 | |

The rest (lengths, avatar size, how many people a search returns) are in [kempo-config.json](kempo-config.json).

## Hooks

Fired, for other extensions to react to: `profiles:created`, `profiles:updated`, `profiles:username_changed`, `friends:requested`, `friends:accepted`, `friends:removed`, `friends:blocked`, `friends:unblocked`, and `profile-groups:created`, `:updated`, `:deleted`, `:member_joined`, `:member_left`, `:member_removed`, `:member_banned`, `:member_unbanned`, `:role_changed`, `:ownership_changed`, `:invited`, `:requested`. Two are **guards** a hook can refuse by throwing `{ code, msg }`: `profiles:before_contact` and `profile-groups:before_join`.

Consumed: `guest:merged`, `guest:expired`, `user:deleted`, and kempo-search's `search:query` (to answer searches for people).

## Documentation

- [docs/profiles.md](docs/profiles.md): usernames, display names, avatars, visibility, guests, every route and SDK function.
- [docs/friends.md](docs/friends.md): requests, friends, blocks, `canContact`, notifications.
- [docs/profile-groups.md](docs/profile-groups.md): roles, join policies, permissions, every route and SDK function.
- [docs/integration.md](docs/integration.md): for authors of other extensions (chat, games, avatar builders).
- [PLAN.md](PLAN.md): the design, and the decisions made while building it.

## Tests

```bash
npm install
npm run link:local     # kempo, kempo-server and kempo-ui from sibling checkouts
npm test
```

An in-memory Postgres (PGlite) holds the database, so nothing external is needed. Run suites one at a time: they share a symlink in `node_modules`.

## Not included

- **A user picker.** The SDK has what one needs; kempo-chat builds its own.
- **An avatar editor.** The provider seam is there; nothing but the generated and uploaded avatars is built.
- **Chat and direct messages.** That is kempo-chat. `canContact` and the profile group member functions are how it will plug in.
- **Presence (who is online), and profile group pictures.**
