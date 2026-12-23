# Profile groups

A **profile group** is a community of people, like the groups of a social network: a page, members with roles, and rules for who may join. This page is the reference for the profile groups part of kempo-profiles: the rules, permissions, settings, server SDK, HTTP routes, browser SDK, pages and components, admin screen, events and tables. People are described in [profiles.md](profiles.md), friends in [friends.md](friends.md), and how another extension uses all of it in [integration.md](integration.md).

A profile group is **not** one of kempo's own **user groups**, which hold permissions. Nothing in this part reads or writes a user group, and the two never share a name in code: tables are `kempoProfileGroup*`, permissions `kempo-profiles:profile-groups:*`, routes `/profile/api/profile-groups`. The four permission groups this extension ships (`kempo-profiles:Members` and the others) are user groups. People see the word "Groups" in the interface.

Profile groups work with or without the friends part installed. Guests have none: every route and SDK function answers 403 "Guests cannot do that. Sign in first".

## Visibility, joining and roles

Each profile group has a **visibility**, a **join policy**, and its people have a **role** and a **status**.

| Visibility | Who finds it and reads its page | Who sees who is in it |
|---|---|---|
| `public` | Anyone holding `profile-groups:view`, in lists and search | Anyone holding `profile-groups:view` |
| `private` | Anyone holding `profile-groups:view` can find it and read its name and description | Members only (403 to anyone else) |
| `secret` | Members and people invited to it. For everyone else it does not exist: 404 from every route and SDK function, and it is left out of lists and search. A banned person gets 404 as well | Members only |

| Join policy | How a person gets in |
|---|---|
| `open` | `joinProfileGroup` |
| `request` | `requestToJoinProfileGroup`, then an owner or moderator approves with `respondToProfileGroupRequest` |
| `invite` | Only by invitation (`inviteToProfileGroup`, then the person accepts). Having an invitation lets a person in whatever the policy is |

| Role (while the status is `member`) | What it is |
|---|---|
| `owner` | The one person who made it or was handed it. Cannot leave without handing it over or deleting it |
| `moderator` | Makes decisions about people and the name and description |
| `member` | An ordinary member |

| Status | Meaning |
|---|---|
| `member` | In. Counts towards the member limit |
| `invited` | Has an invitation and has not answered |
| `requested` | Asked to join and is waiting |
| `banned` | May not join or ask, and cannot find a secret profile group |

### What each action needs

An action needs **both** the site permission and the role in this profile group. `kempo-profiles:profile-groups:admin` overrides the role check, and because its description is "do all of the above in any profile group" it also stands in for the `view`, `edit`, `members:manage` and `delete` permissions. It does not stand in for `create` or `join`, which are about the person's own standing.

| Action | Site permission (`profile-groups:...`) | Role needed |
|---|---|---|
| See, list, search | `view` | Anyone, but a secret profile group only for its members and invited people |
| Read the people | `view` | Anyone for a public one; members only for private and secret ones |
| Create | `create` | None. The creator becomes the owner |
| Join, ask to join, accept or decline an invitation, leave | `join` (and `view`) | Not banned. The owner cannot leave |
| Change name and description | `edit` | Owner or moderator |
| Change address, visibility, join policy | `edit` | Owner |
| Invite, approve or decline a request, remove, ban, unban, list the waiting, invited and banned | `members:manage` | Owner or moderator |
| Set a role, hand the profile group over | `members:manage` | Owner |
| Delete | `delete` | Owner |

Rules about people, for every action above:

- Nobody removes or bans the **owner**. Ownership moves only by `transferProfileGroup`, to a member, after which the old owner is a moderator.
- A **moderator** cannot remove or ban another moderator or the owner. Only the owner (or admin) acts on a moderator.
- Nobody removes or bans themselves (use leave).
- Banning a moderator takes the role away. Unbanning removes the row, so the person is neither banned nor a member and may join or ask again.
- Declining an invitation, turning down a request and cancelling an invitation delete the row silently. The person may be invited or ask again.
- The order of refusals is always: signed in (guest 403), site permission (403), the profile group exists and this person may know of it (404 for a secret one they are not in), then the role (403), then the state of the people involved (404, 409, 429). A person who lacks a site permission is told 403 for every profile group alike, so it reveals nothing.

