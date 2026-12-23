import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, makeGuest, setConfig, resetConfig, installHooks, removeHooks, hookLog, expect, ok, refused,
} from './helpers/harness.js';
import { purgeFriends, befriend } from './helpers/friends.js';
import { canContact, block, requestFriend } from '../server/sdk/friends.js';
import { updateProfile } from '../server/sdk/profiles.js';

/*
  canContact: whether one person may reach another for some purpose. Chat asks it with 'message', games with 'game'.
*/

const fresh = async () => {
  await purgeData();
  await purgeFriends();
};

const answer = async (from, to, kind = 'message') => ok(await canContact({ from: from.id, to: to.id, kind }), `canContact ${kind}`);

const suite = () => ({
  'the policies: everyone, friends and nobody, from the person\'s own choice or the site\'s': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cy = await makeUser('cy');
    await befriend(ann, cy);

    expect((await answer(bob, ann)).allowed === true, 'the default is everyone');
    await updateProfile({ personId: ann.id, contactPolicy: 'friends' });
    const refusal = await answer(bob, ann);
    expect(refusal.allowed === false && refusal.reason === 'policy', 'friends only: a stranger is turned away for policy');
    expect((await answer(cy, ann)).allowed === true, 'a friend is let in');
    expect((await answer(ann, bob)).allowed === true, 'and the policy is the other person\'s: ann may still reach bob');

    await updateProfile({ personId: ann.id, contactPolicy: 'nobody' });
    expect((await answer(cy, ann)).reason === 'policy' && (await answer(bob, ann)).reason === 'policy', 'nobody: not even a friend');

    // A pending request is not a friendship
    await updateProfile({ personId: ann.id, contactPolicy: 'friends' });
    ok(await requestFriend({ from: bob.id, to: ann.id }), 'bob asks ann');
    expect((await answer(bob, ann)).allowed === false, 'a request does not open the door');

    // The site's default, when the person has not chosen
    await updateProfile({ personId: ann.id, contactPolicy: null });
    expect((await answer(bob, ann)).allowed === true, 'null goes back to the site: everyone');
    await setConfig('contact_policy_default', 'friends');
    expect((await answer(bob, ann)).allowed === false && (await answer(cy, ann)).allowed === true, 'a friends-only site');
    await setConfig('contact_policy_default', 'nobody');
    expect((await answer(cy, ann)).reason === 'policy', 'a site with nobody');
    await setConfig('contact_policy_default', 'rubbish');
    expect((await answer(bob, ann)).allowed === true, 'a setting that is not a policy falls back to everyone');
    await resetConfig();
    await updateProfile({ personId: ann.id, contactPolicy: 'nobody' });
    await setConfig('contact_policy_default', 'everyone');
    expect((await answer(bob, ann)).allowed === false, 'the person\'s own choice beats the site\'s');
    await resetConfig();
    pass('policies');
  },

  'a block denies both ways, whatever the policy': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    ok(await block({ userId: ann.id, target: bob.id }), 'ann blocks bob');
    const toBlocker = await answer(bob, ann);
    const toBlocked = await answer(ann, bob);
    expect(toBlocker.allowed === false && toBlocker.reason === 'blocked', 'the blocked cannot reach the blocker');
    expect(toBlocked.allowed === false && toBlocked.reason === 'blocked', 'and the blocker cannot reach them');
    await updateProfile({ personId: ann.id, contactPolicy: 'nobody' });
    expect((await answer(bob, ann)).reason === 'blocked', 'the block is named before the policy');
    expect((await answer(bob, ann, 'friend-request')).reason === 'blocked', 'for every kind');
    pass('blocked');
  },

  'guests: reachable only where everyone is let in, and never asking for friendship': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const guest = await makeGuest();
    const other = await makeGuest();

    const reachable = ok(await canContact({ from: ann.id, to: guest.id, kind: 'game' }), 'to a guest');
    expect(reachable.allowed === true, 'a guest can be invited when the site default is everyone');
    await setConfig('contact_policy_default', 'friends');
    const refused1 = ok(await canContact({ from: ann.id, to: guest.id, kind: 'game' }), 'friends site');
    expect(refused1.allowed === false && refused1.reason === 'guest', 'on a friends site a guest cannot be reached (they cannot have friends)');
    await setConfig('contact_policy_default', 'nobody');
    expect(ok(await canContact({ from: ann.id, to: guest.id, kind: 'game' }), 'nobody site').reason === 'guest', 'nor on a site with nobody');
    await resetConfig();
    expect(ok(await canContact({ from: ann.id, to: guest.id, kind: 'friend-request' }), 'fr').reason === 'guest', 'a guest cannot be asked to be a friend');

    // A guest reaching a person: the person's policy decides, and a guest is never a friend
    expect(ok(await canContact({ from: guest.id, to: ann.id, kind: 'message' }), 'guest to ann').allowed === true, 'a guest may reach a person who takes everyone');
    await updateProfile({ personId: ann.id, contactPolicy: 'friends' });
    expect(ok(await canContact({ from: guest.id, to: ann.id, kind: 'message' }), 'guest to friends-only').reason === 'policy', 'but not one who takes friends only');
    expect(ok(await canContact({ from: guest.id, to: ann.id, kind: 'friend-request' }), 'guest asks').reason === 'guest', 'and a guest cannot ask for friendship');
    expect(ok(await canContact({ from: guest.id, to: other.id, kind: 'game' }), 'guests').allowed === true, 'guests may reach each other where the site says everyone');
    pass('guests');
  },

  'a friend request ignores the contact policy: friends-only people can be asked': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    await updateProfile({ personId: ann.id, contactPolicy: 'friends' });
    expect((await answer(bob, ann, 'message')).allowed === false, 'not for a message');
    expect((await answer(bob, ann, 'friend-request')).allowed === true, 'but for a friend request: otherwise friendship would be impossible');
    await updateProfile({ personId: ann.id, contactPolicy: 'nobody' });
    expect((await answer(bob, ann, 'friend-request')).allowed === true, 'even for nobody');
    expect(ok(await requestFriend({ from: bob.id, to: ann.id }), 'ask').status === 'pending', 'and the request goes through');
    pass('friend-request kind');
  },

  'the profiles:before_contact hook may veto, last, and sees who and what for': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cy = await makeUser('cy');
    await installHooks(['profiles:before_contact']);
    expect((await answer(ann, bob, 'game')).allowed === true, 'a hook that does not refuse lets it through');
    const seen = hookLog().at(-1);
    expect(seen.event === 'profiles:before_contact' && seen.from === ann.id && seen.to === bob.id && seen.kind === 'game', `the hook is told { from, to, kind }, got ${JSON.stringify(seen)}`);

    await installHooks(['profiles:before_contact'], { refuse: bob.id });
    const vetoed = await answer(ann, bob, 'game');
    expect(vetoed.allowed === false && vetoed.reason === 'vetoed' && vetoed.message === 'Not today', `vetoed with the hook's message, got ${JSON.stringify(vetoed)}`);
    expect((await answer(ann, cy, 'game')).allowed === true, 'others are not affected');

    // The veto is the last check: a person who is blocked or has a policy against it is turned away before the hook is asked
    await installHooks(['profiles:before_contact']);
    await updateProfile({ personId: cy.id, contactPolicy: 'nobody' });
    expect((await answer(ann, cy)).reason === 'policy' && hookLog().length === 0, 'a refusal for policy does not ask the hook');
    await installHooks(['profiles:before_contact'], { refuse: bob.id });

    // It applies to a friend request too, and the person is told why
    const request = refused(await requestFriend({ from: ann.id, to: bob.id }), 403, 'a friend request the hook vetoes');
    expect(request.msg === 'Not today', `the hook's own words reach the person, got "${request.msg}"`);
    await removeHooks();
    expect(ok(await requestFriend({ from: ann.id, to: bob.id }), 'with no hook').status === 'pending', 'and goes through when the hook is gone');
    pass('veto');
  },

  'bad input is refused': async ({ pass }) => {
    await fresh();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    refused(await canContact({ to: bob.id, kind: 'message' }), 400, 'no from');
    refused(await canContact({ from: ann.id, kind: 'message' }), 400, 'no to');
    refused(await canContact({ from: ann.id, to: bob.id }), 400, 'no kind');
    refused(await canContact({ from: ann.id, to: bob.id, kind: '  ' }), 400, 'a blank kind');
    refused(await canContact({ from: ann.id, to: bob.id, kind: 'x'.repeat(61) }), 400, 'a kind that is too long');
    refused(await canContact({ from: ann.id, to: bob.id, kind: 5 }), 400, 'a kind that is not text');
    refused(await canContact({ from: ann.id, to: ann.id, kind: 'message' }), 400, 'oneself');
    refused(await canContact({ from: ann.id, to: 'nobody', kind: 'message' }), 404, 'a stranger');
    refused(await canContact({ from: 'nobody', to: ann.id, kind: 'message' }), 404, 'from a stranger');
    refused(await canContact(), 400, 'nothing');
    pass('input');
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
      await resetConfig().catch(() => {});
      await uninstall();
      pass('removed');
    },
  }
  : skipped('friends contact');
