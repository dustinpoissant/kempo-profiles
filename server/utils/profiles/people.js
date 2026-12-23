import { isGuestId } from 'kempo/server/sdk.js';
import { readConfig } from './settings.js';
import {
  db, sql, findProfile, findProfiles, findProfileByUsername, findAccountNames, insertUserProfile, kempoProfile,
} from './store.js';
import { ensureUserProfile } from './ensure.js';
import { cardOf, placeholderCard } from './cards.js';
import { holds } from './permissions.js';
import * as relations from './relations.js';
import { notify } from './hooks.js';
import { usernameChangeableAt } from './usernames.js';
import { overLimit, resetLimits } from './limits.js';

/*
  Showing people. Everything else on a site asks for people here: a card is what any screen needs to draw one, and it is always
  resolvable by the server for any caller, because games and chat need it to function. What visibility hides is the profile *page*, the
  bio, the friends list and search.
*/

const MAX_IDS = 1000;

/*
  Who is asking, as far as it matters to what they may see. `viewer` is a person id, `null` for a visitor who has not even got a guest
  (treated as a guest), or undefined for "no one in particular" (a server-side call that only wants cards).
*/
const viewerOf = async ({ viewer, restricted }) => {
  if(viewer === undefined) return { given: false, id: null, mayView: true };
  return { given: true, id: viewer, mayView: await holds({ id: viewer, restricted }, 'profile:view') };
};

const effective = (row, config) => ({
  visibility: row?.visibility ?? config.defaultVisibility,
  discoverable: row?.discoverable ?? config.discoverableByDefault,
  contactPolicy: row?.contactPolicy ?? config.contactPolicyDefault,
});

/* May this viewer open this person's profile page? (A block either way has been dealt with before this is asked.) */
const mayOpen = async ({ id, row, config, viewer }) => {
  if(isGuestId(id) || !row?.username) return false;
  const { visibility } = effective(row, config);
  if(!viewer.given) return visibility === 'public';
  if(viewer.id === id) return true;
  if(!viewer.mayView) return false;
  if(visibility === 'public') return true;
  if(visibility === 'friends') return relations.friends(viewer.id, id);
  return false;
};

/*
  Cards for these people, in the same order. Unknown ids get a placeholder, and so does anyone the viewer is blocked from or by.
  Users who have no profile yet get one (with their automatic username) on the way, so nothing needs migrating.
*/
export const getPeople = async (ids, { viewer, restricted = false } = {}) => {
  if(!Array.isArray(ids)) return [{ code: 400, msg: 'ids must be a list' }, null];
  if(ids.length > MAX_IDS) return [{ code: 400, msg: `Ask for at most ${MAX_IDS} people at a time` }, null];

  const config = await readConfig();
  const valid = ids.filter(id => typeof id === 'string' && id);
  const rows = await findProfiles(valid);

  const missingUsers = [...new Set(valid.filter(id => !isGuestId(id) && !rows.has(id)))];
  // One query says who exists at all, and gives the account name of those with no display name
  const accountNames = await findAccountNames(valid.filter(id => !isGuestId(id)));
  for(const id of missingUsers){
    if(!accountNames.has(id)) continue;
    const { row, created } = await insertUserProfile({ id });
    rows.set(id, row);
    if(created) await notify('profiles:created', { personId: id, kind: 'user' });
  }

  const asker = await viewerOf({ viewer, restricted });

  const cards = await Promise.all(ids.map(async (id) => {
    if(typeof id !== 'string' || !id) return placeholderCard(String(id));
    const row = rows.get(id);
    const guest = isGuestId(id);
    if(!guest && !accountNames.has(id)) return placeholderCard(id);
    if(asker.given && asker.id && asker.id !== id && await relations.blocked(asker.id, id)) return placeholderCard(id);

    return cardOf({
      id, row, accountName: accountNames.get(id), guestDisplayNames: config.guestDisplayNames,
      canOpen: await mayOpen({ id, row, config, viewer: asker }),
    });
  }));
  return [null, cards];
};

