import { sql } from 'drizzle-orm';
import { getNotifications } from 'kempo/server/sdk.js';
import { eq } from 'drizzle-orm';
import { databaseReachable, skipped, install, uninstall, ok, expect, callRoute, asUser, schema } from './helpers/harness.js';
import { purgeAll, makeCreator, makeMember, world, rowOf, db } from './helpers/profile-groups.js';
import {
  createProfileGroup, inviteToProfileGroup, respondToProfileGroupInvite, requestToJoinProfileGroup, respondToProfileGroupRequest, leaveProfileGroup,
  banFromProfileGroup, removeFromProfileGroup, deleteProfileGroup,
} from '../server/sdk/profile-groups.js';

/*
  Invitations and requests are told through kempo's notification system: a notice with buttons that call this extension's routes as the
  person who presses them. They are closed when answered, withdrawn, or the group goes, and a notification that cannot be made never
  stops the person's action.
*/

const mine = async (userId, pattern) => (await getNotifications({ userId, status: 'all' }))[1].notifications.filter(entry => pattern.test(entry.title));

const keyed = async dedupeKey => (await db.select().from(schema.notification).where(eq(schema.notification.dedupeKey, dedupeKey)));

const suite = () => ({
  'an invitation raises a notice with Accept, Decline and View buttons, one per person and group, owned by kempo-profiles': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'invite' });
    const [notification] = await mine(w.invitee.id, /Invitation to join Chess Club/);
    expect(notification, 'the invited person has a notice');
    const stored = await keyed(`profile-group-invite:${w.id}:${w.invitee.id}`);
    expect(stored.length === 1 && stored[0].owner === 'kempo-profiles' && stored[0].id === notification.id && notification.type === 'notice', 'one notice per person and group, owned by kempo-profiles');
    expect(/Tester owner invited you to join the profile group Chess Club/.test(notification.message), `the message names who invited them, got ${notification.message}`);
    expect(!JSON.stringify(notification).includes(w.owner.email), 'never an email');
    expect(notification.actions.map(action => action.label).join() === 'Accept,Decline,View', 'three buttons');
    const [accept, decline, view] = notification.actions;
    expect(accept.api.method === 'POST' && accept.api.url === `/profile/api/profile-groups/${w.id}/invitation` && accept.api.body.accept === true, 'Accept calls the invitation route with accept true');
    expect(decline.api.url === accept.api.url && decline.api.body.accept === false, 'Decline calls the same with accept false');
    expect(view.href === '/profile/groups/chess-club', 'View opens the page');
    expect((await mine(w.outsider.id, /Invitation/)).length === 0 && (await mine(w.banned.id, /Invitation/)).length === 0, 'nobody who was not invited was told');
    expect((await mine(w.member.id, /Invitation/)).every(entry => entry.status === 'acknowledged'), 'and a member who accepted long ago has nothing open');

    // The buttons work: the route they name is the one that answers, as the person
    const accepted = await callRoute('profile-groups/[ref]/invitation/POST.js', { ...asUser(w.invitee), params: { ref: w.id }, body: accept.api.body });
    expect(accepted.status === 200 && accepted.body.profileGroup.you.status === 'member', 'pressing Accept joins');
    expect((await mine(w.invitee.id, /Invitation/))[0].status === 'acknowledged', 'and the notice is closed');
    pass('invitation');
  },

  'inviting someone again refreshes the one notice, declining closes it, and the person can be invited once more': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'invite' });
    const before = await mine(w.invitee.id, /Invitation/);
    ok(await respondToProfileGroupInvite({ actor: w.invitee.id, profileGroupId: w.id, accept: false }), 'declining');
    expect((await mine(w.invitee.id, /Invitation/))[0].status === 'acknowledged', 'declining closes the notice');
    ok(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.invitee.id }), 'inviting again');
    const after = await mine(w.invitee.id, /Invitation/);
    expect(after.length === 1 && after[0].id === before[0].id && after[0].status !== 'acknowledged', 'the same notice, open again, not a second one');

    // Cancelling the invitation, and banning, close it too
    ok(await removeFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.invitee.id }), 'cancelling');
    expect((await mine(w.invitee.id, /Invitation/))[0].status === 'acknowledged', 'cancelling closes it');
    ok(await inviteToProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.invitee.id }), 'again');
    ok(await banFromProfileGroup({ actor: w.owner.id, profileGroupId: w.id, userId: w.invitee.id }), 'banning');
    expect((await mine(w.invitee.id, /Invitation/))[0].status === 'acknowledged', 'banning closes it');
    pass('refresh');
  },

  'a request tells the owner and the moderators, not the members or the person asking; answering closes it for all and tells the person': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });
    const owner = (await mine(w.owner.id, /asked to join Chess Club/))[0];
    const moderator = (await mine(w.moderator.id, /asked to join Chess Club/))[0];
    expect(owner && moderator && owner.id === moderator.id, 'one notification, sent to both');
    const stored = await keyed(`profile-group-request:${w.id}:${w.requester.id}`);
    expect(owner.title === 'Tester requester asked to join Chess Club' && stored.length === 1 && stored[0].id === owner.id && stored[0].owner === 'kempo-profiles', `titled with the person's name, one per person and group, got ${owner.title}`);
    expect(owner.actions.map(action => action.label).join() === 'Approve,Decline,View', 'Approve, Decline and View');
    expect(owner.actions[0].api.url === `/profile/api/profile-groups/${w.id}/requests/${w.requester.id}` && owner.actions[0].api.body.approve === true && owner.actions[1].api.body.approve === false, 'Approve and Decline call the request route');
    expect((await mine(w.member.id, /asked to join/)).length === 0 && (await mine(w.requester.id, /asked to join/)).length === 0, 'a member and the person asking are not told');

    const pressed = await callRoute('profile-groups/[ref]/requests/[userId]/POST.js', { ...asUser(w.moderator), params: { ref: w.id, userId: w.requester.id }, body: owner.actions[0].api.body });
    expect(pressed.status === 200 && pressed.body.status === 'member', 'pressing Approve as the moderator approves');
    for(const person of [w.owner, w.moderator]) expect((await mine(person.id, /asked to join/))[0].status === 'acknowledged', 'closed for both managers');
    const told = await mine(w.requester.id, /You joined Chess Club/);
    expect(told.length === 1 && told[0].type === 'toast' && told[0].actions[0].href === '/profile/groups/chess-club', 'the person is told they are in');
    pass('request');
  },

  'withdrawing, turning down and deleting the group close what was waiting': async ({ pass }) => {
    await purgeAll();
    const w = await world({ joinPolicy: 'request' });
    ok(await leaveProfileGroup({ actor: w.requester.id, profileGroupId: w.id }), 'withdrawing');
    expect((await mine(w.owner.id, /asked to join/))[0].status === 'acknowledged', 'a withdrawn request is closed');

    ok(await requestToJoinProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 'another asks');
    const open = (await mine(w.owner.id, /Tester outsider asked/))[0];
    expect(open.status !== 'acknowledged', 'open');
    ok(await respondToProfileGroupRequest({ actor: w.owner.id, profileGroupId: w.id, userId: w.outsider.id, approve: false }), 'turning down');
    expect((await mine(w.owner.id, /Tester outsider asked/))[0].status === 'acknowledged', 'turned down is closed');
    expect((await mine(w.outsider.id, /You joined/)).length === 0, 'and the person is not told');

    ok(await requestToJoinProfileGroup({ actor: w.outsider.id, profileGroupId: w.id }), 'asks again');
    expect((await mine(w.owner.id, /Tester outsider asked/))[0].status !== 'acknowledged', 'the same notice is open again');
    ok(await deleteProfileGroup({ actor: w.owner.id, profileGroupId: w.id }), 'deleting the group');
    expect((await mine(w.owner.id, /Tester outsider asked/))[0].status === 'acknowledged', 'deleting the group closes it');
    expect((await mine(w.invitee.id, /Invitation/))[0].status === 'acknowledged', 'and the invitation');
    pass('closing');
  },

  'a notification that cannot be made never stops the person: the invitation and the request exist anyway': async ({ pass }) => {
    await purgeAll();
    const owner = await makeCreator('owner');
    const bob = await makeMember('bob');
    const cat = await makeMember('cat');
    const profileGroup = ok(await createProfileGroup({ actor: owner.id, name: 'No Bell Club', joinPolicy: 'request' }), 'created');

    // Break the notification tables for a moment, as a kempo without them would be
    await db.execute(sql`ALTER TABLE "notificationRecipient" RENAME TO "notificationRecipientAway"`);
    const quiet = console.error;
    const logged = [];
    console.error = (...parts) => logged.push(parts.join(' '));
    try {
      ok(await inviteToProfileGroup({ actor: owner.id, profileGroupId: profileGroup.id, userId: bob.id }), 'inviting with no notifications');
      ok(await requestToJoinProfileGroup({ actor: cat.id, profileGroupId: profileGroup.id }), 'asking with no notifications');
      ok(await respondToProfileGroupRequest({ actor: owner.id, profileGroupId: profileGroup.id, userId: cat.id, approve: true }), 'approving with none');
      ok(await respondToProfileGroupInvite({ actor: bob.id, profileGroupId: profileGroup.id, accept: true }), 'accepting with none');
    } finally {
      console.error = quiet;
      await db.execute(sql`ALTER TABLE "notificationRecipientAway" RENAME TO "notificationRecipient"`);
    }
    expect((await rowOf(profileGroup.id, bob.id)).status === 'member' && (await rowOf(profileGroup.id, cat.id)).status === 'member', 'both are in');
    expect(logged.some(line => /notification about a profile group/.test(line)), `the failure went to the log, got ${JSON.stringify(logged)}`);
    pass('guarded');
  },
});

export default databaseReachable
  ? {
    'setup: install kempo-profiles': async ({ pass }) => { await install(); pass('installed'); },
    ...suite(),
    'cleanup: remove everything the suite created': async ({ pass }) => { await purgeAll(); await uninstall(); pass('removed'); },
  }
  : skipped('profile groups notifications');
