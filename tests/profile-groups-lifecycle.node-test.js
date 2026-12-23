import {
  databaseReachable, skipped, install, uninstall, setConfig, resetConfig, ok, refused, expect,
} from './helpers/harness.js';
import {
  purgeAll, makeCreator, makeMember, world, groupRow, rowsOf, db, kempoProfileGroupOldSlug, installGroupHooks as installHooks, groupHookLog as hookLog,
} from './helpers/profile-groups.js';
import {
  createProfileGroup, getProfileGroup, listProfileGroups, listMyProfileGroups, updateProfileGroup, deleteProfileGroup, transferProfileGroup,
  joinProfileGroup, inviteToProfileGroup, respondToProfileGroupInvite, banFromProfileGroup, listProfileGroupMembers, requestToJoinProfileGroup,
  adminListProfileGroups, validateProfileGroupSlug, profileGroupSlugFromName,
} from '../server/sdk/profile-groups.js';

/*
  Creating, reading, listing, changing, handing over and deleting profile groups: every rule of the groups themselves, every refusal.
*/

const create = (actor, fields = {}) => createProfileGroup({ actor, name: 'Chess Club', ...fields });

const suite = () => ({
  'creating: the creator becomes the owner, with defaults of public and open, an address made from the name, and an event': async ({ pass }) => {
    await purgeAll();
    const ann = await makeCreator('ann');
    await installHooks(['profile-groups:created']);

    const profileGroup = ok(await create(ann.id, { name: '  The   Chess  Club ', description: ' Tuesday nights ' }), 'creating');
    expect(profileGroup.slug === 'the-chess-club' && profileGroup.name === 'The Chess Club' && profileGroup.description === 'Tuesday nights', `name and address made, got ${JSON.stringify(profileGroup)}`);
    expect(profileGroup.visibility === 'public' && profileGroup.joinPolicy === 'open' && profileGroup.memberCount === 1, 'public and open by default, with the owner in it');
    expect(profileGroup.ownerId === ann.id && profileGroup.you.status === 'member' && profileGroup.you.role === 'owner', 'the creator is the owner');
    expect(profileGroup.can.delete && profileGroup.can.editSettings && profileGroup.can.manageMembers && profileGroup.can.setRoles && !profileGroup.can.join && !profileGroup.can.leave, 'and may do everything but join or leave');

    const stored = await groupRow(profileGroup.id);
    expect(stored.ownerId === ann.id && stored.slug === 'the-chess-club', 'stored');
    const rows = await rowsOf(profileGroup.id);
    expect(rows.length === 1 && rows[0].userId === ann.id && rows[0].role === 'owner' && rows[0].status === 'member' && rows[0].joinedAt, 'one owner row');
    expect(hookLog().some(event => event.event === 'profile-groups:created' && event.profileGroupId === profileGroup.id && event.ownerId === ann.id), 'profile-groups:created was fired');
    pass('create');
  },

  'creating: names, descriptions, visibility, join policy and addresses are checked': async ({ pass }) => {
    await purgeAll();
    const ann = await makeCreator('ann');
    refused(await create(ann.id, { name: 'ab' }), 400, 'a name under 3 characters');
    refused(await create(ann.id, { name: 'x'.repeat(61) }), 400, 'a name over 60');
    refused(await create(ann.id, { name: undefined }), 400, 'no name');
    refused(await create(ann.id, { name: 42 }), 400, 'a name that is not text');
    refused(await create(ann.id, { name: 'Bad\u0000Name' }), 400, 'a control character in the name');
    refused(await create(ann.id, { description: 'x'.repeat(1001) }), 400, 'a description over 1000');
    refused(await create(ann.id, { description: 5 }), 400, 'a description that is not text');
    refused(await create(ann.id, { visibility: 'hidden' }), 400, 'a visibility that does not exist');
    refused(await create(ann.id, { joinPolicy: 'anyone' }), 400, 'a join policy that does not exist');
    for(const slug of ['ab', 'Has Space', '-lead', 'trail-', 'dou--ble', 'x'.repeat(51), 'mine', 'ADMIN', 'a'.repeat(8) + '-' + 'b'.repeat(4) + '-' + 'c'.repeat(4) + '-' + 'd'.repeat(4) + '-' + 'e'.repeat(12), 'under_score', 'caf\u00e9', 7]){
      refused(await create(ann.id, { slug }), 400, `the address ${JSON.stringify(slug)}`);
    }
    expect((await listMyProfileGroups(ann.id))[1].length === 0, 'nothing was made by any of that');

    const kinds = ok(await create(ann.id, { name: 'Three Kinds', visibility: 'secret', joinPolicy: 'invite', slug: 'Kinds-2' }), 'a good one');
    expect(kinds.slug === 'kinds-2' && kinds.visibility === 'secret' && kinds.joinPolicy === 'invite', 'an address is lower-cased and kept, the choices stored');
    expect(validateProfileGroupSlug('Good-One')[1] === 'good-one' && validateProfileGroupSlug('no')[0].code === 400 && profileGroupSlugFromName('Caf\u00e9 \u2605 Night!') === 'cafe-night', 'the pure helpers a form can use');
    expect(profileGroupSlugFromName('\u2605\u2605\u2605') === 'profile-group' && profileGroupSlugFromName('Mine') === 'mine-profile-group', 'a name with nothing usable still makes an address, and never a reserved one');
    pass('validation');
  },

  'creating: the same name gets numbered addresses, and an address someone has is 409': async ({ pass }) => {
    await purgeAll();
    const ann = await makeCreator('ann');
    const bob = await makeCreator('bob');
    const first = ok(await create(ann.id), 'first');
    const second = ok(await create(bob.id), 'second');
    const third = ok(await create(bob.id), 'third');
    expect([first.slug, second.slug, third.slug].join() === 'chess-club,chess-club-2,chess-club-3', `numbered, got ${[first.slug, second.slug, third.slug]}`);
    refused(await create(ann.id, { slug: 'chess-club' }), 409, 'an address that is taken');
    refused(await create(ann.id, { slug: 'CHESS-CLUB' }), 409, 'in any case');
    expect(ok(await create(ann.id, { slug: 'my-own' }), 'a free one').slug === 'my-own', 'a free address is kept');
    pass('slugs');
  },

  'creating: profile_groups_max_owned limits how many a person owns, and a setting of 0 means no limit': async ({ pass }) => {
    await purgeAll();
    const ann = await makeCreator('ann');
    await setConfig('profile_groups_max_owned', 2);
    ok(await create(ann.id, { name: 'One' }), 'one');
    ok(await create(ann.id, { name: 'Two' }), 'two');
    const limited = refused(await create(ann.id, { name: 'Three' }), 429, 'a third');
    expect(/at most 2/.test(limited.msg), `the message says the limit, got ${limited.msg}`);
    await setConfig('profile_groups_max_owned', 0);
    ok(await create(ann.id, { name: 'Three' }), 'with no limit');
    await resetConfig();
    pass('max owned');
  },

  'reading: by id, by address and by an address it used to have; a private group hides who owns it from strangers': async ({ pass }) => {
    await purgeAll();
    const ann = await makeCreator('ann');
    const bob = await makeMember('bob');
    const open = ok(await create(ann.id, { name: 'Open House' }), 'open');
    const quiet = ok(await create(ann.id, { name: 'Quiet Room', visibility: 'private', joinPolicy: 'request' }), 'private');

    const byId = ok(await getProfileGroup(open.id, { viewer: bob.id }), 'by id');
    const bySlug = ok(await getProfileGroup('open-house', { viewer: bob.id }), 'by address');
    expect(byId.id === bySlug.id && byId.current === true && byId.you === null && byId.ownerId === ann.id, 'the same group, and a public one names its owner');
    expect(byId.can.join && !byId.can.request && !byId.can.edit && !byId.can.manageMembers && byId.can.seeMembers, 'a stranger may join an open group, see its people, and nothing more');

    const seen = ok(await getProfileGroup(quiet.id, { viewer: bob.id }), 'a private group');
    expect(seen.name === 'Quiet Room' && seen.ownerId === null && seen.memberCount === 1 && !seen.can.seeMembers && seen.can.request && !seen.can.join, 'a stranger reads the name and description, not who owns it, and may ask');

    refused(await getProfileGroup('no-such-group', { viewer: bob.id }), 404, 'an address nobody has');
    refused(await getProfileGroup('x'.repeat(200), { viewer: bob.id }), 404, 'a very long reference');
    refused(await getProfileGroup(undefined, { viewer: bob.id }), 404, 'no reference');
    refused(await getProfileGroup('00000000-0000-4000-8000-000000000000', { viewer: bob.id }), 404, 'an id nobody has');

    // Server-side code that has decided (no viewer) gets the plain group
    const plain = ok(await getProfileGroup(quiet.id), 'no viewer');
    expect(plain.ownerId === ann.id && plain.you === null && plain.can === null, 'with no viewer there is no standing and no abilities');
    pass('read');
  },

  'changing: the owner changes everything; a moderator only the name and description; the old address still finds the group and nobody else can take it': async ({ pass }) => {
    await purgeAll();
    const w = await world();
    await installHooks(['profile-groups:updated']);

    const renamed = ok(await updateProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, name: 'Chess Society', description: 'Now with tea' }), 'a moderator renames');
    expect(renamed.name === 'Chess Society' && renamed.description === 'Now with tea' && renamed.slug === 'chess-club', 'the name changes and the address does not');
    expect(hookLog().some(event => event.event === 'profile-groups:updated' && event.changed.join() === 'name,description' && event.actor === w.moderator.id), 'profile-groups:updated says what changed and who');

    for(const change of [{ slug: 'chess-society' }, { visibility: 'secret' }, { joinPolicy: 'invite' }]){
      refused(await updateProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, ...change }), 403, `a moderator changing ${Object.keys(change)}`);
    }
    // Sending back what it already is changes nothing, so it is not refused
    ok(await updateProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, visibility: 'public', name: 'Chess Society' }), 'a moderator repeating the current settings');

    const moved = ok(await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, slug: 'chess-society', visibility: 'private', joinPolicy: 'request' }), 'the owner');
    expect(moved.slug === 'chess-society' && moved.visibility === 'private' && moved.joinPolicy === 'request', 'the owner changes the address and the settings');

    const old = ok(await getProfileGroup('chess-club', { viewer: w.outsider.id }), 'the old address');
    expect(old.id === w.id && old.current === false && old.slug === 'chess-society', 'the old address finds the group and says where it is now');
    const stranger = await makeCreator('stranger');
    refused(await create(stranger.id, { slug: 'chess-club' }), 409, 'taking an address a group used to have');
    expect(ok(await create(stranger.id, { name: 'Chess Club' }), 'the same name').slug === 'chess-club-2', 'a new group with that name goes round it');
    refused(await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, slug: 'chess-club-2' }), 409, 'moving onto another group\'s address');

    // Going back to an address it had before frees the held one
    ok(await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, slug: 'chess-club' }), 'going back');
    expect((await db.select().from(kempoProfileGroupOldSlug)).map(row => row.slug).sort().join() === 'chess-society', 'the address it left is held, the one it came back to no longer is');

    refused(await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id }), 400, 'nothing to change');
    refused(await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, name: 'x' }), 400, 'a bad name');
    refused(await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, slug: 'Bad Slug' }), 400, 'a bad address');
    refused(await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, visibility: 'nope' }), 400, 'a bad visibility');
    refused(await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, joinPolicy: 'nope' }), 400, 'a bad join policy');
    refused(await updateProfileGroup({ actor: w.member.id, profileGroupId: w.id, name: 'Member Club' }), 403, 'a plain member');
    refused(await updateProfileGroup({ actor: w.outsider.id, profileGroupId: w.id, name: 'Outsider Club' }), 403, 'a stranger of a public group');
    pass('update');
  },

  'handing over: only the owner, only to a member, and the owner becomes a moderator': async ({ pass }) => {
    await purgeAll();
    const w = await world();
    await installHooks(['profile-groups:ownership_changed']);

    refused(await transferProfileGroup({ actor: w.moderator.id, profileGroupId: w.id, userId: w.moderator.id }), 403, 'a moderator taking it');
    refused(await transferProfileGroup({ actor: w.member.id, profileGroupId: w.id, userId: w.member.id }), 403, 'a member taking it');
    refused(await transferProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.owner.id }), 409, 'to the owner already');
    refused(await transferProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id }), 404, 'to a stranger');
    refused(await transferProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.invitee.id }), 404, 'to someone only invited');
    refused(await transferProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.banned.id }), 404, 'to someone banned');
    refused(await transferProfileGroup({ actor: w.owner.id, profileGroupId: w.id }), 400, 'to nobody');

    ok(await create(w.moderator.id, { name: 'Their Own' }), 'the moderator already owns one');
    await setConfig('profile_groups_max_owned', 1);
    refused(await transferProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.moderator.id }), 429, 'to someone who owns the most they may');
    await resetConfig();

    const done = ok(await transferProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.member.id }), 'the owner hands it over');
    expect(done.ownerId === w.member.id && done.you.role === 'moderator', 'the new owner, and the old one is a moderator');
    const rows = await rowsOf(w.id);
    expect(rows.find(row => row.userId === w.member.id).role === 'owner' && rows.find(row => row.userId === w.owner.id).role === 'moderator' && rows.filter(row => row.role === 'owner').length === 1, 'one owner row');
    expect(hookLog().some(event => event.event === 'profile-groups:ownership_changed' && event.from === w.owner.id && event.to === w.member.id), 'profile-groups:ownership_changed');
    refused(await transferProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.owner.id }), 403, 'the old owner cannot do it again');
    pass('transfer');
  },

  'deleting: only the owner, and it takes the people, the held addresses and the waiting invitations with it': async ({ pass }) => {
    await purgeAll();
    const w = await world();
    ok(await updateProfileGroup({ actor: w.owner.id, profileGroupId: w.id, slug: 'chess-new' }), 'a rename, so an address is held');
    await installHooks(['profile-groups:deleted']);

    refused(await deleteProfileGroup({ actor: w.moderator.id, profileGroupId: w.id }), 403, 'a moderator');
    refused(await deleteProfileGroup({ actor: w.member.id, profileGroupId: w.id }), 403, 'a member');
    refused(await deleteProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 403, 'a stranger');
    expect(await groupRow(w.id), 'still there');

    expect(ok(await deleteProfileGroup({ actor: w.owner.id, profileGroupId: 'chess-new' }), 'the owner, by address').deleted === true, 'deleted');
    expect(!await groupRow(w.id) && (await rowsOf(w.id)).length === 0 && (await db.select().from(kempoProfileGroupOldSlug)).length === 0, 'the group, its people and its held addresses are gone');
    expect(hookLog().some(event => event.event === 'profile-groups:deleted' && event.profileGroupId === w.id && event.ownerId === w.owner.id), 'profile-groups:deleted');
    refused(await getProfileGroup(w.id, { viewer: w.owner.id }), 404, 'reading it');
    refused(await deleteProfileGroup({ actor: w.owner.id, profileGroupId: w.id }), 404, 'deleting it again');
    expect(ok(await create(w.owner.id, { name: 'Chess Club' }), 'the name again').slug === 'chess-club', 'its addresses are free again');
    pass('delete');
  },

  'listing: public and private groups are discoverable, secret ones only by those in them or invited; search matches name, address and description': async ({ pass }) => {
    await purgeAll();
    const ann = await makeCreator('ann');
    const bob = await makeMember('bob');
    const cat = await makeMember('cat');
    const pub = ok(await create(ann.id, { name: 'Gardening Friends', description: 'Tomatoes and roses' }), 'public');
    const priv = ok(await create(ann.id, { name: 'Garden Planners', visibility: 'private', joinPolicy: 'request' }), 'private');
    const secret = ok(await create(ann.id, { name: 'Garden Plotters', visibility: 'secret', joinPolicy: 'invite' }), 'secret');
    ok(await create(ann.id, { name: 'Bakers Unite' }), 'unrelated');

    const names = async (viewer, query) => ok(await listProfileGroups({ viewer, query }), 'listing').profileGroups.map(profileGroup => profileGroup.name).sort();
    expect((await names(bob.id)).join() === 'Bakers Unite,Garden Planners,Gardening Friends', `a stranger sees public and private, got ${await names(bob.id)}`);
    expect((await names(bob.id, 'garden')).join() === 'Garden Planners,Gardening Friends', 'a search by name');
    expect((await names(bob.id, 'TOMATOES')).join() === 'Gardening Friends', 'by description, in any case');
    expect((await names(bob.id, 'bakers-unite')).join() === 'Bakers Unite', 'by address');
    expect((await names(bob.id, 'plotters')).length === 0, 'a secret group is not found by searching for it');
    expect((await names(bob.id, '%')).length === 0 && (await names(bob.id, '_')).length === 0, 'search characters are literal');
    expect((await names(ann.id, 'plotters')).join() === 'Garden Plotters', 'its owner finds it');

    ok(await inviteToProfileGroup({ actor: ann.id, profileGroupId: secret.id, userId: cat.id }), 'inviting cat');
    expect((await names(cat.id, 'plotters')).join() === 'Garden Plotters', 'someone invited to a secret group sees it');
    ok(await banFromProfileGroup({ actor: ann.id, profileGroupId: secret.id, userId: bob.id }), 'banning bob');
    expect((await names(bob.id, 'plotters')).length === 0, 'a banned person does not');

    const page = ok(await listProfileGroups({ viewer: bob.id, limit: 1, offset: 1 }), 'paging');
    expect(page.profileGroups.length === 1 && page.total === 3 && page.limit === 1 && page.offset === 1, 'paged with a total');
    expect(ok(await listProfileGroups({ viewer: bob.id, limit: 9999 }), 'a huge limit').limit === 100, 'the limit is capped at 100');
    refused(await listProfileGroups({ viewer: bob.id, query: { $ne: 1 } }), 400, 'a search that is not text');

    // Mine: in, invited, asked; never banned or strangers
    ok(await requestToJoinProfileGroup({ actor: bob.id, profileGroupId: priv.id }), 'bob asks');
    ok(await joinProfileGroup({ actor: bob.id, profileGroupId: pub.id }), 'bob joins');
    const mine = ok(await listMyProfileGroups(bob.id), 'mine');
    expect(mine.map(profileGroup => `${profileGroup.name}:${profileGroup.you.status}`).sort().join() === 'Garden Planners:requested,Gardening Friends:member', `bob's, got ${mine.map(profileGroup => profileGroup.name + ':' + profileGroup.you.status)}`);
    const catMine = ok(await listMyProfileGroups(cat.id), 'cat');
    expect(catMine.length === 1 && catMine[0].you.status === 'invited' && catMine[0].can.answerInvitation, 'an invitation is listed with what can be done to it');
    pass('list');
  },

  'a secret group does not exist for a stranger: 404 from every call, including reading its people': async ({ pass }) => {
    await purgeAll();
    const w = await world({ visibility: 'secret', joinPolicy: 'request' });
    // A stranger who holds every site permission, so the only thing between them and the group is that it is secret. (One without
    // a permission is told 403 for every group alike, existing or not, which reveals nothing.)
    const stranger = await makeCreator('stranger');
    for(const [what, result] of [
      ['reading', await getProfileGroup(w.id, { viewer: stranger.id })],
      ['reading by address', await getProfileGroup('chess-club', { viewer: stranger.id })],
      ['listing the people', await listProfileGroupMembers({ profileGroupId: w.id, viewer: stranger.id })],
      ['joining', await joinProfileGroup({ actor: stranger.id, profileGroupId: w.id })],
      ['asking', await requestToJoinProfileGroup({ actor: stranger.id, profileGroupId: w.id })],
      ['changing', await updateProfileGroup({ actor: stranger.id, profileGroupId: w.id, name: 'Hijack' })],
      ['deleting', await deleteProfileGroup({ actor: stranger.id, profileGroupId: w.id })],
      ['inviting', await inviteToProfileGroup({ actor: stranger.id, profileGroupId: w.id, userId: w.member.id })],
      ['reading as someone banned from it', await getProfileGroup(w.id, { viewer: w.banned.id })],
      ['asking as someone banned from it', await requestToJoinProfileGroup({ actor: w.banned.id, profileGroupId: w.id })],
    ]){
      refused(result, 404, `${what} a secret group`);
      expect(result[0].msg === 'That profile group cannot be found', `${what}: the same words as for no such group, got ${result[0].msg}`);
    }
    const missing = await getProfileGroup('no-such-one', { viewer: stranger.id });
    expect(missing[0].msg === (await getProfileGroup(w.id, { viewer: stranger.id }))[0].msg && missing[0].code === 404, 'indistinguishable from a group that does not exist');

    // Those it has let in can see it, including the person invited who has not accepted yet
    expect(ok(await getProfileGroup(w.id, { viewer: w.member.id }), 'a member').name === 'Chess Club', 'a member reads it');
    const invited = ok(await getProfileGroup(w.id, { viewer: w.invitee.id }), 'the invited');
    expect(invited.you.status === 'invited' && invited.can.answerInvitation, 'so does someone invited, who can answer');
    expect(ok(await respondToProfileGroupInvite({ actor: w.invitee.id, profileGroupId: w.id, accept: true }), 'accepting').you.status === 'member', 'and can accept');
    pass('secret');
  },

  'the admin list shows every group including secret ones, with owner and member count, and needs admin:view': async ({ pass }) => {
    await purgeAll();
    const ann = await makeCreator('ann', { name: 'Ann Owner' });
    const bob = await makeMember('bob');
    const moderator = await makeMember('mod', { moderator: true });
    ok(await create(ann.id, { name: 'Seen By All' }), 'public');
    ok(await create(ann.id, { name: 'Seen By None', visibility: 'secret', joinPolicy: 'invite' }), 'secret');

    refused(await adminListProfileGroups({ actor: bob.id }), 403, 'an ordinary member');
    refused(await adminListProfileGroups({ actor: ann.id }), 403, 'a group creator');
    const all = ok(await adminListProfileGroups({ actor: moderator.id }), 'a moderator');
    expect(all.total === 2 && all.profileGroups.length === 2 && all.canDelete === true, 'both, and deleting is on offer');
    const secret = all.profileGroups.find(profileGroup => profileGroup.name === 'Seen By None');
    expect(secret.visibility === 'secret' && secret.memberCount === 1 && secret.ownerName === 'Ann Owner' && secret.ownerId === ann.id, 'with owner and member count');
    expect(!JSON.stringify(all).includes(ann.email), 'never an email');
    expect(ok(await adminListProfileGroups({ actor: moderator.id, query: 'none' }), 'searching').total === 1, 'searchable');
    pass('admin list');
  },
});

export default databaseReachable
  ? {
    'setup: install kempo-profiles': async ({ pass }) => { await install(); pass('installed'); },
    ...suite(),
    'cleanup: remove everything the suite created': async ({ pass }) => { await purgeAll(); await uninstall(); pass('removed'); },
  }
  : skipped('profile groups lifecycle');
