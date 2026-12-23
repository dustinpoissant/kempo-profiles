# Using kempo-profiles from another extension

How kempo-chat, kempo-game and any other extension show people, reach them and add to them through kempo-profiles. Every call below is in the reference pages: [profiles.md](profiles.md) for people and pictures, [friends.md](friends.md) for `canContact` and friendships, [profile-groups.md](profile-groups.md) for profile groups. Profile groups are communities of people, not kempo's user groups that hold permissions.

All server functions are imported from the package's SDK and return `[error, data]`:

```js
import { getPeople, findByUsername, searchPeople } from 'kempo-profiles/sdk';
```

Everything here is optional on the other side. An extension that wants to work with or without kempo-profiles checks first (see [Working with or without it](#working-with-or-without-it)).

## Show people: replace reading the account name

Do not read `schema.user.name` to draw a person. Ask for cards, which add the display name a person chose, their username, their picture and a link to their page, and which hide a person from someone blocked from or by them.

```js
const [error, cards] = await getPeople(rows.map(row => row.userId), { viewer: session.user.id, restricted: session.restricted });
const byId = new Map(cards.map(card => [card.id, card]));
// card: { id, kind, username, displayName, avatarUrl, profileUrl }
```

- `getPeople` takes user ids and guest public ids together (`guestPublicId(token)`), keeps the order, makes a placeholder (`displayName: 'Someone'`) for an id it does not know, and creates profiles lazily, so there is nothing to migrate.
- Pass `viewer` whenever there is someone looking. Without one, a card never hides anybody; that is right for a server-side job, wrong for a roster sent to a person.
- Never send a guest's token to another person. A guest's id in a card is the public id.

The first two places this replaces:

| In | Was | Now |
|---|---|---|
| kempo-chat `namesOf` | account name, then a numbered guest | `getPeople(ids, { viewer })`, then `card.displayName` |
| kempo-game `findNames` and its nicknames | the nickname, the account name, a numbered guest | `getPeople(ids, { viewer })`, then `card.displayName`; the nickname table and route go |

On a page, draw people with the components, which fetch cards in one request for a whole list:

```html
<script type="module" src="/profile/components/ProfileCard.js"></script>
<k-profile-card person-id="..."></k-profile-card>

<script type="module" src="/profile/components/ProfileAvatar.js"></script>
<k-avatar .src=${card.avatarUrl} .name=${card.displayName} size="32"></k-avatar>
```

After a person changes their own profile, call `forgetPerson(id)` from `/profile/sdk.js` so a card on the page is fetched again.

## Reach people: ask before you start something

Starting a conversation or a game with someone is a decision for them, and for the site. Ask `canContact` before you do, with a `kind` that names what you are about to do:

```js
import { canContact } from 'kempo-profiles/sdk';

const [error, answer] = await canContact({ from: me.id, to: them.id, kind: 'message' });
if(error) return respond(error);
if(!answer.allowed) return respond({ code: 403, msg: 'You cannot message this person' });   // answer.reason: 'blocked' | 'policy' | 'guest' | 'vetoed'
```

- kempo-chat calls it with `kind: 'message'` before opening a direct conversation, kempo-game with `kind: 'game'` before an invitation. The friends part uses `'friend-request'` and the profile groups part `'profile-group-invite'`. `kind` is a free string.
- The answer is built from blocks (either way), the person's own `contactPolicy` (or the site's `contact_policy_default`), whether the person is a guest, and the `profiles:before_contact` guard hook that a site-specific extension can use to veto. A "friends only" site, blocks and each person's choice then work everywhere with no code of yours.
- Do not tell the person *why* it failed when the reason is a block: say the person cannot be contacted.

## Pick people

kempo-profiles ships no user picker, only the pieces. Build one from:

- `searchPeople({ query, viewer })`: people who chose to be found, by the start of a username or name. Rate limited per person.
- `listFriends({ userId, status, limit, offset })` (friends part): a person's friends as cards.
- `findByUsername(username, { viewer })`: an exact lookup of a person who may not be discoverable, which is how "add by username" works.

Draw each result with `<k-profile-card>` and put your own button in its `actions` slot.

## Mentions

`findByUsername('@sam_42', { viewer })` resolves an `@username` to a card (any case, with or without the `@`). It answers 404 for no one and for someone who blocked the viewer, with the same message.

## Chat rooms from profile groups

The seam for a later chat room that means "the members of profile group X" is two functions of the profile groups part and its events:

- `listProfileGroupMembers({ ... })` and `isProfileGroupMember(profileGroupId, userId)` say who is in.
- Listen to `profile-groups:member_joined`, `:member_left`, `:member_removed`, `:member_banned` and `:deleted` to stay in step.

kempo-profiles itself has no chat code.

## Know when a person changes

Register a handler in your `kempo-config.json`:

```json
{ "hooks": { "profiles:updated": "./hooks/profile-updated.js", "profiles:deleted": "./hooks/profile-deleted.js" } }
```

```js
// hooks/profile-deleted.js
export default async ({ personId }) => {
  // remove what you keep about this person
};
```

`profiles:updated` carries `{ personId, changed, actor? }`; `profiles:username_changed` `{ personId, from, to, actor }`; `profiles:created` `{ personId, kind }`; `profiles:deleted` `{ personId }`. Handlers run one at a time, so start slow work and return. A handler that throws is logged and changes nothing.

## Add a button to a profile page

The profile page at `/profile/u/<username>` has three locations. Fill them from a `*.global.html` file in your `public/` directory, and give your element the slot it belongs in. Find the person with `closest('k-profile-view')`; do not reach into its DOM.

```html
<!-- public/profile-message-button.global.html -->
<content location="profile-view-scripts"><script type="module" src="/chat-api/components/MessageButton.js"></script></content>
<content location="profile-view-actions"><k-chat-message-button slot="actions"></k-chat-message-button></content>
```

```js
// /chat-api/components/MessageButton.js
const view = this.closest('k-profile-view');
view.personId;      // the person's id, once the profile has loaded
view.profile;       // the same object getProfile resolves with
view.addEventListener('profile-view-loaded', ({ detail }) => { /* detail.profile */ });
```

| Location | Where | What belongs in it |
|---|---|---|
| `profile-view-scripts` | Page, outside the view | The `<script type="module">` defining your element |
| `profile-view-actions` | Inside the view, beside the person | Buttons for this person |
| `profile-view-extra` | Inside the view, below the bio | More about the person |

## Add an avatar provider

An avatar provider turns what a person saved into an image. Declare it in your `kempo-config.json`. kempo reads the config from the extension table, so nothing is loaded at startup and disabling your extension removes the provider (people who chose it fall back to the generated picture):

```json
{
  "profiles": {
    "avatarProviders": [
      { "name": "builder", "label": "Avatar builder", "module": "./avatar.js" }
    ]
  }
}
```

- `name` is letters, numbers, dots, dashes and underscores, starting with a letter or number. The provider's id is `<your extension>:<name>`.
- `label` is what a person is shown (default: `name`).
- `module` is a path inside your package, starting with `./`. A path that leaves the package leaves the provider out, with a warning in the log. The module is loaded when first needed and kept.

The module exports `resolve` and, optionally, `validate`:

```js
// avatar.js
/* Called when someone chooses this provider. Return [error, data] with the data to keep (at most 20 KB as JSON). */
export const validate = (data) => {
  if(!data || !/^#[0-9a-f]{6}$/i.test(data.color)) return [{ code: 400, msg: 'A colour like #aa00cc is needed' }, null];
  return [null, { color: data.color.toLowerCase() }];
};

/* Called for every request for the picture. Return one of: { svg }, { redirect }, { image, contentType }. */
export const resolve = ({ personId, data, name }) => ({
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="${data.color}"/></svg>`,
});
```

| `resolve` argument | Meaning |
|---|---|
| `personId` | Whose picture |
| `data` | What `validate` returned when they chose it |
| `name` | The name the person is shown by, for a picture drawn from it |

| `resolve` answer | Served as |
|---|---|
| `{ svg: string }` | `image/svg+xml`, sent with a policy that forbids script |
| `{ image: Buffer, contentType }` | The image; `contentType` is `image/png`, `image/jpeg` or `image/webp` |
| `{ redirect: string }` | A 302 to a path on the site (`/x`, not `//x`) or an `http` or `https` address; anything else is the generated picture |

