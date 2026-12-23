import path from 'path';
import { pathToFileURL } from 'url';
import { installExtension, uninstallExtension, clearHandlerCache } from 'kempo/server/sdk.js';
import { invalidateScopeCache } from 'kempo/server/utils/extensions/scopeCache.js';
import { resolveAccess, search as kempoSearch } from 'kempo-search/sdk';
import { root, db, ok, expect, fakeResponse, fakeRequest } from './harness.js';
import { person } from './people.js';
import hook from '../../hooks/search.js';

/*
  Helpers for the people-in-kempo-search suites, on top of the harness (which they only read).

    person(label, options)       (from people.js) a signed-in user with a profile: { username, displayName, discoverable (default true), visibility, name }
    handler(who, text, options)  calls the profiles search hook the way kempo-search does, for `who` (a person from makeUser or makeGuest, or
                                 null for a visitor who is not signed in), and returns { results, totals } as the hook left them
    searchAs(who, body)          a search through the real kempo-search (its `search()` SDK), for the same kinds of `who`
    postAs(who, body)            the real kempo-search `POST /search-api` route handler
    countQueries(work)           runs `work` and says how many times the people query (db.execute) ran
    installSearch/uninstallSearch   kempo-search installed in the test database the way a site installs it
*/

/* What kempo-search works out about whoever is searching: { user, permissions, isAdmin }. A visitor with no session has none of it. */
const accessOf = async (who) => {
  const [error, access] = await resolveAccess({ token: who && !who.id?.startsWith?.('guest:') ? who.token : null });
  expect(!error, `could not resolve who is searching: ${JSON.stringify(error)}`);
  return access;
};

export const handler = async (who, text, { window = 20, types = ['person'], limit = window, offset = 0 } = {}) => {
  const access = await accessOf(who);
  const results = Object.fromEntries(types.map(type => [type, []]));
  const totals = {};
  await hook(Object.freeze({ search: text, types, limit, offset, window, ...access, results, totals }));
  return { results, totals };
};

export const searchAs = async (who, body) => {
  const [error, data] = await kempoSearch({ types: ['person'], ...body, token: who && !who.id?.startsWith?.('guest:') ? who.token : undefined });
  return error ? { error } : data;
};

const searchRoute = await import(pathToFileURL(path.join(root, 'node_modules', 'kempo-search', 'public', 'POST.js')).href);

export const postAs = async (who, body) => {
  const response = fakeResponse();
  await searchRoute.default(fakeRequest({ cookies: who && !who.id?.startsWith?.('guest:') ? { session_token: who.token } : {}, body }), response);
  expect(response.ended, 'POST /search-api never answered');
  return { status: response.statusCode, body: response.body };
};

export const listTypes = async () => (await import(pathToFileURL(path.join(root, 'node_modules', 'kempo-search', 'server', 'utils', 'search', 'listTypes.js')).href)).default();

export const countQueries = async (work) => {
  let queries = 0;
  const original = db.execute;
  db.execute = (...args) => {
    queries++;
    return original(...args);
  };
  try {
    await work();
  } finally {
    // kempo's database module replaces `execute` itself (to answer the same shape on both databases), so put that one back
    db.execute = original;
  }
  return queries;
};

export const installSearch = async () => {
  const [error] = await installExtension({ name: 'kempo-search' });
  if(error) throw new Error(`could not install kempo-search: ${error.msg}`);
  clearHandlerCache();
  invalidateScopeCache();
};

export const uninstallSearch = async () => {
  await uninstallExtension({ name: 'kempo-search', purgeData: true }).catch(() => {});
  clearHandlerCache();
  invalidateScopeCache();
};

export { person };