### Limits

| Limit | Setting | Answer when over |
|---|---|---|
| Profile groups one person owns (creating, and being handed one) | `profile_groups_max_owned` (10) | 429 |
| Profile groups one person is a member of (joining, accepting, being approved) | `profile_groups_max_joined` (50) | 429 |
| Members of one profile group | `profile_groups_max_members` (500) | 429 "This profile group is full" |
| Invitations waiting in one profile group | Fixed at 100 | 429 |
| Requests waiting in one profile group | Fixed at 200 | 429 |

A setting of 0 means no limit. The limits hold when many people ask at once: a change is decided from a read, then decided again inside a transaction that holds the profile group's row lock, so exactly as many people get in as there are seats. The same applies to a person's own limits and to addresses.

### Names and addresses

- **Name**: 3 to 60 characters after whitespace is collapsed and trimmed, no control characters.
- **Description**: up to 1000 characters, line breaks allowed.
- **Address** (`slug`): lower-case letters, numbers and single hyphens, 3 to 50 characters, not starting or ending with a hyphen, not one of `mine`, `new`, `create`, `admin`, `api`, `index`, `by-slug`, `search`, and not shaped like a UUID. Made from the name when the profile group is created (accents dropped; a name with nothing usable becomes `profile-group`), with `-2`, `-3` added when it is taken. A slug sent explicitly is 409 when taken.
- Only the owner changes the address. The address a profile group leaves is **held**: it keeps finding the profile group (the page and API report `current: false` and the new address) and nobody else can take it. It is released when the profile group is deleted, or when the profile group takes it back.

## Permissions

Declared in `kempo-config.json`. Every route and SDK function checks them; hiding a button is never the protection.

| Permission | Allows |
|---|---|
| `kempo-profiles:profile-groups:view` | See public profile groups, and the ones you belong to |
| `kempo-profiles:profile-groups:join` | Join, ask to join, accept invitations and leave |
| `kempo-profiles:profile-groups:create` | Create a profile group and become its owner |
| `kempo-profiles:profile-groups:edit` | Change the settings of one you own or moderate |
| `kempo-profiles:profile-groups:members:manage` | Invite, remove and ban people, approve requests and set roles, in one you own or moderate |
| `kempo-profiles:profile-groups:delete` | Delete one you own |
| `kempo-profiles:profile-groups:admin` | All of the above in any profile group, whatever your role (not create or join) |
| `kempo-profiles:admin:view` | See the Profile groups admin screen |

The user groups that hold them: `kempo-profiles:Members` has `view` and `join` (given to `system:Users` on the first install), `kempo-profiles:Group Creators` has `create`, `edit`, `members:manage` and `delete` (given to nobody; add `system:Users` to it to let everybody create profile groups), `kempo-profiles:Moderators` has `admin` and `admin:view`, and `kempo-profiles:Administrators` has everything.

## Settings

Read on every use, so a change takes effect without a restart.

| Setting | Default | Meaning |
|---|---|---|
| `profile_groups_enabled` | `true` | Profile groups. When off, every function and route answers 403 "Profile groups are turned off", except the admin screen and the three functions at the end of the SDK table, so an administrator can still clean up |
| `profile_groups_max_owned` | `10` | Profile groups one person may own. 0 is unlimited |
| `profile_groups_max_joined` | `50` | Profile groups one person may belong to. 0 is unlimited |
| `profile_groups_max_members` | `500` | Members one profile group may have. 0 is unlimited |

## Server SDK

```js
import { createProfileGroup, joinProfileGroup, listProfileGroupMembers } from 'kempo-profiles/sdk';

const [error, profileGroup] = await createProfileGroup({ actor: user.id, name: 'Chess Club', joinPolicy: 'request' });
const [, people] = await listProfileGroupMembers({ profileGroupId: profileGroup.id, viewer: user.id });
```

Every function returns `[error, data]`; `error` is `null` or `{ code, msg }`. Codes: 400 bad input, 403 not allowed (or turned off, or a guest), 404 not found (also for a secret profile group the caller may not know exists), 409 conflict, 429 a limit. Functions take an `actor` (or `viewer`), a user id, and check **both** the site permission and the role. Where a function takes `profileGroupId` it accepts the profile group's `id` or its address (`slug`, or one it used to have).

