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
  Search. Finds only people who chose to be found (or the site chose for them), by the start of their username or of the name they
  are shown by, never the person asking and never anyone who has blocked them or they have blocked. Rate limited per person,
  in memory, so each server process counts its own.
*/
const searches = new Map();

export const resetSearchLimits = () => searches.clear();

const escapeLike = text => text.replace(/[\\%_]/g, character => `\\${character}`);

const overLimit = (viewer, perMinute) => {
  if(!perMinute) return false;
  const now = Date.now();
  const recent = (searches.get(viewer) || []).filter(time => now - time < 60000);
  if(recent.length >= perMinute){
    searches.set(viewer, recent);
    return true;
  }
  recent.push(now);
  searches.set(viewer, recent);
  return false;
};

export const searchPeople = async ({ query, viewer, restricted = false, limit } = {}) => {
  if(typeof viewer !== 'string' || !viewer) return [{ code: 400, msg: 'Say who is searching' }, null];
  if(typeof query !== 'string') return [{ code: 400, msg: 'A search must be text' }, null];

  const term = query.trim().replace(/^@/, '').toLowerCase();
  if(Array.from(term).length < 2) return [{ code: 400, msg: 'Type at least 2 characters to search' }, null];
  if(Array.from(term).length > 50) return [{ code: 400, msg: 'That search is too long' }, null];

  if(!await holds({ id: viewer, restricted }, 'people:search')) return [{ code: 403, msg: 'You cannot search for people' }, null];

  const config = await readConfig();
  if(overLimit(viewer, config.searchPerMinute)) return [{ code: 429, msg: 'You are searching too fast. Wait a moment' }, null];

  const wanted = Math.max(1, Math.min(Number.isInteger(limit) && limit > 0 ? limit : config.searchResultsMax, config.searchResultsMax));
  const pattern = `${escapeLike(term)}%`;

  const found = await db.execute(sql`
    SELECT p."id" FROM "kempoProfile" p
    LEFT JOIN "user" u ON u."id" = p."id"
    WHERE p."kind" = 'user'
      AND p."usernameLower" IS NOT NULL
      AND p."id" <> ${viewer}
      AND coalesce(p."discoverable", ${config.discoverableByDefault}) = true
      AND (p."usernameLower" LIKE ${pattern} ESCAPE '\\' OR lower(coalesce(p."displayName", u."name")) LIKE ${pattern} ESCAPE '\\')
    ORDER BY (p."usernameLower" = ${term}) DESC, p."usernameLower" ASC
    LIMIT ${wanted * 3 + 10}
  `);

  const ids = [];
  for(const { id } of found){
    if(ids.length >= wanted) break;
    if(await relations.blocked(viewer, id)) continue;
    ids.push(id);
  }
  return getPeople(ids, { viewer, restricted });
};

export { safeRow, effective };
