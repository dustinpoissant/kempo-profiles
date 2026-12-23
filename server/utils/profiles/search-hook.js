import { readBoolean, readChoice, readNumber, VISIBILITIES } from './settings.js';
import { holds } from './permissions.js';
import { findFindable, searchTermOf } from './people.js';
import { overLimit } from './limits.js';
import { profileUrlOf, avatarUrlOf } from './cards.js';

/*
  People in a kempo-search search: the `person` type. hooks/search.js is the handler kempo-search calls; this is what it does, kept
  here so nothing outside that one file has anything to do with kempo-search being there.

  It is the same search as `searchPeople` (people.js: findFindable), and so has the same privacy rules: the visitor needs
  `people:search`, only people who chose to be found (or the site chose for them) whose page the visitor may open, never the visitor,
  anyone who has blocked them or been blocked by them, a guest or an email. What differs is how it matches (any part of a username or
  of the name shown, since kempo-search is a substring search) and that it says how many matched in all, so a results page can page.

  Nothing here throws at the search: a visitor who may not search, a search that is too short or too fast, and a failure all answer
  with no results, which looks the same as nobody being found.
*/

export const TYPE = 'person';

/* kempo-search pages the combined list itself, so asking for a page far down costs a long window; this is as far down as it goes. */
export const WINDOW_MAX = 500;

const PERMISSION = 'kempo-profiles:people:search';
const VIEW = 'kempo-profiles:profile:view';

/* The one bucket every visitor who is not signed in shares: kempo-search does not say who they are. */
const ANONYMOUS = '\u0000anonymous';

let lastLogged = 0;
const logOncePerMinute = (message) => {
  if(Date.now() - lastLogged < 60000) return;
  lastLogged = Date.now();
  console.warn(`[kempo-profiles] ${message}`);
};

export const resetLog = () => { lastLogged = 0; };

/*
  The score of a result, the way kempo-search scores its own: `scoreText` from `kempo-search/sdk`, which hooks/search.js hands over.
  This is only used when that could not be loaded (the same rules, written out): the whole field, then its start, then a word's start,
  then anywhere in it.
*/
export const fallbackScore = ({ query, fields }) => {
  const phrase = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean).join(' ');
  if(!phrase) return 0;
  let best = 0;
  for(const { text, weight = 1 } of fields){
    const value = String(text ?? '').toLowerCase();
    if(!value) continue;
    const score = value === phrase ? 1 : value.startsWith(phrase) ? 0.9
      : [' ', '-', '_', '/', '.', ':'].some(character => value.includes(character + phrase)) ? 0.8
        : value.includes(phrase) ? 0.65 : 0;
    best = Math.max(best, score * weight);
  }
  return Math.round(best * 10000) / 10000;
};

/*
  `input` is what the search hook is given (see kempo-search's README), plus `scoreText`.
*/
export const searchPeopleForHook = async ({ search, types, window, user, permissions = [], isAdmin = false, results, totals, scoreText = fallbackScore }) => {
  if(!Array.isArray(types) || !types.includes(TYPE) || !results || !Array.isArray(results[TYPE])) return;

  // Who may search is decided before the database is read. A visitor who is not signed in holds what system:Guests holds.
  const viewerId = user?.id || null;
  const may = viewerId
    ? (name => isAdmin || permissions.includes(name))
    : null;
  const canSearch = may ? may(PERMISSION) : await holds({ id: null }, 'people:search');
  if(!canSearch) return;

  if(typeof search !== 'string') return;
  const term = searchTermOf(search);
  const length = Array.from(term).length;
  if(length < 2 || length > 50) return;

  if(!Number.isInteger(window) || window < 1) return;
  const wanted = Math.min(window, WINDOW_MAX);

  const perMinute = await readNumber('search_hook_per_minute');
  if(overLimit('search-hook', viewerId || ANONYMOUS, perMinute)){
    logOncePerMinute(`People search through kempo-search is limited to ${perMinute} a minute for ${viewerId ? 'a person' : 'visitors who are not signed in'}; the rest get no results`);
    return;
  }

  const [discoverableByDefault, defaultVisibility, mayView] = await Promise.all([
    readBoolean('discoverable_by_default'),
    readChoice('default_visibility', VISIBILITIES),
    may ? may(VIEW) : holds({ id: null }, 'profile:view'),
  ]);

  const { people, total } = await findFindable({
    term,
    match: 'contains',
    viewer: { id: viewerId, mayView },
    discoverableByDefault,
    defaultVisibility,
    limit: wanted,
    total: true,
  });

  for(const person of people){
    results[TYPE].push({
      score: scoreText({ query: term, fields: [{ text: person.username }, { text: person.displayName }] }),
      url: profileUrlOf(person.username),
      title: person.displayName,
      description: `@${person.username}`,
      username: person.username,
      displayName: person.displayName,
      avatarUrl: avatarUrlOf(person.id, person.avatarVersion),
    });
  }
  totals[TYPE] = total;
};