### The profile group payload

`createProfileGroup`, `getProfileGroup`, `updateProfileGroup`, `transferProfileGroup`, `joinProfileGroup`, `requestToJoinProfileGroup`, the invitation acceptance, and the lists return profile groups as:

```js
{
  id, slug, name, description,
  visibility,                 // 'public' | 'private' | 'secret'
  joinPolicy,                 // 'open' | 'request' | 'invite'
  ownerId,                    // null for a private or secret one, to someone who is not in it
  memberCount, createdAt, updatedAt,
  you: { status, role } | null,   // role is null unless status is 'member'
  can: {                      // what this person may do; the routes decide again
    view, seeMembers, join, request, answerInvitation, leave,
    edit, editSettings, manageMembers, setRoles, transfer, delete,
  },
}
```

`getProfileGroup` adds `current` (false when the reference was an old address). With no `viewer` it returns the plain row, `you: null`, `can: null`.

### Functions

| Function | Needs | Returns |
|---|---|---|
| `createProfileGroup({ actor, name, description?, visibility = 'public', joinPolicy = 'open', slug? })` | `create` | The profile group (the actor is its owner). 400 bad input, 409 slug taken, 429 `profile_groups_max_owned` |
| `getProfileGroup(ref, { viewer? })` | `view` | The profile group, with `current`. `ref` is an id or an address. Without `viewer`, no checks are made |
| `listProfileGroups({ viewer, query?, limit = 20, offset = 0 })` | `view` | `{ profileGroups, total, limit, offset }`. Public and private ones, plus secret ones the viewer is in or invited to. `query` matches name, address and description, literally. `limit` is capped at 100 |
| `listMyProfileGroups(userId)` | `view` | An array: every profile group the person is in, invited to, or has asked to join (not banned ones), each with `you` |
| `updateProfileGroup({ actor, profileGroupId, name?, description?, slug?, visibility?, joinPolicy? })` | `edit`, owner or moderator; owner for `slug`, `visibility`, `joinPolicy` | The profile group. 400 nothing to change, 403 a moderator changing an owner-only field to a different value, 409 slug taken |
| `transferProfileGroup({ actor, profileGroupId, userId })` | `members:manage`, owner | The profile group. The new owner must be a member (404), not already the owner (409), and under `profile_groups_max_owned` (429). The old owner becomes a moderator |
| `deleteProfileGroup({ actor, profileGroupId })` | `delete`, owner | `{ deleted: true, id }`. Removes the people, the held addresses and the waiting notifications |
| `joinProfileGroup({ actor, profileGroupId })` | `join` | The profile group. Open ones, or any with an invitation. 403 banned or needs approval or invitation, 409 already in or already asked, 429 limits |
| `requestToJoinProfileGroup({ actor, profileGroupId })` | `join` | The profile group, with `you.status` `requested`. 409 if open, already in, invited or already asked; 403 if by invitation only or banned; 429 too many waiting. Tells the owner and every moderator who holds `members:manage` |
| `inviteToProfileGroup({ actor, profileGroupId, userId? , username? })` | `members:manage`, owner or moderator | `{ userId, status: 'invited' }`. By user id or exact username (any case, `@` allowed). 404 for someone who cannot be found, is blocked either way, whose contact policy says no, is a guest or does not exist (all the same answer); 409 already in, invited, asked or banned; 400 yourself |
| `respondToProfileGroupInvite({ actor, profileGroupId, accept })` | `join` | Accepting: the profile group. Declining: `{ declined: true, id }`. 404 with no invitation, 400 if `accept` is not a boolean |
| `respondToProfileGroupRequest({ actor, profileGroupId, userId, approve })` | `members:manage`, owner or moderator | Approving: `{ userId, status: 'member', role: 'member' }`. Turning down: `{ userId, declined: true }`. 404 if the person has not asked |
| `removeFromProfileGroup({ actor, profileGroupId, userId })` | `members:manage`, owner or moderator | `{ userId, removed: true }`. Removes a member or cancels an invitation. 404 for anyone else |
| `banFromProfileGroup({ actor, profileGroupId, userId })` | `members:manage`, owner or moderator | `{ userId, status: 'banned' }`. Works on someone who was never in it. 409 if already banned |
| `unbanFromProfileGroup({ actor, profileGroupId, userId })` | `members:manage`, owner or moderator | `{ userId, unbanned: true }`. 404 if not banned |
| `setProfileGroupRole({ actor, profileGroupId, userId, role })` | `members:manage`, owner | `{ userId, status: 'member', role }`. `role` is `moderator` or `member` (400 otherwise). The target must be a member (404) and not the owner (403) |
| `leaveProfileGroup({ actor, profileGroupId })` | `join` | `{ left: true, id }`. Also withdraws a waiting request. 409 for the owner, 404 if not in it (including when banned) |
| `listProfileGroupMembers({ profileGroupId, viewer?, status = 'member', limit = 50, offset = 0 })` | `view`; `members:manage` and owner or moderator for any status but `member` | `{ members: [{ userId, person, role, status, joinedAt, invitedBy? }], total, limit, offset }`. `person` is a card from `getPeople` with the viewer, so a person blocked either way shows as "Someone". Owner first, then moderators, then the longest-standing. `limit` is capped at 200. 403 for a private one to a non-member. Without `viewer` there are no checks (what a chat room uses) |
| `listInvitableFriends({ actor, profileGroupId, limit = 50 })` | `members:manage`, owner or moderator | `{ available, people }`: the actor's accepted friends (cards) with no standing in the profile group. `available` is false when the friends part is not installed or cannot answer |
| `adminListProfileGroups({ actor, query?, limit = 25, offset = 0 })` | `admin:view` | `{ profileGroups: [{ id, slug, name, visibility, joinPolicy, ownerId, ownerName, memberCount, createdAt }], total, limit, offset, canDelete }`. Every profile group, secret ones too. No emails. Works while profile groups are turned off |
| `adminDeleteProfileGroup({ actor, profileGroupId })` | `profile-groups:admin` | `{ deleted: true, id }`. Works while profile groups are turned off |
| `validateProfileGroupSlug(slug)` | none | `[error, slug]`: format and reserved words only, so a form can check as you type |
| `profileGroupSlugFromName(name)` | none | The address a name would make, before it is made unique |
| `resolveProfileGroup(ref)` | none, no checks | `{ profileGroup (the row), current }` or `null` |
| `isProfileGroupMember(profileGroupId, userId)` | none, no checks | `[null, boolean]`: true only for `status` `member`. Id only |
| `getProfileGroupRole(profileGroupId, userId)` | none, no checks | `[null, 'owner' \| 'moderator' \| 'member' \| null]`. Id only |
| `onPersonDeleted(personId)` | none | Called by `hooks/profiles-deleted.js` when an account is deleted, see [Deleted accounts](#deleted-accounts) |

The last four rows are the seam for a later chat room that means "the members of profile group X": ask `isProfileGroupMember` or `listProfileGroupMembers` without a viewer, and listen to `profile-groups:member_*` events to stay in step. They answer even when `profile_groups_enabled` is off.

## HTTP routes

All under `/profile/api/profile-groups`. Bodies are JSON. Answers are JSON; an error is `{ "error": "message" }` with the SDK error's status. A request with no session and no guest answers 401, a guest 403. `{ref}` is a profile group's id or address, `{userId}` a person's id (percent-encoding is decoded). Every route calls the SDK function named, which checks the permission and role; the table says what to hold.

| Route | SDK function | Answers |
|---|---|---|
| `GET /` `?q=&limit=&offset=` | `listProfileGroups` | `{ profileGroups, total, limit, offset }`. A `limit` or `offset` that is not a whole number is ignored |
| `POST /` `{ name, description?, visibility?, joinPolicy?, slug? }` | `createProfileGroup` | 201 `{ profileGroup }` |
| `GET /mine` | `listMyProfileGroups` | `{ profileGroups }` |
| `GET /{ref}` | `getProfileGroup` | `{ profileGroup }` with `current` |
| `PATCH /{ref}` any of `{ name, description, slug, visibility, joinPolicy }` | `updateProfileGroup` | `{ profileGroup }` |
| `DELETE /{ref}` | `deleteProfileGroup` | `{ deleted: true, id }` |
| `POST /{ref}/transfer` `{ userId }` | `transferProfileGroup` | `{ profileGroup }` |
| `POST /{ref}/join` | `joinProfileGroup` | `{ profileGroup }` |
| `POST /{ref}/request` | `requestToJoinProfileGroup` | `{ profileGroup }` |
| `POST /{ref}/leave` | `leaveProfileGroup` | `{ left: true, id }` |
| `POST /{ref}/invite` `{ userId }` or `{ username }` | `inviteToProfileGroup` | `{ userId, status: 'invited' }` |
| `POST /{ref}/invitation` `{ accept }` | `respondToProfileGroupInvite` | Accepting `{ profileGroup }`; declining `{ declined: true, id }` |
| `GET /{ref}/invitable-friends` `?limit=` | `listInvitableFriends` | `{ available, people }` |
| `GET /{ref}/members` `?status=&limit=&offset=` | `listProfileGroupMembers` | `{ members, total, limit, offset }`. An unknown `status` is 400 |
| `DELETE /{ref}/members/{userId}` | `removeFromProfileGroup` | `{ userId, removed: true }` |
| `POST /{ref}/members/{userId}/ban` | `banFromProfileGroup` | `{ userId, status: 'banned' }` |
| `DELETE /{ref}/members/{userId}/ban` | `unbanFromProfileGroup` | `{ userId, unbanned: true }` |
| `PUT /{ref}/members/{userId}/role` `{ role }` | `setProfileGroupRole` | `{ userId, status, role }` |
| `POST /{ref}/requests/{userId}` `{ approve }` | `respondToProfileGroupRequest` | `{ userId, status: 'member', role: 'member' }` or `{ userId, declined: true }` |
| `GET /admin` `?q=&limit=&offset=` | `adminListProfileGroups` | `{ profileGroups, total, canDelete }` |
| `DELETE /admin/{ref}` | `adminDeleteProfileGroup` | `{ deleted: true, id }` |

A body that is not a JSON object is treated as `{}`.

## Browser SDK

`import { ... } from '/profile/profile-groups-sdk.js'`. It builds on `/profile/sdk.js` (the profiles part) and returns `[error, data]` from every call, with `error` as `{ code, msg }` (code 0: the network failed). A profile group is named by its `id` or address.

| Export | Calls | Resolves with |
|---|---|---|
| `listProfileGroups({ query, limit, offset })` | `GET /` | `{ profileGroups, total, limit, offset }` |
| `listMyProfileGroups()` | `GET /mine` | The array of profile groups |
| `getProfileGroup(ref)` | `GET /{ref}` | The profile group |
| `createProfileGroup(fields)` | `POST /` | The profile group |
| `updateProfileGroup(ref, changes)` | `PATCH /{ref}` | The profile group |
| `deleteProfileGroup(ref)` | `DELETE /{ref}` | `{ deleted, id }` |
| `transferProfileGroup(ref, userId)` | `POST /{ref}/transfer` | The profile group |
| `joinProfileGroup(ref)`, `requestToJoinProfileGroup(ref)` | `POST /{ref}/join`, `/request` | The profile group |
| `leaveProfileGroup(ref)` | `POST /{ref}/leave` | `{ left, id }` |
| `inviteToProfileGroup(ref, who)` | `POST /{ref}/invite` | `{ userId, status }`. `who` is `{ userId }` or `{ username }` |
| `respondToProfileGroupInvite(ref, accept)` | `POST /{ref}/invitation` | The profile group when accepting, `{ declined, id }` otherwise |
| `respondToProfileGroupRequest(ref, userId, approve)` | `POST /{ref}/requests/{userId}` | As the route |
| `listProfileGroupMembers(ref, { status, limit, offset })` | `GET /{ref}/members` | `{ members, total, limit, offset }` |
| `listInvitableFriends(ref, { limit })` | `GET /{ref}/invitable-friends` | `{ available, people }` |
| `removeFromProfileGroup(ref, userId)`, `banFromProfileGroup(ref, userId)`, `unbanFromProfileGroup(ref, userId)` | The member routes | As the routes |
| `setProfileGroupRole(ref, userId, role)` | `PUT /{ref}/members/{userId}/role` | `{ userId, status, role }` |
| `profileGroupUrl(slug)` | none | The address of the page |
| `adminListProfileGroups({ query, limit, offset })`, `adminDeleteProfileGroup(ref)` | The admin routes | As the routes |

## Pages and components

| Address | What |
|---|---|
| `/profile/groups/` | Tabs: **My profile groups** (invitations waiting on you, requests waiting on others, the ones you are in), **Discover** (search; Join, Ask to join, Accept and Decline buttons by what you may do), **Create** (shown only with `profile-groups:create`). A signed-out person or guest sees a note with links to log in or register; a site with profile groups off says so |
| `/profile/groups/<address>` | The profile group: name, what it is, owner, description, the button that fits where you stand (Join, Ask to join, Accept or Decline, Withdraw request, Leave), and tabs: **People** (paged, 20 at a time; owners and moderators get a role select, Remove and Ban for each person they may act on), and for owners and moderators **Requests**, **Invitations** (invite by username, friends to invite when the friends part is there, and who is waiting), **Banned**, and with `profile-groups:edit` **Settings** (the form; for the owner also Hand over and Delete). An old address opens the profile group and replaces itself with the current one |

Removing, banning, handing over, deleting and leaving ask for confirmation. Changing someone's role saves when the select changes.

| Element (file under `/profile/components/`) | Use |
|---|---|
| `<k-profile-groups>` (`ProfileGroups.js`) | The page at `/profile/groups/` |
| `<k-profile-group-view>` (`ProfileGroupView.js`) | One profile group's page. Attribute `address` (read from the page's address when absent) |
| `<k-profile-group-card>` (`ProfileGroupCard.js`) | A profile group on a line. Property `.profileGroup` (as the API returns it); slot `actions` at the end of the line, default slot under the description. Changes nothing itself |
| `<k-profile-group-form>` (`ProfileGroupForm.js`) | Create or change one. Property `.profileGroup` (absent: creating). Fires `profile-group-saved` (`{ profileGroup, created }`, bubbles, composed). A moderator sees the owner-only fields locked |

