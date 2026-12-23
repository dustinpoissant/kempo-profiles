import { eq } from 'drizzle-orm';
import { databaseReachable, skipped, install, uninstall, setConfig, ok, expect } from './helpers/harness.js';
import { purgeAll, makeCreator, makeMember, world, rowsOf, db, kempoProfileGroup, kempoProfileGroupMember } from './helpers/profile-groups.js';
import {
  createProfileGroup, updateProfileGroup, deleteProfileGroup, joinProfileGroup, inviteToProfileGroup, respondToProfileGroupInvite,
  requestToJoinProfileGroup, respondToProfileGroupRequest, listMyProfileGroups, transferProfileGroup,
} from '../server/sdk/profile-groups.js';

/*
  Things that go wrong only when people act at the same moment: the last seat, a person's own limits, the same address, the same
  invitation. Each is fired all at once with Promise.all, and what must hold afterwards is checked in the database, not in the answers.
*/

const outcomes = results => ({
  done: results.filter(([error]) => !error).length,
  codes: results.filter(([error]) => error).map(([error]) => error.code).sort(),
});

const memberRows = async id => (await rowsOf(id)).filter(row => row.status === 'member');

const suite = () => ({
  'the last seat: many people join at once and exactly as many get in as there are seats': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'open' });
    const crowd = await Promise.all(Array.from({ length: 6 }, (_, index) => makeMember(`crowd-${index}`)));
    await setConfig('profile_groups_max_members', 5);   // 3 are in; 2 seats

    const results = await Promise.all(crowd.map(person => joinProfileGroup({ actor: person.id, profileGroupId: w.id })));
    const { done, codes } = outcomes(results);
    expect(done === 2, `exactly two seats, got ${done} in: ${JSON.stringify(codes)}`);
    expect(codes.length === 4 && codes.every(code => code === 429), `the rest are told it is full, got ${codes}`);
    expect((await memberRows(w.id)).length === 5, 'and the table says five');
    pass('last seat');
  },

  'the last seat by invitation and by approval: accepting and approving at once cannot overfill it either': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });
    const invited = await Promise.all(Array.from({ length: 4 }, (_, index) => makeMember(`invited-${index}`)));
    for(const person of invited) ok(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: person.id }), 'inviting');
    await setConfig('profile_groups_max_members', 4);   // 3 in, one seat

    const accepts = await Promise.all(invited.map(person => respondToProfileGroupInvite({ actor: person.id, profileGroupId: w.id, accept: true })));
    expect(outcomes(accepts).done === 1 && (await memberRows(w.id)).length === 4, `one acceptance gets the seat, got ${JSON.stringify(outcomes(accepts))}`);

    // And an approval racing an acceptance for the same last seat
    const w2 = await world({ joinPolicy: 'request', name: 'Second Room' });
    const late = await makeMember('late');
    ok(await inviteToProfileGroup({ actor: w2.owner.id, profileGroupId: w2.id, userId: late.id }), 'inviting');
    await setConfig('profile_groups_max_members', 4);
    const race = await Promise.all([
      respondToProfileGroupRequest({ actor: w2.owner.id, profileGroupId: w2.id, userId: w2.requester.id, approve: true }),
      respondToProfileGroupInvite({ actor: late.id, profileGroupId: w2.id, accept: true }),
    ]);
    expect(outcomes(race).done === 1 && (await memberRows(w2.id)).length === 4, `one of the two gets the seat, got ${JSON.stringify(outcomes(race))}`);
    pass('seats');
  },

  'one person joining the same group twice at once is let in once and told so once': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'open' });
    const person = await makeMember('twice');
    const results = await Promise.all(Array.from({ length: 5 }, () => joinProfileGroup({ actor: person.id, profileGroupId: w.id })));
    const { done, codes } = outcomes(results);
    expect(done === 1 && codes.length === 4 && codes.every(code => code === 409), `one in, four told they are already in, got ${done} ${codes}`);
    expect((await rowsOf(w.id)).filter(row => row.userId === person.id).length === 1, 'one row');

    const asks = await world({ joinPolicy: 'request', name: 'Asking Twice' });
    const asker = await makeMember('asker');
    const asked = await Promise.all(Array.from({ length: 5 }, () => requestToJoinProfileGroup({ actor: asker.id, profileGroupId: asks.id })));
    expect(outcomes(asked).done === 1 && outcomes(asked).codes.every(code => code === 409), 'one request, the rest told so');

    const invites = await Promise.all(Array.from({ length: 5 }, () => inviteToProfileGroup({ actor: asks.owner.id, profileGroupId: asks.id, userId: asks.outsider.id })));
    expect(outcomes(invites).done === 1 && outcomes(invites).codes.every(code => code === 409), 'one invitation, the rest told so');
    pass('duplicates');
  },

  'a person\'s own limits hold when they ask for several groups at once': async ({ pass }) => {
    await purgeAll();
    const owner = await makeCreator('owner');
    const person = await makeMember('joiner');
    const profileGroups = [];
    for(let index = 0; index < 5; index++) profileGroups.push(ok(await createProfileGroup({ actor: owner.id, name: `Room Number ${index}` }), 'creating'));

    await setConfig('profile_groups_max_joined', 2);
    const joins = await Promise.all(profileGroups.map(profileGroup => joinProfileGroup({ actor: person.id, profileGroupId: profileGroup.id })));
    expect(outcomes(joins).done === 2 && outcomes(joins).codes.every(code => code === 429), `two of five, got ${JSON.stringify(outcomes(joins))}`);
    expect((await listMyProfileGroups(person.id))[1].filter(profileGroup => profileGroup.you.status === 'member').length === 2, 'and the person is in two');

    // The same for how many a person may own
    await setConfig('profile_groups_max_joined', 0);
    await setConfig('profile_groups_max_owned', 7);   // the owner owns five
    const creator = await makeCreator('maker');
    await setConfig('profile_groups_max_owned', 2);
    const made = await Promise.all(Array.from({ length: 6 }, (_, index) => createProfileGroup({ actor: creator.id, name: `Made At Once ${index}` })));
    expect(outcomes(made).done === 2 && outcomes(made).codes.every(code => code === 429), `two of six, got ${JSON.stringify(outcomes(made))}`);
    expect((await db.select().from(kempoProfileGroup).where(eq(kempoProfileGroup.ownerId, creator.id))).length === 2, 'two owned');

    // And handing groups to one person at once
    const receiver = await makeCreator('receiver');
    const mine = [];
    await setConfig('profile_groups_max_owned', 0);
    for(let index = 0; index < 3; index++){
      const profileGroup = ok(await createProfileGroup({ actor: owner.id, name: `Gift Number ${index}` }), 'a gift');
      ok(await joinProfileGroup({ actor: receiver.id, profileGroupId: profileGroup.id }), 'the receiver joins');
      mine.push(profileGroup);
    }
    await setConfig('profile_groups_max_owned', 1);
    const gifts = await Promise.all(mine.map(profileGroup => transferProfileGroup({ actor: owner.id, profileGroupId: profileGroup.id, userId: receiver.id })));
    expect(outcomes(gifts).done === 1 && outcomes(gifts).codes.every(code => code === 429), `only one handed over, got ${JSON.stringify(outcomes(gifts))}`);
    pass('own limits');
  },

  'the same name at once: every group gets its own address; the same address at once: exactly one gets it': async ({ pass }) => {
    await purgeAll();
    const people = await Promise.all(Array.from({ length: 6 }, (_, index) => makeCreator(`maker-${index}`)));

    const same = await Promise.all(people.map(person => createProfileGroup({ actor: person.id, name: 'Chess Club' })));
    expect(outcomes(same).done === 6, `all six are made, got ${JSON.stringify(outcomes(same))}`);
    const slugs = same.map(([, profileGroup]) => profileGroup.slug);
    expect(new Set(slugs).size === 6 && slugs.every(slug => /^chess-club(-\d+)?$/.test(slug)), `with six different addresses, got ${slugs}`);

    const explicit = await Promise.all(people.map((person, index) => createProfileGroup({ actor: person.id, name: `Explicit ${index}`, slug: 'the-one' })));
    expect(outcomes(explicit).done === 1 && outcomes(explicit).codes.length === 5 && outcomes(explicit).codes.every(code => code === 409), `one gets it, got ${JSON.stringify(outcomes(explicit))}`);
    expect((await db.select().from(kempoProfileGroup).where(eq(kempoProfileGroup.slug, 'the-one'))).length === 1, 'one group has it');

    // Renaming to the same address at once
    const mine = await Promise.all(people.slice(0, 4).map((person, index) => createProfileGroup({ actor: person.id, name: `Rename Me ${index}` })));
    const renames = await Promise.all(mine.map(([, profileGroup], index) => updateProfileGroup({ actor: people[index].id, profileGroupId: profileGroup.id, slug: 'new-home' })));
    expect(outcomes(renames).done === 1 && outcomes(renames).codes.every(code => code === 409), `one gets the new address, got ${JSON.stringify(outcomes(renames))}`);
    pass('slugs');
  },

  'deleting while people join: the group goes, and no row is left behind for it': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'open' });
    const crowd = await Promise.all(Array.from({ length: 4 }, (_, index) => makeMember(`late-${index}`)));
    const results = await Promise.all([
      deleteProfileGroup({ actor: w.owner.id, profileGroupId: w.id }),
      ...crowd.map(person => joinProfileGroup({ actor: person.id, profileGroupId: w.id })),
    ]);
    expect(!results[0][0], 'the delete succeeded');
    expect((await db.select().from(kempoProfileGroup).where(eq(kempoProfileGroup.id, w.id))).length === 0, 'the group is gone');
    expect((await db.select().from(kempoProfileGroupMember).where(eq(kempoProfileGroupMember.profileGroupId, w.id))).length === 0, 'and nobody is left in a group that does not exist');
    for(const [error] of results.slice(1)) expect(!error || error.code === 404, `a join that lost the race is a 404, got ${JSON.stringify(error)}`);
    pass('delete race');
  },
});

export default databaseReachable
  ? {
    'setup: install kempo-profiles': async ({ pass }) => { await install(); pass('installed'); },
    ...suite(),
    'cleanup: remove everything the suite created': async ({ pass }) => { await purgeAll(); await uninstall(); pass('removed'); },
  }
  : skipped('profile groups concurrency');
