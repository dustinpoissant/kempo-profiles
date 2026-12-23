import { eq, sql } from 'drizzle-orm';
import { deleteUser, getNotifications } from 'kempo/server/sdk.js';
import { databaseReachable, skipped, install, uninstall, ok, expect } from './helpers/harness.js';
import {
  purgeAll, makeCreator, makeMember, world, rowOf, rowsOf, groupRow, db, kempoProfileGroup, kempoProfileGroupMember, installGroupHooks, groupHookLog,
} from './helpers/profile-groups.js';
import {
  createProfileGroup, inviteToProfileGroup, requestToJoinProfileGroup, updateProfileGroup, onPersonDeleted, getProfileGroup,
} from '../server/sdk/profile-groups.js';
import installScript from '../install.js';
import updateScript from '../update.js';

/*
  An account that goes: what happens to its people-in-groups rows and to the profile groups it owned. And the install, which has to be
  safe to run again.
*/

const indexesOf = async table => (await db.execute(sql`SELECT indexname FROM pg_indexes WHERE tablename = ${table}`)).map(row => row.indexname).sort();

const suite = () => ({
  'a deleted account leaves every profile group: their rows go, ownership passes to the longest-standing moderator, and the events say so': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });
    const later = await makeMember('later-member');
    await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, joinPolicy: 'open' });
    ok(await (await import('../server/sdk/profile-groups.js')).joinProfileGroup({ actor: later.id, profileGroupId: w.id }), 'a later member joins');
    await installGroupHooks(['profile-groups:ownership_changed', 'profile-groups:member_left', 'profile-groups:deleted']);

    // The owner's account goes. The moderator has been in longest of the moderators, so is the heir
    await onPersonDeleted(w.owner.id);
    const profileGroup = await groupRow(w.id);
    expect(profileGroup.ownerId === w.moderator.id, 'the moderator is the new owner');
    expect((await rowOf(w.id, w.moderator.id)).role === 'owner' && !await rowOf(w.id, w.owner.id), 'the owner row went, the moderator is the owner in the table too');
    expect((await rowsOf(w.id)).filter(row => row.role === 'owner' && row.status === 'member').length === 1, 'exactly one owner');
    expect(groupHookLog().some(event => event.event === 'profile-groups:ownership_changed' && event.from === w.owner.id && event.to === w.moderator.id), 'profile-groups:ownership_changed');
    expect(groupHookLog().some(event => event.event === 'profile-groups:member_left' && event.userId === w.owner.id && event.reason === 'account_deleted'), 'and profile-groups:member_left');

    // With no moderator, the member who has been in longest
    await onPersonDeleted(w.moderator.id);
    expect((await groupRow(w.id)).ownerId === w.member.id, 'the longest-standing member inherits');
    expect((await rowOf(w.id, w.member.id)).role === 'owner', 'with the owner role');
    pass('handover');
  },

  'a deleted account that owned a group nobody else is in deletes it; its invitations, requests and bans go too': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });
    const alone = await makeCreator('alone');
    const solo = ok(await createProfileGroup({ actor: alone.id, name: 'Just Me' }), 'a group of one');
    ok(await inviteToProfileGroup({ actor: alone.id, profileGroupId: solo.id, userId: w.outsider.id }), 'with an invitation waiting');
    await installGroupHooks(['profile-groups:deleted']);

    await onPersonDeleted(alone.id);
    expect(!await groupRow(solo.id) && (await rowsOf(solo.id)).length === 0, 'the group and its rows are gone');
    expect(groupHookLog().some(event => event.event === 'profile-groups:deleted' && event.profileGroupId === solo.id && event.reason === 'account_deleted'), 'profile-groups:deleted');
    expect((await getProfileGroup(solo.id, { viewer: w.outsider.id }))[0].code === 404, 'and nobody can read it');

    // Someone who only asked, was invited, or was banned: the rows go, the group stays
    await onPersonDeleted(w.requester.id);
    await onPersonDeleted(w.invitee.id);
    await onPersonDeleted(w.banned.id);
    expect(!await rowOf(w.id, w.requester.id) && !await rowOf(w.id, w.invitee.id) && !await rowOf(w.id, w.banned.id), 'their rows are gone');
    expect((await rowsOf(w.id)).length === 3, 'the group and its three members are untouched');
    await onPersonDeleted(w.member.id);
    expect((await rowsOf(w.id)).length === 2, 'a member leaves quietly');

    // Invitations they sent stay, with nobody named as inviter
    ok(await inviteToProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, userId: w.outsider.id }), 'an invitation by a moderator');
    await onPersonDeleted(w.moderator.id);
    expect((await rowOf(w.id, w.outsider.id)).status === 'invited' && (await rowOf(w.id, w.outsider.id)).invitedBy === null, 'it stays valid, with no inviter named');

    // Saying it twice, or about someone who was never anywhere, is harmless
    await onPersonDeleted(w.requester.id);
    await onPersonDeleted('nobody-at-all');
    await onPersonDeleted('');
    await onPersonDeleted(undefined);
    pass('cleanup');
  },

  'the real thing: deleting the account through kempo runs the profiles hooks, which reach this part': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });
    const mine = await makeCreator('departing');
    const profileGroup = ok(await createProfileGroup({ actor: mine.id, name: 'Departing Club' }), 'created');
    const others = await Promise.all([makeMember('stay-1'), makeMember('stay-2')]);
    for(const person of others) await (await import('../server/sdk/profile-groups.js')).joinProfileGroup({ actor: person.id, profileGroupId: profileGroup.id });
    ok(await requestToJoinProfileGroup({ actor: mine.id, profileGroupId: w.id }), 'and asked to join another');

    const [error] = await deleteUser(mine.id);
    expect(!error, `the account is deleted, got ${JSON.stringify(error)}`);
    // Hooks run as part of the deletion in kempo, but wait for the last row to be sure
    for(let attempt = 0; attempt < 100 && await rowOf(w.id, mine.id); attempt++) await new Promise(resolve => setTimeout(resolve, 20));
    expect(!await rowOf(w.id, mine.id), 'their request is gone');
    expect((await groupRow(profileGroup.id)).ownerId === others[0].id, 'the longest-standing member of what they owned is the owner');
    expect((await db.select().from(kempoProfileGroupMember).where(eq(kempoProfileGroupMember.userId, mine.id))).length === 0, 'no row names them');
    pass('real deletion');
  },

  'notifications about a person who left are closed: a deleted requester no longer asks the moderators': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });
    const before = (await getNotifications({ userId: w.owner.id, status: 'all' }))[1].notifications.filter(entry => /asked to join/.test(entry.title));
    expect(before.length === 1 && before[0].status !== 'acknowledged', 'the owner was told someone asked');
    await onPersonDeleted(w.requester.id);
    const after = (await getNotifications({ userId: w.owner.id, status: 'all' }))[1].notifications.filter(entry => /asked to join/.test(entry.title));
    expect(after.length === 1 && after[0].status === 'acknowledged', `and it is closed, got ${after[0]?.status}`);
    pass('closed');
  },

  'the install makes the indexes that keep an address unique and a person in a group once, and is safe to run again and again': async ({ pass }) => {
    const wanted = {
      kempoProfileGroup: ['kempoProfileGroupSlug', 'kempoProfileGroupByOwner'],
      kempoProfileGroupMember: ['kempoProfileGroupMemberOnce', 'kempoProfileGroupMemberByUser'],
      kempoProfileGroupOldSlug: ['kempoProfileGroupOldSlugByGroup'],
    };
    for(const [table, names] of Object.entries(wanted)){
      const present = await indexesOf(table);
      for(const name of names) expect(present.includes(name), `${table} needs the index ${name}, has ${present}`);
    }
    const unique = (await db.execute(sql`SELECT indexdef FROM pg_indexes WHERE indexname IN ('kempoProfileGroupSlug', 'kempoProfileGroupMemberOnce')`)).map(row => row.indexdef);
    expect(unique.length === 2 && unique.every(def => /UNIQUE/.test(def)), `both are unique, got ${unique}`);

    const before = JSON.stringify(await Promise.all(Object.keys(wanted).map(indexesOf)));
    await installScript();
    await installScript();
    await updateScript({ oldVersion: '0.0.1', newVersion: '0.0.2' });
    expect(JSON.stringify(await Promise.all(Object.keys(wanted).map(indexesOf))) === before, 'the same indexes after three more runs');

    // Data is not touched by an install
    await purgeAll();
    const w = await world();
    await installScript();
    expect((await rowsOf(w.id)).length === 5 && await groupRow(w.id), 'running the install again leaves the profile groups and their people alone');

    // The tables hold what the plan says, under the names the rules ask for
    const columns = async table => (await db.execute(sql`SELECT column_name FROM information_schema.columns WHERE table_name = ${table}`)).map(row => row.column_name).sort();
    expect((await columns('kempoProfileGroup')).join() === ['createdAt', 'description', 'id', 'joinPolicy', 'name', 'ownerId', 'slug', 'updatedAt', 'visibility'].sort().join(), 'kempoProfileGroup columns');
    expect((await columns('kempoProfileGroupMember')).join() === ['createdAt', 'id', 'invitedBy', 'joinedAt', 'profileGroupId', 'role', 'status', 'updatedAt', 'userId'].sort().join(), 'kempoProfileGroupMember columns');
    pass('install');
  },

  'the database refuses what the rules refuse, even if the code were wrong: a duplicate address, a person twice': async ({ pass }) => {
    await purgeAll();
    const w = await world();
    const base = await groupRow(w.id);
    let error = null;
    try {
      await db.insert(kempoProfileGroup).values({ ...base, id: '00000000-0000-4000-8000-000000000001' });
    } catch(thrown) {
      error = thrown;
    }
    expect(error, 'a second group with the same address is refused by the database');
    error = null;
    try {
      const row = await rowOf(w.id, w.member.id);
      await db.insert(kempoProfileGroupMember).values({ ...row, id: 'another-id' });
    } catch(thrown) {
      error = thrown;
    }
    expect(error, 'a second row for the same person in the same group is refused by the database');
    pass('unique');
  },
});

export default databaseReachable
  ? {
    'setup: install kempo-profiles': async ({ pass }) => { await install(); pass('installed'); },
    ...suite(),
    'cleanup: remove everything the suite created': async ({ pass }) => { await purgeAll(); await uninstall(); pass('removed'); },
  }
  : skipped('profile groups cleanup');