## Admin

**Profile groups** (`/admin/extension/kempo-profiles/profile-groups/`, in the Profiles menu with People): a table of every profile group, secret ones included, with address, visibility, how people join, member count, owner and date, a search box, a button to open the profile group's page and, for people holding `profile-groups:admin`, a button to delete it after a confirmation. Needs `admin:view` to open. No emails are shown.

## Notifications

Invitations and requests use kempo's notification system. Each is a `notice` (the bell) owned by `kempo-profiles`, with a `dedupeKey` per profile group and person so asking or inviting again refreshes the one notice. Buttons call this extension's own routes as the person who presses them.

| When | Who is told | Buttons |
|---|---|---|
| Someone is invited | The invited person: "Invitation to join {name}" | Accept and Decline (`POST /invitation`), View |
| Someone asks to join | The owner and moderators holding `members:manage`: "{person} asked to join {name}" | Approve and Decline (`POST /requests/{userId}`), View |
| A request is approved | The person who asked, a toast for an hour: "You joined {name}" | Open |

A notification is closed for everyone when its invitation or request is answered, withdrawn, cancelled, banned over, when the profile group is deleted, or when the person's account is deleted. Every call is guarded: a kempo without notifications, or one that fails, is logged and never stops what the person did.

## Events

Fired with `triggerHook` after the change; a handler's failure never breaks the action.

