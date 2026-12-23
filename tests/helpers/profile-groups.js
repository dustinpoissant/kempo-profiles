import { writeFile, mkdir, rm } from 'fs/promises';
import path from 'path';
import { db, schema, purgeData, makeUser, expect, resetConfig, root } from './harness.js';
import { createHook, clearHandlerCache } from 'kempo/server/sdk.js';
import { kempoProfileGroup, kempoProfileGroupMember, kempoProfileGroupOldSlug } from '../../server/db/schema.js';
import { useFriends } from '../../server/utils/profile-groups/friends.js';
import {
  createProfileGroup, joinProfileGroup, inviteToProfileGroup, respondToProfileGroupInvite, setProfileGroupRole,
} from '../../server/sdk/profile-groups.js';
import { eq } from 'drizzle-orm';

/*
  The helpers the profile groups suites share, on top of the harness (which is read-only for this part). The harness purges profiles
  and test users; the three profile group tables hold nobody's profile, so they are emptied here.

    purgeAll()                       a clean slate: no profile groups, no users, no guests, settings and hooks reset
    makeCreator(label, opts)         a signed-in user who may create and manage profile groups (in Group Creators)
    makeMember(label, opts)          a signed-in user with only what system:Users has
    makeModeratorUser(label)         a user in kempo-profiles:Moderators (profile-groups:admin, admin:view)
    world(options)                   a profile group and one person in every standing: { owner, moderator, member, outsider, invitee,
                                     requester, banned, profileGroup }. The profile group is public/open unless `options` say otherwise.
    ok / refused / expect            from the harness
*/

export { useFriends };

export const purgeAll = async () => {
  await db.delete(kempoProfileGroupMember);
  await db.delete(kempoProfileGroupOldSlug);
  await db.delete(kempoProfileGroup);
  useFriends(null);
  await removeGroupHooks();
  await resetConfig();
  await purgeNotifications();
  await purgeData();
};

/* Notifications this part raised, so one test does not see another's */
export const purgeNotifications = async () => {
  await db.delete(schema.notificationRecipient).catch(() => {});
  await db.delete(schema.notificationGuestRecipient).catch(() => {});
  await db.delete(schema.notification).catch(() => {});
};

export const makeCreator = (label, options = {}) => makeUser(label, { creator: true, ...options });
export const makeMember = (label, options = {}) => makeUser(label, options);
export const makeModeratorUser = (label, options = {}) => makeUser(label, { moderator: true, ...options });

const must = ([error, data], what) => {
  if(error) throw new Error(`${what}: ${error.code} ${error.msg}`);
  return data;
};

/*
  A profile group with someone in every standing. `owner` and `moderator` and `member` are members; `invitee` has an invitation;
  `requester` asked to join (when the join policy is `request`); `banned` is banned; `outsider` has no standing.
*/
export const world = async ({ visibility = 'public', joinPolicy = 'open', name = 'Chess Club', outsiders = 1 } = {}) => {
  const owner = await makeCreator('owner');
  const moderator = await makeCreator('moderator');
  const member = await makeMember('member');
  const outsider = await makeMember('outsider');
  const invitee = await makeMember('invitee');
  const requester = await makeMember('requester');
  const banned = await makeMember('banned');

  const profileGroup = must(await createProfileGroup({ actor: owner.id, name, visibility: 'public', joinPolicy: 'invite' }), 'creating the profile group');
  const id = profileGroup.id;

  // Everyone is brought in by invitation, whatever the policy under test, then the policy is applied
  for(const person of [moderator, member]){
    must(await inviteToProfileGroup({ actor: owner.id, profileGroupId: id, userId: person.id }), 'inviting');
    must(await respondToProfileGroupInvite({ actor: person.id, profileGroupId: id, accept: true }), 'accepting');
  }
  must(await setProfileGroupRole({ actor: owner.id, profileGroupId: id, userId: moderator.id, role: 'moderator' }), 'making a moderator');
  must(await inviteToProfileGroup({ actor: owner.id, profileGroupId: id, userId: invitee.id }), 'inviting the invitee');

  const { banFromProfileGroup, updateProfileGroup, requestToJoinProfileGroup } = await import('../../server/sdk/profile-groups.js');
  must(await banFromProfileGroup({ actor: owner.id, profileGroupId: id, userId: banned.id }), 'banning');
  const updated = must(await updateProfileGroup({ actor: owner.id, profileGroupId: id, joinPolicy }), 'setting the join policy');
  if(joinPolicy === 'request') must(await requestToJoinProfileGroup({ actor: requester.id, profileGroupId: id }), 'asking to join');
  // Made public first so a stranger could ask; secret and private apply once everyone is in place
  const final = visibility === 'public' ? updated : must(await updateProfileGroup({ actor: owner.id, profileGroupId: id, visibility }), 'setting the visibility');

  return { owner, moderator, member, outsider, invitee, requester, banned, profileGroup: final, id, people: { owner, moderator, member, outsider, invitee, requester, banned } };
};

export const rowOf = async (profileGroupId, userId) => (await db.select().from(kempoProfileGroupMember)
  .where(eq(kempoProfileGroupMember.profileGroupId, profileGroupId))).find(row => row.userId === userId) || null;

export const rowsOf = profileGroupId => db.select().from(kempoProfileGroupMember).where(eq(kempoProfileGroupMember.profileGroupId, profileGroupId));

export const groupRow = async id => (await db.select().from(kempoProfileGroup).where(eq(kempoProfileGroup.id, id)))[0] || null;

export const joinAll = async (profileGroupId, people) => {
  for(const person of people) must(await joinProfileGroup({ actor: person.id, profileGroupId }), 'joining');
};

export { must, expect, db, kempoProfileGroup, kempoProfileGroupMember, kempoProfileGroupOldSlug };

/*
  Hooks that record what they are given, kept apart from the harness's own (which share a directory that another suite running at the
  same time may remove). Each file is written to a fresh path, because a handler is imported once and kept.
*/
const OWNER = 'kempo-profile-groups-test-hooks';
const LOG = Symbol.for('kempo.profile-groups.test.hooks');
const hookDir = path.join(root, 'tests', `.tmp-profile-groups-hooks-${process.pid}`);
let round = 0;

export const groupHookLog = () => globalThis[LOG] || [];

export const removeGroupHooks = async () => {
  await db.delete(schema.hook).where(eq(schema.hook.owner, OWNER)).catch(() => {});
  clearHandlerCache();
  delete globalThis[LOG];
  await rm(hookDir, { recursive: true, force: true }).catch(() => {});
};

/* `refuse` is a function body over `data` for a guard: it may `throw` to refuse. */
export const installGroupHooks = async (events, { body = '' } = {}) => {
  await removeGroupHooks();
  await mkdir(hookDir, { recursive: true });
  globalThis[LOG] = [];
  round++;
  for(const event of events){
    const file = path.join(hookDir, `${round}-${event.replace(/[^a-z_]/g, '-')}.js`);
    const lines = [body, `(globalThis[Symbol.for('kempo.profile-groups.test.hooks')] ||= []).push({ event: ${JSON.stringify(event)}, ...data });`];
    await writeFile(file, ['export default async (data) => {', ...lines.filter(Boolean).map(line => '  ' + line), '};', ''].join(String.fromCharCode(10)));
    const [error] = await createHook({ owner: OWNER, event, callback: file });
    if(error) throw new Error(`could not create the ${event} hook: ${error.msg}`);
  }
};