const safeRow = (row) => {
  if(!row) return row;
  const { guestSessionId, ...rest } = row;
  return rest;
};

/*
  The profile row, made if it is not there yet, without the guest's token. For a guest the token is needed to make a missing row.
*/
export const ensureProfileSafe = async (personId, options = {}) => {
  const { ensureProfile } = await import('./ensure.js');
  const [error, row] = await ensureProfile(personId, options);
  return error ? [error, null] : [null, safeRow(row)];
};

/*
  Your own profile, everything about it, for the screen that edits it: the effective choices, the raw ones (null is "whatever the site
  decides"), and when the username may next change. For a guest it is a card and the display name they chose.
*/
export const getOwnProfile = async ({ personId, guestSessionId, restricted = false } = {}) => {
  const config = await readConfig();
  const guest = isGuestId(personId);
  const accountNames = guest ? new Map() : await findAccountNames([personId]);
  let row = await findProfile(personId);

  if(!guest && !row && accountNames.has(personId)){
    const [error, ensured] = await ensureUserProfile(personId);
    if(error) return [error, null];
    row = ensured;
  }
  if(!guest && !accountNames.has(personId)) return [{ code: 404, msg: 'Person not found' }, null];

  const card = cardOf({ id: personId, row, accountName: accountNames.get(personId), guestDisplayNames: config.guestDisplayNames, canOpen: true });
  if(guest) return [null, { ...card, displayNameChosen: row?.displayName || null, canChooseName: config.guestDisplayNames && !restricted, you: true }];

  return [null, {
    ...card,
    bio: row.bio || '',
    ...effective(row, config),
    chosen: { visibility: row.visibility, discoverable: row.discoverable, contactPolicy: row.contactPolicy },
    displayNameChosen: row.displayName || null,
    accountName: accountNames.get(personId) || null,
    avatarProvider: row.avatar?.provider || 'generated',
    usernameChangeableAt: usernameChangeableAt(row, config),
    you: true,
  }];
};

/*
  Someone else's (or your own) profile page, as the viewer may see it. 404 whenever the viewer may not, whatever the reason, so the
  answer never says whether the person exists: they blocked or are blocked by the viewer, it is private, it is for friends only.
*/
export const getProfile = async (personId, { viewer, restricted = false } = {}) => {
  if(viewer === undefined) return [{ code: 400, msg: 'Say who is looking: viewer is a person id, or null for a visitor' }, null];
  if(typeof personId !== 'string' || !personId) return [{ code: 400, msg: 'A person is required' }, null];

  const notFound = [{ code: 404, msg: 'That profile cannot be found' }, null];
  if(isGuestId(personId)) return notFound;

  const asker = await viewerOf({ viewer, restricted });
  const self = Boolean(viewer) && viewer === personId;
  if(!asker.mayView && !self) return [{ code: 403, msg: 'You cannot view profiles' }, null];

  const [error, row] = await ensureUserProfile(personId);
  if(error) return notFound;

  const config = await readConfig();
  if(!self && viewer && await relations.blocked(viewer, personId)) return notFound;
  if(!self && !await mayOpen({ id: personId, row, config, viewer: asker })) return notFound;

  const names = await findAccountNames([personId]);
  const card = cardOf({ id: personId, row, accountName: names.get(personId), guestDisplayNames: config.guestDisplayNames, canOpen: true });
  const count = config.friendsEnabled ? await relations.friendCountOf(personId) : null;

  return [null, {
    ...card,
    bio: row.bio || '',
    ...effective(row, config),
    ...(count === null ? {} : { friendCount: count }),
    you: self,
  }];
};