| Event | Data |
|---|---|
| `profile-groups:created` | `{ profileGroupId, slug, ownerId }` |
| `profile-groups:updated` | `{ profileGroupId, changed: [...], actor }` |
| `profile-groups:deleted` | `{ profileGroupId, slug, name, ownerId, actor, reason? }` (`reason` is `account_deleted` when the last person left) |
| `profile-groups:member_joined` | `{ profileGroupId, userId, via: 'join' \| 'invitation' \| 'request', actor? }` |
| `profile-groups:member_left` | `{ profileGroupId, userId, reason: 'left' \| 'account_deleted' }` |
| `profile-groups:member_removed` | `{ profileGroupId, userId, actor }` |
| `profile-groups:member_banned` | `{ profileGroupId, userId, actor, wasMember }` |
| `profile-groups:member_unbanned` | `{ profileGroupId, userId, actor }` |
| `profile-groups:role_changed` | `{ profileGroupId, userId, from, to, actor }`. Not fired when the role is already what was asked |
| `profile-groups:ownership_changed` | `{ profileGroupId, from, to, actor, reason? }` |
| `profile-groups:invited` | `{ profileGroupId, userId, invitedBy }` |
| `profile-groups:requested` | `{ profileGroupId, userId }` |

**Guard: `profile-groups:before_join`** `{ profileGroupId, userId, stage }`. Fired before a person becomes a member or asks to, with `stage` one of `join`, `request`, `accept` (accepting an invitation) and `approve` (an owner or moderator approving a request; `userId` is the person being let in). Throw `{ code, msg }` to refuse; the person is told your message with your status. Anything else a handler throws is logged and the person is told only "You cannot do that right now". Declining and turning down are never guarded.