Anything else, an exception, or a module that cannot be loaded, is the generated picture, and the cause is logged. A person chooses your provider with `setAvatar({ personId, provider: 'your-extension:builder', data })` (or `PUT /profile/api/me/avatar`); `GET /profile/api/avatar-providers` lists it. kempo-profiles builds no avatar editor: the editor is yours, and calls `chooseAvatar(provider, data)` from `/profile/sdk.js`.

## Working with or without it

An extension that must run on a site that has not installed kempo-profiles declares it as a suggested peer and checks at run time:

```json
{ "suggestedPeers": [{ "name": "kempo-profiles", "reason": "Display names, pictures and friends for the people in your games" }] }
```

```js
const people = await import('kempo-profiles/sdk').catch(() => null);
const [error, cards] = people ? await people.getPeople(ids, { viewer }) : [null, ids.map(id => ({ id, displayName: accountNames.get(id) }))];
```

An extension that cannot work without it lists `"dependencies": ["kempo-profiles"]`, and kempo then refuses to install or enable it until kempo-profiles is installed and enabled.

## Rules for code that uses it

- Pass `viewer` when someone is looking, and never show a person a card you made without it.
- Treat `profileUrl: null` as "do not link".
- Never put an email, a guest's token or a person's bio in something other people receive. A card has none of them; do not add them.
- Respect `friends_enabled` and `profile_groups_enabled`: the friends and profile groups SDKs answer 403 "turned off" when a site switches them off.
