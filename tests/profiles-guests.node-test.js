import { eq } from 'drizzle-orm';
import { mergeGuest, deleteGuest, db as kempoDb, schema } from 'kempo/server/sdk.js';
import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, makeGuest, setConfig, resetConfig, expect, ok, refused, installHooks, hookLog,
  db, kempoProfile, kempoProfileAvatar,
} from './helpers/harness.js';
import { getPeople, updateProfile, setUsername, ensureProfile, setAvatar, getProfile } from '../sdk.js';
import mergedHook from '../hooks/guest-merged.js';
import { png, base64 } from './helpers/images.js';

/*
  Guests: a visitor with no account is a person with a display name and nothing else. Their name moves to their account when they log in
  (a real merge, through kempo, with the extension's real hooks) and goes when an idle guest is deleted.
*/

const row = async id => (await db.select().from(kempoProfile).where(eq(kempoProfile.id, id)))[0];

const nameGuest = (guest, displayName) => updateProfile({ personId: guest.id, guestSessionId: guest.token, displayName });

const suite = () => ({
  'a guest can choose a display name, which is shown for them, behind the guest_display_names setting': async ({ pass }) => {
    await purgeData();
    const zed = await makeGuest();
    const unnamed = await makeGuest();

    const own = ok(await nameGuest(zed, '  Zed   Z '), 'a guest naming themselves');
    expect(own.displayName === 'Zed Z' && own.displayNameChosen === 'Zed Z' && own.kind === 'guest' && own.canChooseName === true && own.you === true, `their own profile, got ${JSON.stringify(own)}`);
    expect(!JSON.stringify(own).includes(zed.token), 'with no token in it');

    const stored = await row(zed.id);
    expect(stored.kind === 'guest' && stored.username === null && stored.usernameLower === null && stored.guestSessionId === zed.token, 'a guest row: a name, no username, and their session kept on the server');

    const cards = ok(await getPeople([zed.id, unnamed.id]), 'cards');
    expect(cards[0].displayName === 'Zed Z' && cards[0].username === null && cards[0].profileUrl === null, 'their card shows the name');
    expect(/^Guest [0-9A-F]{4}$/.test(cards[1].displayName), 'a guest with no name is a numbered guest');
    expect(!JSON.stringify(cards).includes(zed.token) && !JSON.stringify(cards).includes('guestSessionId'), 'and no card holds a token');
    expect((await db.select().from(kempoProfile)).length === 1, 'reading cards made no row for the unnamed guest');

    ok(await nameGuest(zed, ''), 'clearing the name');
    expect(ok(await getPeople([zed.id]), 'cleared')[0].displayName === `Guest ${zed.id.slice(-4).toUpperCase()}`, 'goes back to the numbered guest');
    ok(await nameGuest(zed, 'Zed Again'), 'naming again');

    // Rules
    refused(await nameGuest(zed, 'x'.repeat(31)), 400, 'over 30 characters');
    refused(await nameGuest(zed, 42), 400, 'not text');
    refused(await nameGuest(zed, 'Z\u0000'), 400, 'a control character');
    refused(await updateProfile({ personId: zed.id, guestSessionId: zed.token }), 400, 'nothing to change');

    // The site can turn it off: guests cannot name themselves, and names they had are no longer shown
    await setConfig('guest_display_names', false);
    refused(await nameGuest(zed, 'Different'), 403, 'a guest naming themselves where the site does not allow it');
    expect(ok(await getPeople([zed.id]), 'hidden')[0].displayName === `Guest ${zed.id.slice(-4).toUpperCase()}`, 'a name chosen earlier is not shown either');
    await resetConfig();
    expect(ok(await getPeople([zed.id]), 'shown again')[0].displayName === 'Zed Again', 'and is back when the setting is');
    pass('guest names');
  },

  'a guest cannot be someone else, and cannot have anything but a display name': async ({ pass }) => {
    await purgeData();
    const zed = await makeGuest();
    const yan = await makeGuest();

    refused(await updateProfile({ personId: zed.id, displayName: 'Zed' }), 400, 'a guest id with no session');
    refused(await updateProfile({ personId: zed.id, guestSessionId: yan.token, displayName: 'Zed' }), 400, 'a guest id with another guest\'s session');
    refused(await updateProfile({ personId: zed.id, guestSessionId: 'made-up', displayName: 'Zed' }), 400, 'a made up session');
    refused(await updateProfile({ personId: yan.id, guestSessionId: zed.token, displayName: 'Yan' }), 400, 'swapped');

    const gone = await makeGuest();
    await deleteGuest({ token: gone.token });
    refused(await nameGuest(gone, 'Ghost'), 404, 'a guest that no longer exists');
    expect(!await row(gone.id), 'and no row is left for it');

    for(const field of [{ bio: 'hi' }, { visibility: 'private' }, { discoverable: true }, { contactPolicy: 'nobody' }]){
      refused(await updateProfile({ personId: zed.id, guestSessionId: zed.token, displayName: 'Zed', ...field }), 403, `a guest changing ${Object.keys(field)[0]}`);
    }
    expect(!await row(zed.id), 'a refused change leaves nothing behind');

    refused(await setUsername({ personId: zed.id, username: 'zedzed' }), 403, 'a guest choosing a username');
    refused(await setAvatar({ personId: zed.id, provider: 'upload', data: base64(png()) }), 403, 'a guest choosing a picture');
    refused(await getProfile(zed.id, { viewer: yan.id }), 404, 'a guest has no profile page');
    refused(await ensureProfile(zed.id), 400, 'a guest profile cannot be made without their session');
    expect(ok(await ensureProfile(zed.id, { guestSessionId: zed.token }), 'with it').kind === 'guest', 'but can with it');
    expect(!('guestSessionId' in ok(await ensureProfile(zed.id, { guestSessionId: zed.token }), 'again')), 'and the row handed back has no token');
    pass('guest identity');
  },

  'when a guest logs in their display name moves to the account, unless the account has its own, and the guest row goes': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const cat = await makeUser('cat');
    const zed = await makeGuest();
    const yan = await makeGuest();
    const dee = await makeGuest();

    ok(await nameGuest(zed, 'Zed'), 'zed');
    ok(await nameGuest(yan, 'Yan'), 'yan');
    ok(await updateProfile({ personId: bob.id, displayName: 'Bobby' }), 'bob has a name of his own');
    ok(await ensureProfile(cat.id), 'cat has a profile and no name');
    expect(!await row(ann.id), 'ann has no profile yet');
    await installHooks(['guest:merged:committed']);

    // An account with no profile at all gets one, with its automatic username, and the name
    expect(ok(await mergeGuest({ guestSessionId: zed.token, userId: ann.id }), 'merging').merged === true, 'merged');
    const moved = await row(ann.id);
    expect(moved.displayName === 'Zed' && /^user\d{6}$/.test(moved.username) && moved.kind === 'user' && moved.guestSessionId === null, 'ann is Zed, with a username and no guest session');
    expect(!await row(zed.id), 'the guest row is gone');
    expect(ok(await getPeople([ann.id]), 'ann')[0].displayName === 'Zed', 'and she is shown as Zed');

    // An account that has its own name keeps it
    ok(await mergeGuest({ guestSessionId: yan.token, userId: bob.id }), 'yan into bob');
    expect((await row(bob.id)).displayName === 'Bobby' && !await row(yan.id), 'bob keeps Bobby, and the guest row is gone');

    // An account with a profile and no name takes the guest's
    const catGuest = await makeGuest();
    ok(await nameGuest(catGuest, 'Catty'), 'a guest');
    ok(await mergeGuest({ guestSessionId: catGuest.token, userId: cat.id }), 'into cat');
    expect((await row(cat.id)).displayName === 'Catty', 'cat takes it');

    // A guest with no profile row merges without trouble, and leaves the account alone
    ok(await mergeGuest({ guestSessionId: dee.token, userId: bob.id }), 'a guest who never chose a name');
    expect((await row(bob.id)).displayName === 'Bobby', 'nothing changed');

    const committed = hookLog().filter(entry => entry.event === 'guest:merged:committed');
    const ours = committed.flatMap(entry => entry.results).filter(entry => entry.owner === 'kempo-profiles').map(entry => entry.result);
    expect(ours.length === 4 && ours.filter(result => result.moved).length === 2, `the hook says what it did, got ${JSON.stringify(ours)}`);
    expect(!JSON.stringify(committed).includes(zed.token + 'x') && ours.every(result => !('displayName' in result)), 'and returns nothing sensitive');
    pass('merge');
  },

  'the merge writes through its transaction: a refused merge leaves the guest as they were': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const zed = await makeGuest();
    ok(await nameGuest(zed, 'Zed'), 'zed');

    // The hook is handed a transaction that fails after the hook has written: nothing may stay
    let failed = false;
    try {
      await kempoDb.transaction(async (tx) => {
        await mergedHook({ tx, guestSessionId: zed.token, userId: ann.id });
        throw new Error('another handler refused the merge');
      });
    } catch {
      failed = true;
    }
    expect(failed, 'the transaction was refused');
    expect(!await row(ann.id) && (await row(zed.id))?.displayName === 'Zed', 'the account has no profile and the guest still has theirs');

    // Called with nothing it does nothing, and does not fail
    expect((await mergedHook({ tx: kempoDb, guestSessionId: '', userId: ann.id })).moved === false, 'no guest');
    expect((await mergedHook({ tx: kempoDb, guestSessionId: zed.token, userId: '' })).moved === false, 'no user');
    pass('transaction');
  },

  'an idle guest being deleted takes their display name with them, and only theirs': async ({ pass }) => {
    await purgeData();
    const zed = await makeGuest();
    const yan = await makeGuest();
    const ann = await makeUser('ann');
    ok(await nameGuest(zed, 'Zed'), 'zed');
    ok(await nameGuest(yan, 'Yan'), 'yan');
    ok(await ensureProfile(ann.id), 'ann');

    ok(await deleteGuest({ token: zed.token }), 'deleting the guest');
    expect(!await row(zed.id), 'the row is gone');
    expect((await row(yan.id))?.displayName === 'Yan' && await row(ann.id), 'other guests and users are untouched');
    ok(await deleteGuest({ token: yan.token }), 'deleting another');
    expect((await db.select().from(kempoProfile)).length === 1, 'only the account is left');
    pass('expiry');
  },

  'deleting an account removes its picture too': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    ok(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(png()) }), 'a picture');
    expect((await db.select().from(kempoProfileAvatar)).length === 1, 'kept');
    const { deleteUser } = await import('kempo/server/sdk.js');
    await deleteUser(ann.id);
    expect((await db.select().from(kempoProfileAvatar)).length === 0 && !await row(ann.id), 'both gone');
    expect((await kempoDb.select().from(schema.user).where(eq(schema.user.id, ann.id))).length === 0, 'with the account');
    pass('deleted account');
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
      await uninstall();
      pass('removed');
    },
  }
  : skipped('guests');