/*
  Resolves a username (as typed, a leading @ is fine) to a card. 404 if there is no such person or the viewer is blocked from or by
  them, and nothing else says which.
*/
export const findByUsername = async (username, { viewer, restricted = false } = {}) => {
  if(typeof username !== 'string') return [{ code: 400, msg: 'A username must be text' }, null];
  const lower = username.trim().replace(/^@/, '').toLowerCase();
  const notFound = [{ code: 404, msg: 'That person cannot be found' }, null];
  if(!lower || lower.length > 100) return notFound;

  const asker = await viewerOf({ viewer, restricted });
  if(asker.given && !asker.mayView) return [{ code: 403, msg: 'You cannot view profiles' }, null];

  const row = await findProfileByUsername(lower);
  if(!row || row.kind !== 'user') return notFound;
  if(asker.given && asker.id && asker.id !== row.id && await relations.blocked(asker.id, row.id)) return notFound;

  const config = await readConfig();
  const names = row.displayName ? new Map() : await findAccountNames([row.id]);
  return [null, cardOf({
    id: row.id, row, accountName: names.get(row.id), guestDisplayNames: config.guestDisplayNames,
    canOpen: await mayOpen({ id: row.id, row, config, viewer: asker }),
  })];
};

/*
  Search. Finds only people who chose to be found (or the site chose for them) and whose profile page the searcher may open, by their
  username or the name they are shown by, never the person asking and never anyone who has blocked them or they have blocked. Two
  things search through here, and they share every rule: `searchPeople` (the SDK and its HTTP route: the start of a name) and the
  kempo-search handler (hooks/search.js: any part of a name, with a total). Each has its own per-minute limit, in memory, so each
  server process counts its own.
*/
export const resetSearchLimits = resetLimits;

const escapeLike = text => text.replace(/[\\%_]/g, character => `\\${character}`);
const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

/* What was typed, as it is searched for: no @, no case, one space between words. */
export const searchTermOf = text => text.trim().replace(/^@/, '').replace(/\s+/g, ' ').toLowerCase();

/* The most people one search looks through before the ones the searcher may not see are taken out. */
const SCAN_MAX = 2000;

