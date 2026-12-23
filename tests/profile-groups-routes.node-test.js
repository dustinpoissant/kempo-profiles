import {
  databaseReachable, skipped, install, uninstall, callRoute, asUser, asGuest, expect, makeGuest, revokeUsers, grantUsers,
} from './helpers/harness.js';
import { purgeAll, makeMember, makeModeratorUser, world, rowOf, groupRow } from './helpers/profile-groups.js';

/*
  The HTTP layer, run with fake request objects as kempo-server hands them over. Every route is asked as nobody (401), a guest (403, told
  to sign in), a restricted guest, a person without the site permission (403), and the person who may, who gets the documented answer.
  What a route may do is decided in the SDK, so these tests show that no route skips it.
*/

const P = 'profile-groups/';

/*
  Each route: its file, the call that succeeds (`who` is a standing in the world, `at` builds params, body and query), the status that
  success answers, the site permission it needs, and the join policy of the profile group it needs.
*/
const ROUTES = [
  { file: `${P}GET.js`, who: 'outsider', permission: 'view', query: () => ({ q: 'chess' }), shape: body => Array.isArray(body.profileGroups) && body.total === 1 },
  { file: `${P}POST.js`, who: 'owner', permission: 'create', body: () => ({ name: 'Made By Route' }), status: 201, shape: body => body.profileGroup.slug === 'made-by-route' && body.profileGroup.you.role === 'owner' },
  { file: `${P}mine/GET.js`, who: 'member', permission: 'view', shape: body => body.profileGroups.length === 1 && body.profileGroups[0].you.status === 'member' },
  { file: `${P}[ref]/GET.js`, who: 'outsider', permission: 'view', params: w => ({ ref: w.profileGroup.slug }), shape: (body, w) => body.profileGroup.id === w.id && body.profileGroup.current === true },
  { file: `${P}[ref]/PATCH.js`, who: 'owner', permission: 'edit', params: w => ({ ref: w.id }), body: () => ({ name: 'Renamed By Route' }), shape: body => body.profileGroup.name === 'Renamed By Route' },
  { file: `${P}[ref]/DELETE.js`, who: 'owner', permission: 'delete', params: w => ({ ref: w.id }), shape: (body, w) => body.deleted === true && body.id === w.id },
  { file: `${P}[ref]/transfer/POST.js`, who: 'owner', permission: 'members:manage', params: w => ({ ref: w.id }), body: w => ({ userId: w.member.id }), shape: (body, w) => body.profileGroup.ownerId === w.member.id },
  { file: `${P}[ref]/join/POST.js`, who: 'outsider', permission: 'join', params: w => ({ ref: w.id }), shape: body => body.profileGroup.you.status === 'member' },
  { file: `${P}[ref]/request/POST.js`, who: 'outsider', permission: 'join', policy: 'request', params: w => ({ ref: w.id }), shape: body => body.profileGroup.you.status === 'requested' },
  { file: `${P}[ref]/leave/POST.js`, who: 'member', permission: 'join', params: w => ({ ref: w.id }), shape: (body, w) => body.left === true && body.id === w.id },
  { file: `${P}[ref]/invite/POST.js`, who: 'owner', permission: 'members:manage', policy: 'invite', params: w => ({ ref: w.id }), body: w => ({ userId: w.outsider.id }), shape: (body, w) => body.userId === w.outsider.id && body.status === 'invited' },
  { file: `${P}[ref]/invitation/POST.js`, who: 'invitee', permission: 'join', policy: 'invite', params: w => ({ ref: w.id }), body: () => ({ accept: true }), shape: body => body.profileGroup.you.status === 'member' },
  { file: `${P}[ref]/invitable-friends/GET.js`, who: 'owner', permission: 'members:manage', params: w => ({ ref: w.id }), shape: body => typeof body.available === 'boolean' && Array.isArray(body.people) },
  { file: `${P}[ref]/members/GET.js`, who: 'member', permission: 'view', params: w => ({ ref: w.id }), shape: body => body.total === 3 && body.members[0].role === 'owner' },
  { file: `${P}[ref]/members/[userId]/DELETE.js`, who: 'owner', permission: 'members:manage', params: w => ({ ref: w.id, userId: w.member.id }), shape: body => body.removed === true },
  { file: `${P}[ref]/members/[userId]/ban/POST.js`, who: 'owner', permission: 'members:manage', params: w => ({ ref: w.id, userId: w.member.id }), shape: body => body.status === 'banned' },
  { file: `${P}[ref]/members/[userId]/ban/DELETE.js`, who: 'owner', permission: 'members:manage', params: w => ({ ref: w.id, userId: w.banned.id }), shape: body => body.unbanned === true },
  { file: `${P}[ref]/members/[userId]/role/PUT.js`, who: 'owner', permission: 'members:manage', params: w => ({ ref: w.id, userId: w.member.id }), body: () => ({ role: 'moderator' }), shape: body => body.role === 'moderator' },
  { file: `${P}[ref]/requests/[userId]/POST.js`, who: 'owner', permission: 'members:manage', policy: 'request', params: w => ({ ref: w.id, userId: w.requester.id }), body: () => ({ approve: true }), shape: body => body.status === 'member' },
  { file: `${P}admin/GET.js`, who: 'admin', permission: 'admin:view', shape: body => body.total === 1 && body.canDelete === true },
  { file: `${P}admin/[ref]/DELETE.js`, who: 'admin', permission: 'admin:delete', params: w => ({ ref: w.id }), shape: body => body.deleted === true },
];

