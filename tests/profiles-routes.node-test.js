import { eq } from 'drizzle-orm';
import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, makeGuest, setConfig, resetConfig, grantGuests, revokeGuests, grantUsers, revokeUsers,
  callRoute, asUser, asGuest, fakeRequest, expect, db, kempoProfile, resetSearchLimits,
} from './helpers/harness.js';
import { requireSession, requirePermission, requireAccount, requireAllowed, hasPermission } from '../server/utils/profiles/gate.js';
import { png, base64 } from './helpers/images.js';

/*
  The HTTP layer, run with fake request objects as kempo-server would hand them over: who is asking, what each route needs, and what it
  answers. Every route is asked as nobody, as a guest, as a restricted guest, as a member without the permission, and as one with it.
*/

const row = async id => (await db.select().from(kempoProfile).where(eq(kempoProfile.id, id)))[0];

const NOBODY = { cookies: {} };

const status = async (file, options) => (await callRoute(file, options)).status;

const suite = () => ({
  'who is asking: a login, a guest, both, neither, and a restricted guest': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const guest = await makeGuest();

    expect((await requireSession(fakeRequest(NOBODY)))[0].code === 401, 'no login and no guest is 401');
    expect((await requireSession(fakeRequest({ cookies: { session_token: 'not-a-session' } })))[0].code === 401, 'a login that is not one is 401');

    const [, user] = await requireSession(fakeRequest(asUser(ann)));
    expect(user.user.id === ann.id && user.user.guest === false && !('email' in user.user) && user.guestSessionId === null, 'a user is their id and name only');
    const [, visitor] = await requireSession(fakeRequest(asGuest(guest)));
    expect(visitor.user.id === guest.id && visitor.user.guest === true && visitor.guestSessionId === guest.token && visitor.restricted === false, 'a guest is their public id, and their token is kept for the server');
    expect(!JSON.stringify(visitor.user).includes(guest.token), 'but is not part of the user');
    expect((await requireSession(fakeRequest(asGuest(guest, { restricted: true }))))[1].restricted === true, 'restriction is read from the request');
    const [, both] = await requireSession(fakeRequest({ cookies: { session_token: ann.token }, guest: { token: guest.token } }));
    expect(both.user.id === ann.id, 'a login beats a guest cookie');

    expect(await hasPermission(user, 'profile:edit') && await hasPermission(user, 'kempo-profiles:profile:edit'), 'a member holds it, by short or full name');
    expect(!await hasPermission(user, 'admin:view'), 'and not an admin one');
    expect(!await hasPermission(visitor, 'profile:edit') && await hasPermission(visitor, 'profile:view'), 'a guest holds what system:Guests does');
    expect(!await hasPermission({ ...visitor, restricted: true }, 'profile:view'), 'a restricted guest holds nothing');
    const guestRefusal = (await requirePermission(visitor, 'profile:edit'))[0];
    expect(guestRefusal.code === 403 && /sign in/i.test(guestRefusal.msg), `a guest is told to sign in, got "${guestRefusal.msg}"`);
    expect((await requirePermission(user, 'admin:view'))[0].msg === 'Insufficient permissions', 'a user is told they lack permission');
    expect((await requireAccount(fakeRequest(asGuest(guest)), 'profile:edit'))[0].code === 403, 'an account route refuses a guest');
    expect((await requireAllowed(fakeRequest(asGuest(guest)), 'profile:view'))[0] === null, 'a permission route lets a guest who has it in');
    expect((await requireAccount(fakeRequest(NOBODY)))[0].code === 401, 'and nobody is 401');
    pass('gate');
  },

  'GET /me is always answered: nobody, a guest, a restricted guest, a member': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann', { name: 'Ann' });
    const guest = await makeGuest();

    const nobody = await callRoute('me/GET.js', NOBODY);
    expect(nobody.status === 200 && nobody.body.signedIn === false && nobody.body.guest === false && nobody.body.card === null, 'nobody is a 200 with no card');
    expect(Object.values(nobody.body.abilities).every(value => value === false), 'and can do nothing');
    expect(nobody.body.settings.guestDisplayNames === true && nobody.body.settings.usernameRules.minLength === 3 && nobody.body.settings.usernameRules.maxLength === 20, 'the settings a form needs');

    const asGuestBody = (await callRoute('me/GET.js', asGuest(guest))).body;
    expect(asGuestBody.guest === true && asGuestBody.signedIn === false && asGuestBody.card.id === guest.id && asGuestBody.card.kind === 'guest', 'a guest');
    expect(asGuestBody.abilities.setDisplayName === true && asGuestBody.abilities.editProfile === false && asGuestBody.abilities.viewProfiles === true, 'who can name themselves and look at profiles, and nothing more');
    expect(!JSON.stringify(asGuestBody).includes(guest.token), 'and no token anywhere in what they are told');

    const restricted = (await callRoute('me/GET.js', asGuest(guest, { restricted: true }))).body;
    expect(restricted.abilities.setDisplayName === false && restricted.abilities.viewProfiles === false, 'a restricted guest can do nothing');
    await setConfig('guest_display_names', false);
    expect((await callRoute('me/GET.js', asGuest(guest))).body.abilities.setDisplayName === false && (await callRoute('me/GET.js', NOBODY)).body.settings.guestDisplayNames === false, 'and the site can switch guest names off');
    await resetConfig();

    const member = (await callRoute('me/GET.js', asUser(ann))).body;
    expect(member.signedIn === true && member.guest === false && member.card.displayName === 'Ann' && /^user\d{6}$/.test(member.card.username), 'a member');
    expect(member.profile.you === true && member.profile.visibility === 'public' && member.abilities.editProfile && member.abilities.setUsername && member.abilities.searchPeople, 'with their profile and what they may do');
    expect(!member.abilities.administerProfiles && !member.abilities.createProfileGroups, 'but not administer or create profile groups');
    const text = JSON.stringify(member);
    expect(!text.includes(ann.email) && !text.includes(ann.token) && !text.includes('passwordHash'), 'never an email or a token');

    const moderator = await makeUser('mod', { moderator: true });
    expect((await callRoute('me/GET.js', asUser(moderator))).body.abilities.administerProfiles === true, 'a moderator can administer');
    pass('me');
  },

  'PATCH /me: members with profile:edit, guests their name only, nobody else, and never bad input': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const guest = await makeGuest();

    expect(await status('me/PATCH.js', { ...NOBODY, body: { displayName: 'x' } }) === 401, 'nobody is 401');
    expect(await status('me/PATCH.js', { ...asUser(ann), body: null }) === 400, 'no body is 400');
    expect(await status('me/PATCH.js', { ...asUser(ann), body: [] }) === 400, 'a list is 400');
    expect(await status('me/PATCH.js', { ...asUser(ann), body: {} }) === 400, 'nothing to change is 400');
    expect(await status('me/PATCH.js', { ...asUser(ann), body: { nonsense: 1 } }) === 400, 'a field that does not exist is nothing to change');

    const done = await callRoute('me/PATCH.js', { ...asUser(ann), body: { displayName: 'Annie', bio: 'Hello', visibility: 'friends', discoverable: true, contactPolicy: 'friends' } });
    expect(done.status === 200 && done.body.displayName === 'Annie' && done.body.visibility === 'friends' && done.body.you === true, 'a member changes their profile');
    expect(await status('me/PATCH.js', { ...asUser(ann), body: { visibility: 'secret' } }) === 400, 'a bad value is 400');
    expect(await status('me/PATCH.js', { ...asUser(ann), body: { displayName: 'x'.repeat(31) } }) === 400, 'too long is 400');
    expect((await row(ann.id)).visibility === 'friends', 'and nothing changed');
    expect(await status('me/PATCH.js', { ...asUser(ann), body: { guestSessionId: 'x', id: 'someone-else', username: 'sneaky' } }) === 400, 'an id or a username is not a field');

    await revokeUsers('profile:edit');
    expect(await status('me/PATCH.js', { ...asUser(ann), body: { displayName: 'Nope' } }) === 403, 'a member without profile:edit is 403');
    await grantUsers('profile:edit');

    // Guests
    const named = await callRoute('me/PATCH.js', { ...asGuest(guest), body: { displayName: 'Zed' } });
    expect(named.status === 200 && named.body.displayName === 'Zed', 'a guest names themselves with no permission');
    expect(await status('me/PATCH.js', { ...asGuest(guest), body: { displayName: 'Zed', bio: 'sneaky' } }) === 403, 'but only that');
    expect(await status('me/PATCH.js', { ...asGuest(guest, { restricted: true }), body: { displayName: 'Hidden' } }) === 403, 'a restricted guest cannot');
    await setConfig('guest_display_names', false);
    expect(await status('me/PATCH.js', { ...asGuest(guest), body: { displayName: 'Zed2' } }) === 403, 'and not where the site switched it off');
    await resetConfig();
    pass('patch me');
  },

  'PUT /me/username and the check: accounts with username:set only, with every refusal': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const guest = await makeGuest();

    expect(await status('me/username/PUT.js', { ...NOBODY, body: { username: 'sam' } }) === 401, 'nobody is 401');
    expect(await status('me/username/PUT.js', { ...asGuest(guest), body: { username: 'sammy' } }) === 403, 'a guest is 403');
    expect(await status('me/username/check/POST.js', { ...asGuest(guest), body: { username: 'sammy' } }) === 403, 'and cannot check one');

    await revokeUsers('username:set');
    expect(await status('me/username/PUT.js', { ...asUser(ann), body: { username: 'annie' } }) === 403, 'a member without username:set is 403');
    expect(await status('me/username/check/POST.js', { ...asUser(ann), body: { username: 'annie' } }) === 403, 'and cannot check');
    await grantUsers('username:set');

    const set = await callRoute('me/username/PUT.js', { ...asUser(ann), body: { username: 'Annie_B' } });
    expect(set.status === 200 && set.body.username === 'Annie_B' && set.body.profileUrl === '/profile/u/Annie_B', 'a member chooses a username and is told their profile');
    expect(await status('me/username/PUT.js', { ...asUser(bob), body: { username: 'annie_b' } }) === 409, 'taken is 409');
    expect(await status('me/username/PUT.js', { ...asUser(bob), body: { username: 'admin' } }) === 400, 'reserved is 400');
    expect(await status('me/username/PUT.js', { ...asUser(bob), body: { username: 'no good' } }) === 400, 'a bad shape is 400');
    expect(await status('me/username/PUT.js', { ...asUser(bob), body: {} }) === 400, 'none is 400');
    expect(await status('me/username/PUT.js', { ...asUser(bob), body: null }) === 400, 'no body is 400');
    expect(await status('me/username/PUT.js', { ...asUser(ann), body: { username: 'annie_c' } }) === 429, 'a second change is 429 inside the cooldown');

    const check = (await callRoute('me/username/check/POST.js', { ...asUser(bob), body: { username: 'annie_b' } })).body;
    expect(check.available === false && /taken/.test(check.reason), 'the check says taken');
    const free = (await callRoute('me/username/check/POST.js', { ...asUser(bob), body: { username: 'robert' } })).body;
    expect(free.available === true && free.reason === null, 'and free');
    expect((await callRoute('me/username/check/POST.js', { ...asUser(bob), body: { username: 'ab' } })).body.available === false, 'and too short');
    expect((await callRoute('me/username/check/POST.js', { ...asUser(bob), body: { username: 'robert' } })).status === 200 && !await row(bob.id) === false, 'a check changes nothing');
    expect((await row(bob.id)).username !== 'robert', 'the name is not taken by asking');
    pass('username routes');
  },

  'the people routes: cards for anyone, search with its permission, exact lookups, and a profile as the viewer may see it': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann', { name: 'Annabel' });
    const bob = await makeUser('bob');
    const guest = await makeGuest();
    await callRoute('me/username/PUT.js', { ...asUser(ann), body: { username: 'annabel_q' } });
    await callRoute('me/PATCH.js', { ...asUser(ann), body: { discoverable: true, bio: 'About Ann' } });

    // ?ids=
    expect(await status('people/GET.js', NOBODY) === 401, 'cards need someone asking');
    expect(await status('people/GET.js', { ...asUser(bob), query: {} }) === 400, 'no ids is 400');
    expect(await status('people/GET.js', { ...asUser(bob), query: { ids: Array.from({ length: 101 }, (_, i) => `id${i}`).join() } }) === 400, 'over a hundred is 400');
    const cards = (await callRoute('people/GET.js', { ...asUser(bob), query: { ids: `${ann.id}, ${guest.id},nobody` } })).body.people;
    expect(cards.length === 3 && cards[0].username === 'annabel_q' && cards[1].kind === 'guest' && cards[2].displayName === 'Someone', 'cards in order, for a user, a guest and no one');
    expect((await callRoute('people/GET.js', { ...asGuest(guest), query: { ids: ann.id } })).status === 200, 'a guest may ask for cards: a game needs them');
    expect(!JSON.stringify(cards).includes('@test.local'), 'no emails');

    // search
    resetSearchLimits();
    expect(await status('people/search/GET.js', { ...NOBODY, query: { q: 'anna' } }) === 401, 'search needs someone');
    expect((await callRoute('people/search/GET.js', { ...asUser(bob), query: { q: 'anna' } })).body.people.map(card => card.id).join() === ann.id, 'finds her');
    expect(await status('people/search/GET.js', { ...asUser(bob), query: { q: 'a' } }) === 400, 'one character is 400');
    expect(await status('people/search/GET.js', { ...asUser(bob), query: {} }) === 400, 'none is 400');
    expect(await status('people/search/GET.js', { ...asGuest(guest), query: { q: 'anna' } }) === 403, 'a guest is 403 where guests cannot search');
    await revokeUsers('people:search');
    expect(await status('people/search/GET.js', { ...asUser(bob), query: { q: 'anna' } }) === 403, 'a member without people:search is 403');
    await grantUsers('people:search');
    await setConfig('search_per_minute', 1);
    resetSearchLimits();
    await callRoute('people/search/GET.js', { ...asUser(bob), query: { q: 'anna' } });
    expect(await status('people/search/GET.js', { ...asUser(bob), query: { q: 'anna' } }) === 429, 'too fast is 429');
    await resetConfig();

    // by username
    const byName = (name, options = asUser(bob)) => callRoute('people/by-username/[username]/GET.js', { ...options, params: { username: name } });
    expect((await byName('ANNABEL_Q')).body.person.id === ann.id, 'an exact lookup in any case');
    expect((await byName('%40annabel_q')).body.person.id === ann.id, 'a percent-encoded @ is fine');
    expect((await byName('nobody_has_this')).status === 404, 'no one is 404');
    expect((await byName('annabel_q', NOBODY)).status === 401, 'and it needs someone asking');
    await revokeUsers('profile:view');
    expect((await byName('annabel_q')).status === 403, 'a member who cannot view profiles is 403');
    await grantUsers('profile:view');

    // a profile
    const profileOf = (id, options = asUser(bob)) => callRoute('profiles/[personId]/GET.js', { ...options, params: { personId: id } });
    const seen = (await profileOf(ann.id)).body.profile;
    expect(seen.bio === 'About Ann' && seen.username === 'annabel_q' && seen.you === false, 'a profile page\'s data');
    expect((await profileOf(ann.id, asUser(ann))).body.profile.you === true, 'and your own');
    expect((await profileOf(ann.id, asGuest(guest))).status === 200, 'a guest may look where the site lets guests');
    expect((await profileOf(ann.id, asGuest(guest, { restricted: true }))).status === 403, 'not a restricted one');
    expect((await profileOf(ann.id, NOBODY)).status === 401, 'nobody is 401');
    expect((await profileOf('nobody')).status === 404, 'no one is 404');
    expect((await profileOf(encodeURIComponent(guest.id))).status === 404, 'a guest has no page, even with the colon encoded');
    await callRoute('me/PATCH.js', { ...asUser(ann), body: { visibility: 'private' } });
    expect((await profileOf(ann.id)).status === 404, 'a private profile is 404 to everyone else');
    expect((await profileOf(ann.id, asUser(ann))).status === 200, 'and open to its owner');

    // providers
    expect((await callRoute('avatar-providers/GET.js', asUser(bob))).body.providers.map(provider => provider.id).slice(0, 2).join() === 'generated,upload', 'the avatar providers');
    expect(await status('avatar-providers/GET.js', NOBODY) === 401, 'for someone asking');
    pass('people routes');
  },

  'the avatar upload route needs profile:edit and an account': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const guest = await makeGuest();
    const body = { provider: 'upload', data: base64(png()) };

    expect(await status('me/avatar/PUT.js', { ...NOBODY, body }) === 401, 'nobody is 401');
    expect(await status('me/avatar/PUT.js', { ...asGuest(guest), body }) === 403, 'a guest is 403');
    expect(await status('me/avatar/DELETE.js', { ...asGuest(guest) }) === 403, 'and cannot delete one');
    await revokeUsers('profile:edit');
    expect(await status('me/avatar/PUT.js', { ...asUser(ann), body }) === 403, 'a member without profile:edit is 403');
    expect(await status('me/avatar/DELETE.js', asUser(ann)) === 403, 'in both directions');
    await grantUsers('profile:edit');
    expect(await status('me/avatar/PUT.js', { ...asUser(ann), body }) === 200, 'with it, 200');
    pass('avatar routes');
  },

  'the admin routes need admin:view to list and admin:profiles:edit to change, and never show an email': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann', { name: 'Ann Account' });
    const plain = await makeUser('plain');
    const moderator = await makeUser('moderator', { moderator: true });
    const admin = await makeUser('admin', { admin: true });
    const guest = await makeGuest();
    await callRoute('me/username/PUT.js', { ...asUser(ann), body: { username: 'ann_a' } });
    await callRoute('me/PATCH.js', { ...asUser(ann), body: { bio: 'bio', displayName: 'Annie' } });
    await callRoute('me/PATCH.js', { ...asGuest(guest), body: { displayName: 'Zed' } });

    for(const options of [NOBODY, asGuest(guest)]) expect(await status('admin/profiles/GET.js', options) !== 200, 'nobody and a guest cannot list');
    expect(await status('admin/profiles/GET.js', asUser(plain)) === 403, 'a member cannot list');

    const list = await callRoute('admin/profiles/GET.js', asUser(moderator));
    expect(list.status === 200 && list.body.total >= 2, 'a moderator lists');
    const mine = list.body.profiles.find(profile => profile.id === ann.id);
    expect(mine.username === 'ann_a' && mine.displayName === 'Annie' && mine.accountName === 'Ann Account' && mine.hasBio === true && !('bio' in mine), 'with the account name and whether there is a bio, not the bio');
    expect(list.body.profiles.some(profile => profile.kind === 'guest' && profile.displayName === 'Zed'), 'and guests with a name');
    const text = JSON.stringify(list.body);
    expect(!text.includes('@test.local') && !text.includes(guest.token) && !text.includes('guestSessionId'), 'never an email or a token');
    expect((await callRoute('admin/profiles/GET.js', { ...asUser(moderator), query: { q: 'ann_a' } })).body.profiles.map(profile => profile.id).join() === ann.id, 'search by username');
    expect((await callRoute('admin/profiles/GET.js', { ...asUser(moderator), query: { q: 'Account' } })).body.profiles.length === 1, 'by account name');
    expect((await callRoute('admin/profiles/GET.js', { ...asUser(moderator), query: { q: '%' } })).body.profiles.length === 0, 'a percent sign is not a wildcard');
    expect((await callRoute('admin/profiles/GET.js', { ...asUser(admin), query: { limit: '1' } })).body.profiles.length === 1, 'a limit');

    // Change
    const patch = (options, personId, body) => callRoute('admin/profiles/[personId]/PATCH.js', { ...options, params: { personId }, body });
    expect((await patch(asUser(plain), ann.id, { displayName: 'Hacked' })).status === 403, 'a member cannot change');
    expect((await patch(NOBODY, ann.id, { displayName: 'Hacked' })).status === 401, 'nobody is 401');
    expect((await patch(asUser(moderator), ann.id, { displayName: 'Fixed', bio: null, clearAvatar: true })).status === 200, 'a moderator changes');
    const fixed = await row(ann.id);
    expect(fixed.displayName === 'Fixed' && fixed.bio === null, 'the name and bio are changed');
    expect((await patch(asUser(admin), ann.id, { username: 'ann_forced' })).body.username === 'ann_forced', 'an administrator forces a username');
    expect((await patch(asUser(moderator), ann.id, {})).status === 400, 'nothing to change is 400');
    expect((await patch(asUser(moderator), 'nobody', { displayName: 'x' })).status === 404, 'no one is 404');
    expect((await patch(asUser(moderator), ann.id, { displayName: 'x'.repeat(40) })).status === 400, 'rules still apply');
    expect((await patch(asUser(moderator), encodeURIComponent(guest.id), { displayName: 'Renamed Zed' })).status === 200, 'a guest\'s name can be fixed, with the colon encoded');

    // Release
    const release = (options, username) => callRoute('admin/usernames/release/POST.js', { ...options, body: { username } });
    expect((await release(asUser(plain), 'ann_forced')).status === 403, 'a member cannot release');
    expect((await release(asUser(moderator), 'ann_forced')).status === 200, 'a moderator can');
    expect((await release(asUser(moderator), 'ann_forced')).status === 404, 'and a name that is free is 404');
    expect((await release(asUser(moderator), undefined)).status === 400, 'no name is 400');
    pass('admin routes');
  },
});

export default databaseReachable
  ? {
    'setup: install kempo-profiles': async ({ pass }) => {
      await install();
      pass('installed');
    },
    ...suite(),
    'cleanup: remove everything the suite created': async ({ pass }) => {
      await revokeGuests('people:search').catch(() => {});
      await uninstall();
      pass('removed');
    },
  }
  : skipped('routes');