/*
  The searcher must be able to open the page, so the people found are the ones a click leads somewhere for: public profiles, and
  friends-only ones when the searcher is a friend. A private profile is never found, and nobody is found by a searcher who may not
  view profiles at all (`mayView`, which is whether they hold `profile:view`).

  `viewer` is { id, mayView }: `id` is the person asking, or null for a visitor who is not signed in (nobody has blocked them and
  nobody is their friend). `match` is 'prefix' (the name starts with the text) or 'contains'. Best first: the whole name, then the
  start of one, then the start of a word in one, then anywhere in one, which is the order kempo-search scores in; equals sort by
  username. `limit` and `offset` take a page of the people found; `total` is how many there are in all, and is only worked out when
  `total: true` (it takes one more query when more than `scan` people matched).

  Resolves { people: [{ id, username, displayName, avatarVersion }], total } where displayName is the name shown (a display name, else
  the account's name). Never anything else about a person, and never an email: the account table is only asked for its name.
*/
export const findFindable = async ({
  term, match = 'prefix', viewer, discoverableByDefault, defaultVisibility, limit, offset = 0, scan = SCAN_MAX, total: wantTotal = false,
}) => {
  if(!viewer.mayView) return { people: [], total: 0 };

  const prefix = `${escapeLike(term)}%`;
  const contains = `%${escapeLike(term)}%`;
  const word = `(^|[ _./:-])${escapeRegex(term)}`;
  const username = sql.raw('p."usernameLower"');
  const shown = sql.raw('lower(coalesce(p."displayName", u."name"))');

  const matches = (column) => (match === 'contains' ? sql`${column} LIKE ${contains} ESCAPE '\\'` : sql`${column} LIKE ${prefix} ESCAPE '\\'`);
  const rankOf = column => sql`(CASE WHEN ${column} = ${term} THEN 4 WHEN ${column} LIKE ${prefix} ESCAPE '\\' THEN 3
    WHEN ${column} ~ ${word} THEN 2 WHEN ${column} LIKE ${contains} ESCAPE '\\' THEN 1 ELSE 0 END)`;
  const notViewer = viewer.id ? sql`p."id" <> ${viewer.id}` : sql`true`;

  const where = sql`p."kind" = 'user'
    AND p."usernameLower" IS NOT NULL
    AND ${notViewer}
    AND coalesce(p."discoverable", ${discoverableByDefault}) = true
    AND coalesce(p."visibility", ${defaultVisibility}) IN ('public', 'friends')
    AND (${matches(username)} OR ${matches(shown)})`;

  const scanned = await db.execute(sql`
    SELECT p."id", p."username", p."displayName", u."name" AS "accountName", p."avatarVersion",
      coalesce(p."visibility", ${defaultVisibility}) AS "visibility"
    FROM "kempoProfile" p
    LEFT JOIN "user" u ON u."id" = p."id"
    WHERE ${where}
    ORDER BY GREATEST(${rankOf(username)}, ${rankOf(shown)}) DESC, p."usernameLower" ASC, p."id" ASC
    LIMIT ${scan}
  `);

  const rows = [...scanned];
  const ids = rows.map(row => row.id);
  const blocked = viewer.id ? await relations.blockedAmong(viewer.id, ids) : new Set();
  const friendsOnly = rows.filter(row => row.visibility === 'friends' && !blocked.has(row.id)).map(row => row.id);
  const friends = viewer.id && friendsOnly.length ? await relations.friendsAmong(viewer.id, friendsOnly) : new Set();

  const allowed = rows.filter(row => !blocked.has(row.id) && (row.visibility === 'public' || friends.has(row.id)));

  let total = allowed.length;
  if(wantTotal && rows.length >= scan){
    // More matched than were looked through: the rest are counted as they are, without the blocks and friends-only checks
    const [{ count }] = [...await db.execute(sql`SELECT count(*)::int AS "count" FROM "kempoProfile" p LEFT JOIN "user" u ON u."id" = p."id" WHERE ${where}`)];
    total += Math.max(0, Number(count) - rows.length);
  }

  return {
    people: allowed.slice(offset, offset + limit).map(row => ({
      id: row.id,
      username: row.username,
      displayName: row.displayName || row.accountName || 'Someone',
      avatarVersion: row.avatarVersion || 0,
    })),
    total,
  };
};

export const searchPeople = async ({ query, viewer, restricted = false, limit } = {}) => {
  if(typeof viewer !== 'string' || !viewer) return [{ code: 400, msg: 'Say who is searching' }, null];
  if(typeof query !== 'string') return [{ code: 400, msg: 'A search must be text' }, null];

  const term = searchTermOf(query);
  if(Array.from(term).length < 2) return [{ code: 400, msg: 'Type at least 2 characters to search' }, null];
  if(Array.from(term).length > 50) return [{ code: 400, msg: 'That search is too long' }, null];

  if(!await holds({ id: viewer, restricted }, 'people:search')) return [{ code: 403, msg: 'You cannot search for people' }, null];

  const config = await readConfig();
  if(overLimit('search', viewer, config.searchPerMinute)) return [{ code: 429, msg: 'You are searching too fast. Wait a moment' }, null];

  const wanted = Math.max(1, Math.min(Number.isInteger(limit) && limit > 0 ? limit : config.searchResultsMax, config.searchResultsMax));
  const { people } = await findFindable({
    term,
    match: 'prefix',
    viewer: { id: viewer, mayView: await holds({ id: viewer, restricted }, 'profile:view') },
    discoverableByDefault: config.discoverableByDefault,
    defaultVisibility: config.defaultVisibility,
    limit: wanted,
    scan: wanted * 3 + 10,
  });
  return getPeople(people.map(person => person.id), { viewer, restricted });
};

export { safeRow, effective };
