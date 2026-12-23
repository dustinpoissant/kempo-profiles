# Friends

The friends part of kempo-profiles: friend requests, friends, blocks, and `canContact`, the one question other extensions ask before they reach a person. This page is the reference for it: rules, server SDK, HTTP routes, browser SDK, components, notifications, events, permissions, settings and tables. People, usernames and profile pages are in [profiles.md](profiles.md), profile groups in [profile-groups.md](profile-groups.md), and how chat and games use all of it in [integration.md](integration.md).

Friends are between **accounts**. A guest has no friends and no blocks, and a request, a block or a friends list asked for by a guest is a 403 that says to sign in. (kempo's own *user groups* hold permissions and have nothing to do with friends; this part touches them only through its three permissions.)

## Rules

- **Who.** Only signed-in users. Both people must exist, and nobody can ask or block themselves (400). A guest, or an id nobody has, as the *other* person is "That person cannot be found" (404).
- **Turned off.** The `friends_enabled` setting off makes every route and every write in the SDK answer 403 "Friends are turned off". What is already stored keeps working for reading: a block still hides people, `areFriends` still answers, a friends-only profile is still open to friends. Turning a switch never lifts someone's protection.
- **Asking.** `requestFriend` makes a *pending* request. It is refused (see [Refusals](#refusals)) when either person has blocked the other, when the sender has `max_friends` friends already, when the sender has made `friend_requests_per_day` requests in the last 24 hours, when a request already exists, or when the `profiles:before_contact` hook vetoes.
- **Two wishes meet.** A request to someone who has already asked you is not a second request: it accepts theirs (`status: 'accepted'`). The same goes for someone you declined asking you back. It does not count against the daily limit.
- **Answering.** The person asked accepts or declines. Accepting needs room for a friend on both sides (409 if either is at `max_friends`; the request stays pending).
- **Declining is silent.** The requester is told nothing. Their outgoing list still shows the request as waiting, and asking again within 24 hours of the "no" answers 409 "You have already sent that person a request", the same as for a request still waiting. After 24 hours they may ask again, which makes the same row pending again. A person who declined may still ask the requester themselves, which accepts.
- **Cancelling.** The sender takes back a request, including one that was declined (they never knew). Nothing is remembered, so they may ask again at once (the daily count still includes it).
- **Removing.** Either friend ends a friendship. The other is not told by this part. They can be asked again.
- **Blocking.** One direction in storage, two in effect. A block ends any friendship and any request, in either direction, immediately. The blocked person cannot find the blocker (search, exact username, cards, profile page: all answer as if the blocker were not there), cannot ask them, and `canContact` denies both ways. The blocker cannot do those things to the blocked person either, until they unblock. The blocked person is never told. Unblocking does not bring a friendship back.
- **Never "you are blocked".** Every refusal caused by a block reads "That person cannot be found", the same words as for no such person.
- **Everything at once.** Each change runs under a database lock on both people, so a duplicate request, two people asking each other at the same moment, "the last seat" in `max_friends`, an accept racing a cancel and a request landing while a block does come out one way and never leave two rows, a friend too many or a friendship behind a block.

### Refusals

| Situation | Status | Message |
|---|---|---|
| Not signed in | 401 | Authentication required |
| A guest (also a restricted guest) | 403 | Guests cannot do that. Sign in first |
| Missing a permission | 403 | Insufficient permissions |
| `friends_enabled` is off | 403 | Friends are turned off |
| No person given, or not text | 400 | A person is required |
| Yourself (ask or block) | 400 | You cannot send a friend request to yourself / You cannot block yourself |
| The other person is a guest, does not exist, or blocked / is blocked by you | 404 | That person cannot be found |
| The `profiles:before_contact` hook vetoed | 403 | The hook's own message (or "That person is not accepting friend requests") |
| A request is already waiting (or was declined less than a day ago) | 409 | You have already sent that person a request |
| Already friends | 409 | You are already friends |
| The sender or, when answering, either person has `max_friends` friends | 409 | You have reached the limit of N friends / That person has reached the limit of N friends |
| `friend_requests_per_day` reached | 429 | You have sent too many friend requests today. Try again tomorrow |
| Answering a request that does not exist, was already answered, or is yours | 404 | That request cannot be found |
| Cancelling a request you did not send | 404 | That request cannot be found |
| Removing someone you are not friends with | 404 | You are not friends with that person |
| Unblocking someone you have not blocked | 404 | You have not blocked that person |
| `accept` is not `true` or `false` | 400 | accept must be true or false |
| Bad `status`, `limit` (1 to 100) or `offset` (0 or more) | 400 | the message names the field |

## `canContact`

`canContact({ from, to, kind })` answers whether `from` may reach `to` for a purpose. It is how chat and games respect blocks, a person's own choice and a site's "friends only" with no code of their own. `kind` is any short word the caller chooses (up to 60 characters): `'message'`, `'game'`, `'friend-request'`, `'profile-group-invite'`.

It resolves `[null, { allowed: true }]` or `[null, { allowed: false, reason, message? }]`. The checks run in this order and the first to refuse names its `reason`:

| Order | Check | `reason` |
|---|---|---|
| 1 | `to` is a guest: reachable only when the site's `contact_policy_default` is `everyone`. A friend request to a guest is never allowed | `guest` |
| 2 | A block between them, either way (never for a guest, who has none) | `blocked` |
| 3 | `to`'s `contactPolicy` (their own choice, else `contact_policy_default`): `everyone` lets anyone in, `friends` only an accepted friend (a pending request does not count, nor does a guest), `nobody` no one | `policy` |
| 4 | The `profiles:before_contact` guard hook (see [Hooks and events](#hooks-and-events)) | `vetoed`, with the hook's text in `message` |

Two things that are not obvious:

- **`kind: 'friend-request'` skips the policy (check 3).** A person who takes contact from friends only could otherwise never be asked to be a friend. A block and the veto hook still apply. A guest as `from` is refused for this kind (`reason: 'guest'`).
- `reason` is for the caller's own logging and wording. Tell the person "that person cannot be reached", never "you are blocked".

Errors (the tuple's error, not `allowed: false`): 400 when `from`, `to` or `kind` is missing or not text, when `kind` is longer than 60 characters, or when `from` equals `to`; 404 when a user id does not exist.

## Server SDK

`import { requestFriend } from 'kempo-profiles/sdk'`. Every function returns `[error, data]`, `error` being `null` or `{ code, msg }`. As in the profiles part these are the data operations: whether a person may do a kind of thing at all (`friends:request`, `friends:manage`, `blocks:manage`) is checked by the HTTP routes, where a person acts for themselves; code that calls these has decided it is allowed. `friends_enabled` and the rules above are always applied.

| Function | Returns |
|---|---|
| `requestFriend({ from, to })` | `{ status: 'pending' }` or, when `to` had already asked `from`, `{ status: 'accepted' }`. Fires `friends:requested` or `friends:accepted`, and raises the notification |
| `respondToFriendRequest({ userId, from, accept })` | `{ status: 'accepted' }` or `{ status: 'declined' }`. `userId` answers the request `from` sent them. `accept` must be a boolean. Fires `friends:accepted` on accept; a decline fires nothing and tells nobody |
| `cancelFriendRequest({ userId, to })` | `{ cancelled: true }`. Also removes a declined request |
| `removeFriend({ userId, friendId })` | `{ removed: true }`. Fires `friends:removed` |
| `listFriends({ userId, status, limit, offset })` | An array of [cards](profiles.md#the-identity-card), newest first. `status`: `'accepted'` (default), `'incoming'` (requests waiting for `userId`) or `'outgoing'` (requests `userId` made, including declined ones, which look waiting). `limit` 1 to 100 (default 50), `offset` default 0 |
| `areFriends(a, b)` | `[null, boolean]`: an accepted friendship. `false` for a guest, nobody, or `a === b` |
| `friendCount(userId)` | `[null, number]` of accepted friends (0 for a guest). The profiles part reads it for `friendCount` on a profile |
| `block({ userId, target })` | `{ blocked: true, alreadyBlocked: boolean }`. Safe to repeat. Ends friendship and requests, fires `friends:blocked` (once, not on a repeat) and, if they were friends, `friends:removed` with `reason: 'blocked'` |
| `unblock({ userId, target })` | `{ blocked: false }`. Fires `friends:unblocked` |
| `listBlocks({ userId, limit, offset })` | Cards of the people `userId` has blocked, newest first. Plain cards: the blocker is the one who may see them |
| `isBlocked(a, b)` | `[null, boolean]`: **true if either has blocked the other.** `false` for a guest, nobody, or `a === b` |
| `blockedAmong(userId, ids)` | `[null, [id]]`: which of `ids` have blocked `userId` or been blocked by them. Many at once, for search, which would otherwise ask `isBlocked` for each person it looks at. Guests and unknown ids are never in it |
| `friendsAmong(userId, ids)` | `[null, [id]]`: which of `ids` are `userId`'s accepted friends. Like `blockedAmong` |
| `relationOf({ userId, personId })` | `{ friends, request, blocked, maxFriends }`: `request` is `'sent'`, `'received'` or `null`; `blocked` is whether `userId` blocked `personId`. 404 when `personId` blocked `userId`. What the profile page buttons use |
| `canContact({ from, to, kind })` | See [canContact](#cancontact) |
| `onPersonDeleted(personId)` | `{ removed }`: removes every friendship, request, block and daily-count row of an account and the notifications with its name on them, then fires `friends:removed` (`reason: 'deleted'`) for each friend it had. Called by the profiles part's `profiles:deleted` hook; exported from `server/sdk/friends.js` only, not from the root `sdk.js` (every part has one) |

```js
import { canContact, areFriends, listFriends, isBlocked } from 'kempo-profiles/sdk';

const [, reach] = await canContact({ from: sender.id, to: recipient.id, kind: 'message' });
if(!reach.allowed) return [{ code: 403, msg: 'That person cannot be reached' }, null];

const [, friends] = await listFriends({ userId: me.id, limit: 20 });   // cards, for a picker
```

## HTTP routes

All under `/profile/api`, JSON in and out, errors `{ "error": "message" }` with the status in [Refusals](#refusals). Every route needs an account (no session is 401, a guest, restricted or not, is 403) and the permission named.

| Route | Needs | Answers |
|---|---|---|
| `GET /friends?status=&limit=&offset=` | `friends:manage` | `{ people: [card] }` |
| `POST /friends/requests` | `friends:request` | Body `{ userId }` or `{ username }` (the exact username, any case, a leading `@` is fine; looking it up needs `profile:view`). `201 { status: 'pending', person: card }`, or `200 { status: 'accepted', person: card }` when they had asked you |
| `POST /friends/requests/:userId/accept` | `friends:manage` | `{ status: 'accepted' }`. The Accept button of the notification calls this |
| `POST /friends/requests/:userId/decline` | `friends:manage` | `{ status: 'declined' }`. The Decline button of the notification calls this |
| `DELETE /friends/requests/:userId` | `friends:manage` | `{ cancelled: true }` |
| `DELETE /friends/:userId` | `friends:manage` | `{ removed: true }` |
| `GET /friends/relation/:personId` | any of `friends:manage`, `friends:request`, `blocks:manage` | `{ friends, request, blocked, maxFriends }` |
| `GET /blocks?limit=&offset=` | `blocks:manage` | `{ people: [card] }` |
| `PUT /blocks/:userId` | `blocks:manage` | `{ blocked: true, alreadyBlocked }` |
| `DELETE /blocks/:userId` | `blocks:manage` | `{ blocked: false }` |

`:userId` is the other person's id. A value with a percent sign is decoded first. Never an email in any answer.

## Browser SDK

`import { requestFriend } from '/profile/friends-sdk.js'`. The same names as the server SDK where there is one, each resolving to `[error, data]` (`code` 0 means the network failed). It builds on [`/profile/sdk.js`](profiles.md#browser-sdk).

| Export | Does |
|---|---|
| `listFriends({ status = 'accepted', limit, offset })` | `GET /friends`; resolves with the cards |
| `requestFriend(target)` | `target` is an id, or `{ username }` (or `{ userId }`); resolves with `{ status, person }` |
| `respondToFriendRequest(userId, accept)` | `accept` is a boolean; resolves with `{ status }` |
| `cancelFriendRequest(userId)`, `removeFriend(userId)` | |
| `getRelation(personId)` | `{ friends, request, blocked, maxFriends }` |
| `block(userId)`, `unblock(userId)` | |
| `listBlocks({ limit, offset })` | Resolves with the cards |

## Pages and components

| Address / element (file) | Use |
|---|---|
| `/profile/friends/` | Your friends. A box to add a person by exact username, then three tabs: **Friends** (Remove), **Requests** (received: Accept, Decline; sent: Cancel request) and **Blocked** (Unblock). A guest is told to log in or register; when `friends_enabled` is off it says so. Each button saves itself and answers with a toast; removing a friend asks first |
| `<k-friends-manager>` (`/profile/components/FriendsManager.js`) | The page's element. No attributes. Pages of 50 people, with a "Show more" button when a page was full. A tab is drawn only when the person holds the permission for it (`friends:manage` for Friends and Requests, `blocks:manage` for Blocked; `friends:request` for the add box) |
| `<k-friend-actions>` (`/profile/components/FriendActions.js`) | The buttons for one person: **Add friend**, **Cancel friend request**, **Accept friend request** with **Decline**, **Remove friend**, **Block** and **Unblock**, whichever apply to how you stand to them. Nothing for yourself, for a guest, when friends are off, or when you may do none of it. Attribute `person-id`; without it the element finds the person with `closest('k-profile-view')` (`.profile`, and the `profile-view-loaded` event). Fires a bubbling `friends-changed` (`{ personId, relation }`) after a change |

### On the profile page

`public/friends-profile.global.html` fills two of the [locations](profiles.md#pages-and-components) the profile page declares:

| Location | Contribution |
|---|---|
| `profile-view-scripts` | `<script type="module" src="/profile/components/FriendActions.js">` |
| `profile-view-actions` | `<k-friend-actions slot="actions">` |

It does not use `profile-view-extra`: the friend count is already part of the profile view, and it is what `friendCount` supplies.

Messages in toasts and dialogs never contain a person's name: a toast reads its text as HTML and a display name is whatever the person typed.

## Notifications

A friend request raises one **notification** for the person asked, through kempo's notification system (`createNotification`, owner `kempo-profiles`). Each call is guarded: a kempo without notifications, or a failure to raise one, is logged and never fails the friend request.

| When | Notification |
|---|---|
| A request is made | To the recipient: a `notice` (the bell and the history) titled "Friend request", "*Name* wants to be your friend.", with buttons **Accept** and **Decline**, which call the two answer routes as the person who presses them, and **View profile** when they may open the sender's page. `dedupeKey` is `friend-request:<sender id>:<recipient id>`, so a request sent again re-opens the same notification |
| The request is answered, cancelled, or a block ends it | The recipient's notification is acknowledged and dismissed, so it leaves their list and never offers a button for a request that is gone |
| A request is accepted | To the requester: a `notice` titled "Friend request accepted" (`dedupeKey` `friend-accepted:<requester>:<accepter>`, kept 14 days) with a link to `/profile/friends/`. A decline sends nothing |
| An account is deleted | Notifications the account raised for others are deleted |

## Hooks and events

**Events** are fired with `triggerHook` after the change has happened. A handler that fails is logged and never undoes or fails the action.

| Event | Data |
|---|---|
| `friends:requested` | `{ from, to }` |
| `friends:accepted` | `{ from, to }`: `from` is who asked, `to` who accepted (also when two requests met) |
| `friends:removed` | `{ userId, friendId }`: `userId` ended it. With a `reason` of `'blocked'` (the blocker is `userId`) or `'deleted'` (the deleted account is `userId`) when it was not a plain removal |
| `friends:blocked` | `{ blockerId, blockedId }` |
| `friends:unblocked` | `{ blockerId, blockedId }` |

Not fired: a decline, a cancellation (nobody is told).

**Guard hook** `profiles:before_contact` receives `{ from, to, kind }` from `canContact`, last, after the block and policy checks. Throw `{ code, msg }` to refuse (the answer is `{ allowed: false, reason: 'vetoed', message: msg }`); any other thrown error is logged and also refuses, with a generic message. A veto of `kind: 'friend-request'` makes `requestFriend` answer 403 with that message.

```js
// my-extension/hooks/before-contact.js, declared under "hooks" in my kempo-config.json
export default async ({ from, to, kind }) => {
  if(kind === 'message' && await isSuspended(from)) throw { code: 403, msg: 'Your account cannot send messages right now' };
};
```

**Consumed:** this part has no hook of its own in `kempo-config.json`. When an account is deleted, the profiles part's `profiles:deleted` hook calls `onPersonDeleted`.

## Permissions

| Permission | Allows | In `kempo-profiles:Members` |
|---|---|---|
| `kempo-profiles:friends:request` | Send friend requests (and add by username) | yes |
| `kempo-profiles:friends:manage` | See your friends and requests; accept, decline, cancel and remove | yes |
| `kempo-profiles:blocks:manage` | Block, unblock, see who you blocked | yes |

The first install gives them to `system:Users` with the rest of `Members`. A site that wants friends for some people only takes them from `system:Users` and gives them to a group.

## Settings

Read on every use; a change takes effect without a restart. An update never overwrites one a site changed.

| Setting | Default | Meaning |
|---|---|---|
| `friends_enabled` | `true` | Friend requests, friends and blocks. Off: every route and SDK write is 403 (reading what exists still works) |
| `max_friends` | `500` | Friends one person may have. 0 is unlimited. Lowering it removes nobody; it stops new friendships |
| `friend_requests_per_day` | `30` | Requests one person may send in a rolling 24 hours, counted when sent and not undone by cancelling. 0 is unlimited |
| `contact_policy_default` | `everyone` | What `canContact` applies to a person who has not chosen ([profiles.md](profiles.md#settings)) |

## Tables

| Table | Holds |
|---|---|
| `kempoFriendship` | One row per pair: `id`, `userLow` and `userHigh` (the two user ids in sorted order), `status` (`pending`, `accepted` or `declined`: a declined request is kept so it cannot be asked again within a day, and is never shown to the person who declined), `requestedBy`, `createdAt`, `respondedAt`. Unique on (`userLow`, `userHigh`); `userHigh` indexed |
| `kempoBlock` | `id`, `blockerId`, `blockedId`, `createdAt`. Unique on (`blockerId`, `blockedId`); `blockedId` indexed |
| `kempoFriendRequestLog` | `id`, `senderId`, `createdAt`: every request sent, kept two days, so the daily limit is not escaped by cancelling and asking again. Indexed on (`senderId`, `createdAt`) |

kempo creates tables from their columns and does not read the indexes, so `server/install/friends.js` creates them (checking first, so it is safe on every install and update). The unique indexes are what make a pair one row and a block one row whatever races.