```js
// hooks/no-new-members.js, declared as "profile-groups:before_join" in kempo-config.json
export default async ({ stage }) => {
  if(stage === 'join') throw { code: 403, msg: 'This site is not taking new members' };
};
```

## Friends part (optional)

`server/utils/profile-groups/friends.js` imports `server/sdk/friends.js` dynamically. When it exports `canContact`, an invitation asks it with `kind: 'profile-group-invite'` (so a person's contact policy, blocks and the `profiles:before_contact` guard all apply) and a "no" is the same 404 as for a person who does not exist. When it exports `listFriends`, `listInvitableFriends` and the invitations tab offer the inviter's accepted friends. If the friends part is missing or errors, blocks (through the profiles part) are the only check and `available` is false.

## Deleted accounts

`hooks/profiles-deleted.js` calls `onPersonDeleted(personId)` when an account is deleted. It removes the person's rows (membership, invitations, requests, bans), closes their waiting notifications and clears them as the inviter of invitations other people still hold (those stay valid). A profile group they owned goes to its longest-standing moderator, or if there is none to its longest-standing member, ignoring `profile_groups_max_owned`; one with nobody left is deleted. Events fire as above, with `reason: 'account_deleted'`.

## Tables

kempo builds the tables from the schema in `server/db/schema/profile-groups.js`. It does not read indexes, so `server/install/profile-groups.js` creates them, looking before it creates so it is safe on every install and update.

| Table | Holds | Indexes |
|---|---|---|
| `kempoProfileGroup` | `id`, `slug`, `name`, `description`, `visibility`, `joinPolicy`, `ownerId`, `createdAt`, `updatedAt` | Unique on `slug`; `ownerId` |
| `kempoProfileGroupMember` | `id`, `profileGroupId`, `userId`, `role`, `status`, `invitedBy`, `joinedAt`, `createdAt`, `updatedAt` | Unique on (`profileGroupId`, `userId`); `userId` |
| `kempoProfileGroupOldSlug` | `slug`, `profileGroupId`, `createdAt`: the addresses a profile group left | `profileGroupId` |

`joinedAt` (null unless the person is or was a member) is what "longest-standing" means. No table has a foreign key.

## Decisions the plan left open

- **Moderators and settings**: a moderator changes the name and description; address, visibility and join policy are the owner's. Sending a value a field already has is not a change.
- **`profile-groups:admin`** stands in for `view`, `edit`, `members:manage` and `delete`, so the Moderators user group (which holds only it and the admin screen's permissions) can act in every profile group. It cannot remove or ban the owner.
- **"Add" a person** is inviting them: nobody is put in a profile group without answering, and `canContact` applies.
- **Handing over** needs `members:manage` and the owner role, and counts against the new owner's `profile_groups_max_owned`. It does not check that the new owner holds `profile-groups:create`.
- **Old addresses** are kept for as long as the profile group exists, as a redirect, not just a hold.
- **Banned people** see public and private profile groups and are told they cannot join; the ban is not hidden from them. Secret ones are a 404.