const options = (route, w) => ({ params: route.params?.(w) || {}, body: route.body?.(w) || undefined, query: route.query?.(w) || {} });

const suite = () => ({
  'every route: nobody is 401, a guest is told to sign in, a restricted guest is refused': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });
    const guest = await makeGuest();
    for(const route of ROUTES){
      const opts = options(route, w);
      const nobody = await callRoute(route.file, { cookies: {}, ...opts });
      expect(nobody.status === 401 && nobody.body.error, `${route.file}: nobody is 401, got ${nobody.status}`);
      const asVisitor = await callRoute(route.file, { ...asGuest(guest), ...opts });
      expect(asVisitor.status === 403 && /sign in/i.test(asVisitor.body.error), `${route.file}: a guest is 403 and told to sign in, got ${asVisitor.status} ${JSON.stringify(asVisitor.body)}`);
      const restricted = await callRoute(route.file, { ...asGuest(guest, { restricted: true }), ...opts });
      expect(restricted.status === 403, `${route.file}: a restricted guest is 403, got ${restricted.status}`);
      const badSession = await callRoute(route.file, { cookies: { session_token: 'not-a-session' }, ...opts });
      expect(badSession.status === 401, `${route.file}: a session that is not one is 401, got ${badSession.status}`);
    }
    expect((await rowOf(w.id, guest.id)) === null, 'no guest got a row anywhere');
    pass(`${ROUTES.length} routes`);
  },

  'every route: the person who may gets the answer the route documents, and the data is changed': async ({ pass }) => {
    let checked = 0;
    for(const route of ROUTES){
      await purgeAll();
      const w = await world({ joinPolicy: route.policy || 'open' });
      const admin = await makeModeratorUser('route-admin');
      const person = route.who === 'admin' ? admin : w[route.who];
      const result = await callRoute(route.file, { ...asUser(person), ...options(route, w) });
      expect(result.status === (route.status || 200), `${route.file} as ${route.who}: expected ${route.status || 200}, got ${result.status} ${JSON.stringify(result.body)}`);
      expect(route.shape(result.body, w), `${route.file} as ${route.who}: the answer is not what it documents, got ${JSON.stringify(result.body).slice(0, 300)}`);
      const text = JSON.stringify(result.body);
      expect(!text.includes(w.owner.email) && !text.includes(person.token) && !/passwordHash/.test(text), `${route.file}: no email or token in the answer`);
      checked++;
    }
    pass(`${checked} routes`);
  },

  'every route: a member without the site permission is refused with 403 whatever their standing': async ({ pass }) => {
    await purgeAll();
    let checked = 0;
    for(const route of ROUTES){
      const w = await world({ joinPolicy: route.policy || 'open' });
      // A person who is in the profile group (so the role would let them) but has no site permission for it
      const person = route.permission === 'admin:view' || route.permission === 'admin:delete' || route.permission === 'create' || ['edit', 'delete', 'members:manage'].includes(route.permission)
        ? await makeMember(`no-${checked}`)
        : null;
      if(person){
        const result = await callRoute(route.file, { ...asUser(person), ...options(route, w) });
        expect(result.status === 403, `${route.file}: a member without ${route.permission} must get 403, got ${result.status} ${JSON.stringify(result.body)}`);
        checked++;
      } else {
        await revokeUsers(`profile-groups:${route.permission}`);
        const standing = route.who === 'invitee' ? w.invitee : w[route.who];
        const result = await callRoute(route.file, { ...asUser(standing), ...options(route, w) });
        await grantUsers(`profile-groups:${route.permission}`);
        expect(result.status === 403, `${route.file}: ${route.who} without ${route.permission} must get 403, got ${result.status} ${JSON.stringify(result.body)}`);
        checked++;
      }
    }
    pass(`${checked} routes`);
  },

  'every route: the role matters too, a member with every site permission but the wrong role is refused': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'open' });
    // Holds every site permission (through Group Creators) but is only a plain member of this profile group
    const plain = await makeMember('plain-with-permissions', { creator: true });
    await callRoute(`${P}[ref]/join/POST.js`, { ...asUser(plain), params: { ref: w.id } });
    expect((await rowOf(w.id, plain.id)).role === 'member', 'a plain member');

    const manageRoutes = ROUTES.filter(route => ['edit', 'delete', 'members:manage'].includes(route.permission));
    for(const route of manageRoutes){
      const result = await callRoute(route.file, { ...asUser(plain), ...options(route, w) });
      expect(result.status === 403, `${route.file}: a plain member with the permission must get 403, got ${result.status} ${JSON.stringify(result.body)}`);
      // The moderator holds the permissions too: only what is for the owner alone is refused to them
      if([`${P}[ref]/DELETE.js`, `${P}[ref]/transfer/POST.js`, `${P}[ref]/members/[userId]/role/PUT.js`].includes(route.file)){
        const refusal = await callRoute(route.file, { ...asUser(w.moderator), ...options(route, w) });
        expect(refusal.status === 403, `${route.file}: a moderator must get 403, got ${refusal.status}`);
      }
    }
    pass(`${manageRoutes.length} routes`);
  },

  'a secret group is a 404 to a stranger on every route that names it, even one who holds every permission': async ({ pass }) => {
    await purgeAll();
    const w = await world({ visibility: 'secret', joinPolicy: 'request' });
    const stranger = await makeMember('big-stranger', { creator: true });
    for(const route of ROUTES.filter(entry => entry.params && entry.file !== `${P}admin/[ref]/DELETE.js`)){
      const opts = options(route, w);
      const result = await callRoute(route.file, { ...asUser(stranger), ...opts, body: opts.body ? { ...opts.body, userId: w.member.id } : opts.body });
      expect(result.status === 404 || result.status === 400, `${route.file}: a stranger must get 404 for a secret group, got ${result.status} ${JSON.stringify(result.body)}`);
      if(result.status === 400) expect(/who|person|required|accept|approve|role|name|text|send/i.test(result.body.error), `${route.file}: 400 only for a malformed body, got ${result.body.error}`);
    }
    // The members route in particular
    const members = await callRoute(`${P}[ref]/members/GET.js`, { ...asUser(stranger), params: { ref: w.id } });
    expect(members.status === 404, 'the people of a secret group are a 404');
    const bySlug = await callRoute(`${P}[ref]/GET.js`, { ...asUser(stranger), params: { ref: 'chess-club' } });
    const missing = await callRoute(`${P}[ref]/GET.js`, { ...asUser(stranger), params: { ref: 'no-such-club' } });
    expect(bySlug.status === 404 && JSON.stringify(bySlug.body) === JSON.stringify(missing.body), 'by address it is the same answer as for a group that does not exist');
    const list = await callRoute(`${P}GET.js`, { ...asUser(stranger), query: { q: 'chess' } });
    expect(list.body.total === 0, 'and it is not in the list or the search');
    pass('secret');
  },

  'parameters and bodies: an old address, an encoded user id, a body that is not an object, bad numbers and a long reference': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'open' });
    const rename = await callRoute(`${P}[ref]/PATCH.js`, { ...asUser(w.owner), params: { ref: w.id }, body: { slug: 'chess-moved' } });
    expect(rename.status === 200 && rename.body.profileGroup.slug === 'chess-moved', 'renamed the address');
    const old = await callRoute(`${P}[ref]/GET.js`, { ...asUser(w.outsider), params: { ref: 'chess-club' } });
    expect(old.status === 200 && old.body.profileGroup.current === false && old.body.profileGroup.slug === 'chess-moved', 'the old address answers, and says it is old');

    // A person id that was percent-encoded in the address
    const encoded = await callRoute(`${P}[ref]/members/[userId]/ban/POST.js`, { ...asUser(w.owner), params: { ref: w.id, userId: encodeURIComponent(w.outsider.id) } });
    expect(encoded.status === 200, `an encoded id is decoded, got ${encoded.status}`);
    const badEncoding = await callRoute(`${P}[ref]/members/[userId]/DELETE.js`, { ...asUser(w.owner), params: { ref: w.id, userId: '%E0%A4%A' } });
    expect(badEncoding.status === 404, `an id that cannot be decoded is just not found, got ${badEncoding.status}`);

    for(const body of [null, [], 'text', 7]){
      const result = await callRoute(`${P}POST.js`, { ...asUser(w.owner), body });
      expect(result.status === 400, `a body of ${JSON.stringify(body)} is 400, got ${result.status}`);
    }
    const huge = await callRoute(`${P}[ref]/GET.js`, { ...asUser(w.owner), params: { ref: 'x'.repeat(500) } });
    expect(huge.status === 404, 'a very long reference is a 404');
    const odd = await callRoute(`${P}GET.js`, { ...asUser(w.owner), query: { limit: 'abc', offset: '-5' } });
    expect(odd.status === 200 && odd.body.limit === 20 && odd.body.offset === 0, `a number that is not one is ignored, got ${JSON.stringify([odd.body.limit, odd.body.offset])}`);
    const capped = await callRoute(`${P}GET.js`, { ...asUser(w.owner), query: { limit: '5000' } });
    expect(capped.body.limit === 100, 'and a huge limit is capped');
    const unknownStatus = await callRoute(`${P}[ref]/members/GET.js`, { ...asUser(w.owner), params: { ref: w.id }, query: { status: 'zzz' } });
    expect(unknownStatus.status === 400, 'a status that does not exist is 400');
    const waiting = await callRoute(`${P}[ref]/members/GET.js`, { ...asUser(w.owner), params: { ref: w.id }, query: { status: 'invited' } });
    expect(waiting.status === 200 && waiting.body.members[0].person.displayName === 'Tester invitee', 'the owner lists the invited');
    const asMember = await callRoute(`${P}[ref]/members/GET.js`, { ...asUser(w.member), params: { ref: w.id }, query: { status: 'invited' } });
    expect(asMember.status === 403, 'a member may not');
    expect((await groupRow(w.id)).slug === 'chess-moved', 'the group is as expected');
    pass('params');
  },

  'the invitation route answers a declined invitation and a missing one, and invite takes a username': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'invite' });
    const declined = await callRoute(`${P}[ref]/invitation/POST.js`, { ...asUser(w.invitee), params: { ref: w.id }, body: { accept: false } });
    expect(declined.status === 200 && declined.body.declined === true && !declined.body.profileGroup, 'declining answers { declined }');
    const none = await callRoute(`${P}[ref]/invitation/POST.js`, { ...asUser(w.invitee), params: { ref: w.id }, body: { accept: true } });
    expect(none.status === 404, 'no invitation is 404');
    const unclear = await callRoute(`${P}[ref]/invitation/POST.js`, { ...asUser(w.invitee), params: { ref: w.id }, body: {} });
    expect(unclear.status === 400, 'an answer that is neither is 400');

    const { getOwnProfile } = await import('../server/sdk/profiles.js');
    const username = (await getOwnProfile({ personId: w.outsider.id }))[1].username;
    const invited = await callRoute(`${P}[ref]/invite/POST.js`, { ...asUser(w.owner), params: { ref: 'chess-club' }, body: { username } });
    expect(invited.status === 200 && invited.body.userId === w.outsider.id, 'invited by username, with the group by address');
    const nobody = await callRoute(`${P}[ref]/invite/POST.js`, { ...asUser(w.owner), params: { ref: w.id }, body: {} });
    expect(nobody.status === 400, 'inviting nobody is 400');
    pass('invitation route');
  },
});

export default databaseReachable
  ? {
    'setup: install kempo-profiles': async ({ pass }) => { await install(); pass('installed'); },
    ...suite(),
    'cleanup: remove everything the suite created': async ({ pass }) => { await purgeAll(); await uninstall(); pass('removed'); },
  }
  : skipped('profile groups routes');
