import { cp, rm, symlink, lstat, mkdir, writeFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { randomUUID } from 'crypto';
import { sql, eq, like, and } from 'drizzle-orm';
import {
  db, schema, installExtension, uninstallExtension, createUser, addUserToGroup, createSession, createGuest, deleteGuest, guestPublicId,
  setSetting, declaredValue, createHook, clearHandlerCache,
} from 'kempo/server/sdk.js';
import { invalidateScopeCache } from 'kempo/server/utils/extensions/scopeCache.js';
import { seedDatabase } from './db.js';
import { kempoProfile, kempoProfileUsernameHold, kempoProfileAvatar } from '../../server/db/schema.js';
import { clearAvatarModuleCache } from '../../server/utils/profiles/avatars.js';
import { resetSearchLimits } from '../../server/utils/profiles/people.js';
import { useRelations } from '../../server/utils/profiles/relations.js';

/*
  The test harness for kempo-profiles. Every suite (profiles, friends, profile groups) uses it, so its API is the contract:

    install()               a clean site: kempo's own groups seeded, kempo-profiles and a test avatar provider installed THE WAY A SITE
                            INSTALLS THEM (through kempo's own installExtension, so the declared tables, permissions, groups, settings,
                            hooks and install.js are exactly what a real install does). Safe to call again; it uninstalls first.
    uninstall()             removes everything install() and the tests made.
    purgeData()             empties this extension's tables and removes every test user and guest. Call at the start of a test.

    makeUser(label, opts)   a real account (opts.member = false leaves them with only what system:Users has; opts.admin puts them in
                            kempo-profiles:Administrators; opts.moderator in kempo-profiles:Moderators; opts.groups adds any groups).
                            Returns { id, email, name, token } where `token` is a login session.
    makeGuest()             a real guest session: { token, id } with id = guestPublicId(token). Deleted by purgeData.
    grantGuests(name) / revokeGuests(name)    give or take a permission of system:Guests (short names: 'profile:view').
    grantUsers(name) / revokeUsers(name)      the same for system:Users.
    setConfig(name, value)  change one of this extension's settings, as the admin would. resetConfig() puts all back.
    asUser(user) / asGuest(guest, extra)      the `request` fields kempo gives a route for each.
    fakeRequest(options)    a request object a route can read: { cookies, guest, restricted, params, query, body }.
    callRoute('me/GET.js', options)           (options as for fakeRequest, e.g. { ...asUser(ann), body }) imports the route file under public/api, runs it with a fake response, and resolves with
                            { status, body, headers, ended } (body is the parsed JSON, or the Buffer/string the route ended with).
    installHooks(events, opts) / removeHooks() / hookLog()   real kempo hooks that record what they receive; `refuse` makes a guard throw.
    useRelations(provider)  stand in for the friends part (isBlocked, areFriends, friendCount) so profiles are tested apart from it.
    expect(condition, message), ok([error, data], what), refused([error, data], code, what), wait, until.

  It refuses to run against a database whose name does not end in `_test` unless it is the in-memory unit tier, since these helpers
  delete every profile and every test user.
*/

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const EXTENSION = 'kempo-profiles';
export const FIXTURE = 'kempo-profiles-test-avatars';
export const PASSWORD = 'ProfileTest123!';
export const EMAIL_PATTERN = 'profiles-test-%@test.local';

const nodeModules = path.join(root, 'node_modules');
const fixtureTarget = path.join(nodeModules, FIXTURE);
const selfLink = path.join(nodeModules, EXTENSION);

const databaseName = (process.env.DATABASE_URL || '').split('/').pop().split('?')[0];
const inMemory = process.env.KEMPO_DB === 'pglite';

export const databaseReachable = (inMemory || /_test$/.test(databaseName))
  && await db.execute(sql`select 1`).then(() => true).catch(() => false);

if(!databaseReachable && process.env.KEMPO_TEST_TIER === 'integration'){
  throw new Error('The integration tier needs DATABASE_URL pointing at a throwaway Postgres named *_test with the schema applied (npx drizzle-kit push --force).');
}

export const skipReason = () => (
  /_test$/.test(databaseName)
    ? 'no reachable database, set DATABASE_URL to a Postgres with kempo\'s and this extension\'s schema applied (npx drizzle-kit push)'
    : `DATABASE_URL must name a database ending in _test (got "${databaseName}"): these suites delete every profile and every test user`
);

export const skipped = name => ({
  [`${name} (SKIPPED)`]: async ({ pass }) => pass(`skipped: ${skipReason()}`),
});

const exists = target => lstat(target).then(() => true).catch(() => false);

/*
  The extension has to live at node_modules/kempo-profiles for kempo to find its hooks and its public routes, as it does on a site. In
  this repo that is a link back to the checkout.
*/
const link = async () => {
  if(await exists(selfLink)) await rm(selfLink, { recursive: true, force: true });
  await symlink(root, selfLink, 'junction');
};

/*
  Checks and helpers shared by the suites
*/

export const expect = (condition, message) => {
  if(!condition) throw new Error(message);
};

export const ok = ([error, data], what) => {
  expect(error === null, `${what} should succeed, got ${JSON.stringify(error)}`);
  return data;
};

export const refused = ([error, data], code, what) => {
  expect(error?.code === code && data === null, `${what} should be refused with ${code}, got ${JSON.stringify([error, data])}`);
  return error;
};

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export const until = async (condition, description, timeout = 4000) => {
  const deadline = Date.now() + timeout;
  while(Date.now() < deadline){
    if(await condition()) return;
    await wait(10);
  }
  throw new Error(`timed out waiting for ${description}`);
};

/*
  Users and guests
*/

const guestTokens = [];
let counter = 0;

const GROUPS = { admin: 'kempo-profiles:Administrators', moderator: 'kempo-profiles:Moderators', creator: 'kempo-profiles:Group Creators' };

export const makeUser = async (label, { admin = false, moderator = false, creator = false, groups = [], name } = {}) => {
  const email = `profiles-test-${label}-${Date.now()}-${++counter}@test.local`;
  const display = name ?? `Tester ${label}`;
  const [error, created] = await createUser({ name: display, email, password: PASSWORD, emailVerified: true });
  if(error) throw new Error(`could not create ${label}: ${error.msg}`);
  const id = created.user?.id || created.id;

  const wanted = [...groups, ...(admin ? [GROUPS.admin] : []), ...(moderator ? [GROUPS.moderator] : []), ...(creator ? [GROUPS.creator] : [])];
  for(const group of wanted){
    const [groupError] = await addUserToGroup(id, group);
    if(groupError) throw new Error(`could not add ${label} to ${group}: ${groupError.msg}`);
  }

  const [sessionError, session] = await createSession(id);
  if(sessionError) throw new Error(`could not log ${label} in: ${sessionError.msg}`);
  return { id, email, name: display, password: PASSWORD, token: session.sessionToken };
};

export const makeGuest = async () => {
  const [error, created] = await createGuest();
  if(error) throw new Error('could not start a guest');
  guestTokens.push(created.token);
  return { token: created.token, id: guestPublicId(created.token) };
};

/* The fields of a route's `request` for each kind of person */
export const asUser = user => ({ cookies: { session_token: user.token } });
export const asGuest = (guest, extra = {}) => ({ cookies: {}, guest: { token: guest.token }, ...extra });

const guestGroup = async (name) => {
  await db.insert(schema.group).values({ name, description: name, owner: 'system', createdAt: new Date() }).onConflictDoNothing();
};

const full = name => (name.startsWith('kempo-profiles:') ? name : `kempo-profiles:${name}`);

const grant = async (group, name) => {
  await guestGroup(group);
  await db.insert(schema.groupPermission).values({ id: randomUUID(), groupName: group, permissionName: full(name), createdAt: new Date() }).onConflictDoNothing();
};
const revoke = (group, name) => db.delete(schema.groupPermission).where(and(eq(schema.groupPermission.groupName, group), eq(schema.groupPermission.permissionName, full(name))));

export const grantGuests = name => grant('system:Guests', name);
export const revokeGuests = name => revoke('system:Guests', name);
export const grantUsers = name => grant('system:Users', name);
export const revokeUsers = name => revoke('system:Users', name);

/*
  Settings, as the admin changes them
*/
const changed = new Set();

export const setConfig = async (name, value) => {
  const type = typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : Array.isArray(value) ? 'json' : 'string';
  changed.add(name);
  await setSetting(EXTENSION, name, Array.isArray(value) ? value : String(value), type, false, null);
};

export const resetConfig = async () => {
  const config = (await import('node:module')).createRequire(import.meta.url)('../../kempo-config.json');
  for(const name of changed){
    const declared = config.settings.find(setting => setting.name === name);
    await setSetting(EXTENSION, name, declaredValue(declared.value, declared.type), declared.type, false, declared.description);
  }
  changed.clear();
};

/*
  Requests and responses, for testing a route without a server
*/
export const fakeRequest = ({ cookies = {}, guest, restricted, params = {}, query = {}, body = null } = {}) => ({
  cookies, guest, restricted, params, query, body, headers: {}, method: 'GET', get: () => undefined,
});

export const fakeResponse = () => {
  const response = { statusCode: 200, headers: {}, body: undefined, ended: false };
  response.status = (code) => { response.statusCode = code; return response; };
  response.set = (field, value) => {
    for(const [key, val] of Object.entries(typeof field === 'object' ? field : { [field]: value })) response.headers[key.toLowerCase()] = val;
    return response;
  };
  response.setHeader = (key, value) => response.set(key, value);
  response.json = (data) => { response.body = data; response.ended = true; return response; };
  response.send = (data) => { response.body = data; response.ended = true; return response; };
  response.end = (data) => { response.body = data; response.ended = true; return response; };
  response.redirect = (location, code = 302) => { response.statusCode = code; response.headers.location = location; response.ended = true; return response; };
  return response;
};

/*
  Runs a route file (a path under public/api, such as 'me/GET.js') as kempo would, and resolves with what it answered. A route that
  never answers is a failure.
*/
export const callRoute = async (file, options = {}) => {
  const module = await import(pathToFileURL(path.join(root, 'public', 'api', file)).href);
  const response = fakeResponse();
  await module.default(fakeRequest(options), response);
  expect(response.ended, `${file} never answered`);
  return { status: response.statusCode, body: response.body, headers: response.headers };
};

/*
  Hooks that record what they are given
*/
const HOOK_LOG = Symbol.for('kempo.profiles.test.hooks');
const HOOK_OWNER = 'kempo-profiles-test-hooks';
const hookDir = path.join(root, 'tests', '.tmp-hooks');

export const hookLog = () => globalThis[HOOK_LOG] || [];

export const removeHooks = async () => {
  await db.delete(schema.hook).where(eq(schema.hook.owner, HOOK_OWNER)).catch(() => {});
  clearHandlerCache();
  delete globalThis[HOOK_LOG];
  await rm(hookDir, { recursive: true, force: true }).catch(() => {});
};

/* A file is imported once and kept, so a handler rewritten at the same path would still run its old code: each install writes to a fresh path. */
let hookRound = 0;

export const installHooks = async (events, { refuse, explode } = {}) => {
  await removeHooks();
  await mkdir(hookDir, { recursive: true });
  globalThis[HOOK_LOG] = [];
  hookRound++;

  for(const event of events){
    const file = path.join(hookDir, `${hookRound}-${event.replace(/[^a-z_]/g, '-')}.js`);
    const lines = [];
    if(refuse) lines.push(`if([data.personId, data.from, data.to].includes(${JSON.stringify(refuse)})) throw { code: 451, msg: 'Not today' };`);
    if(explode) lines.push(`if(data.personId === ${JSON.stringify(explode)}) throw new Error('secret internal detail');`);
    lines.push(`(globalThis[Symbol.for('kempo.profiles.test.hooks')] ||= []).push({ event: ${JSON.stringify(event)}, ...data });`);
    await writeFile(file, ['export default async (data) => {', ...lines.map(line => '  ' + line), '};', ''].join(String.fromCharCode(10)));

    const [error] = await createHook({ owner: HOOK_OWNER, event, callback: file });
    if(error) throw new Error(`could not create the ${event} hook: ${error.msg}`);
  }
};

/*
  Install, purge, uninstall
*/
export const purgeData = async () => {
  useRelations(null);
  resetSearchLimits();
  await removeHooks();
  await db.delete(kempoProfileAvatar).catch(() => {});
  await db.delete(kempoProfileUsernameHold).catch(() => {});
  await db.delete(kempoProfile).catch(() => {});

  const users = await db.select().from(schema.user).where(like(schema.user.email, EMAIL_PATTERN));
  for(const row of users){
    await db.delete(schema.session).where(eq(schema.session.userId, row.id)).catch(() => {});
    await db.delete(schema.userGroup).where(eq(schema.userGroup.userId, row.id)).catch(() => {});
    await db.delete(schema.user).where(eq(schema.user.id, row.id)).catch(() => {});
  }
  for(const token of guestTokens.splice(0)) await db.delete(schema.guestSession).where(eq(schema.guestSession.token, token)).catch(() => {});
};

export const uninstall = async () => {
  await purgeData();
  await resetConfig().catch(() => {});
  for(const name of [FIXTURE, EXTENSION]){
    await uninstallExtension({ name, purgeData: true }).catch(() => {});
  }
  await rm(fixtureTarget, { recursive: true, force: true }).catch(() => {});
  await rm(selfLink, { recursive: true, force: true }).catch(() => {});
  clearHandlerCache();
  clearAvatarModuleCache();
  invalidateScopeCache();
};

export const install = async () => {
  await uninstall();

  // kempo's own groups and permissions (system:Users, system:Guests and the rest). Every permission check reads them, and a check
  // without them is a 500; install.js gives people their first permissions to them. Idempotent.
  await seedDatabase();
  await mkdir(nodeModules, { recursive: true });
  await link();
  await cp(path.join(root, 'tests', 'fixtures', 'avatar-provider'), fixtureTarget, { recursive: true });

  for(const name of [EXTENSION, FIXTURE]){
    const [error] = await installExtension({ name });
    if(error) throw new Error(`could not install ${name}: ${error.msg}`);
  }
  clearAvatarModuleCache();
  invalidateScopeCache();
};

export { db, schema, kempoProfile, kempoProfileUsernameHold, kempoProfileAvatar, deleteGuest, guestPublicId, useRelations, resetSearchLimits };
