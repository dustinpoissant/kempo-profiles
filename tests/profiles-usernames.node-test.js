import { eq } from 'drizzle-orm';
import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, makeGuest, setConfig, resetConfig, installHooks, hookLog,
  expect, ok, refused, db, kempoProfile, kempoProfileUsernameHold,
} from './helpers/harness.js';
import { ensureProfile, setUsername, validateUsername, adminUpdateProfile, releaseUsername } from '../sdk.js';
import { checkUsername } from '../server/utils/profiles/usernames.js';
import { deleteUser } from 'kempo/server/sdk.js';

/*
  Usernames: the rules, the reserved words, the hold on a name somebody gave up, the cooldown, the automatic names, and uniqueness
  when people ask for the same name at the same moment.
*/

const row = async id => (await db.select().from(kempoProfile).where(eq(kempoProfile.id, id)))[0];
const hold = async name => (await db.select().from(kempoProfileUsernameHold).where(eq(kempoProfileUsernameHold.usernameLower, name)))[0];

const suite = () => ({
  'a username is letters, numbers and underscores, in range, never starting or ending with one or doubling it': async ({ pass }) => {
    await purgeData();
    const good = { sam: 'sam', Sam_42: 'sam_42', 'a_b_c': 'a_b_c', abc: 'abc', '  Padded  ': 'padded', ALLCAPS: 'allcaps', x1y: 'x1y', '123': '123', [`a${'b'.repeat(19)}`]: `a${'b'.repeat(19)}` };
    for(const [typed, lower] of Object.entries(good)){
      const valid = ok(await validateUsername(typed), `"${typed}"`);
      expect(valid.usernameLower === lower && valid.username === typed.trim(), `"${typed}" should be kept as typed and compared as "${lower}", got ${JSON.stringify(valid)}`);
    }

    const bad = {
      'ab': /at least 3/, '': /Choose/, '   ': /Choose/, ['a'.repeat(21)]: /at most 20/, '_sam': /start or end/, 'sam_': /start or end/, 'a__b': /two underscores/,
      'sam smith': /only letters/, 'sam-smith': /only letters/, 'sam.smith': /only letters/, 'sam!': /only letters/, 'sàm': /only letters/, '日本語': /only letters/,
      'sam\nsmith': /only letters/, 'sam@home': /only letters/, '../x': /only letters/,
    };
    for(const [typed, message] of Object.entries(bad)) refused(await validateUsername(typed), 400, `"${typed}"`);
    for(const [typed, message] of Object.entries(bad)){
      const [error] = await validateUsername(typed);
      expect(message.test(error.msg), `"${typed}" should say ${message}, got "${error.msg}"`);
    }
    for(const value of [null, undefined, 42, {}, ['sam']]) refused(await validateUsername(value), 400, `a ${typeof value} value`);

    // The rules are the site's settings, read when asked
    await setConfig('username_min_length', 5);
    await setConfig('username_max_length', 8);
    refused(await validateUsername('four'), 400, 'one under a raised minimum');
    refused(await validateUsername('ninechars'), 400, 'one over a lowered maximum');
    ok(await validateUsername('fiveee'), 'one in the new range');
    await resetConfig();
    ok(await validateUsername('four'), 'back to the default minimum');
    pass('format');
  },

  'reserved words are refused whole and in any case, and a name that only starts with one is fine': async ({ pass }) => {
    await purgeData();
    for(const name of ['admin', 'ADMIN', 'Root', 'support', 'kempo', 'profile', 'u', 'api', 'me', 'guest', 'user', 'null', 'undefined', 'moderator']){
      if(name.length < 3) continue;
      refused(await validateUsername(name), 400, `the reserved word ${name}`);
    }
    ok(await validateUsername('admins'), 'a word that only contains a reserved one');
    ok(await validateUsername('administrators'), 'a longer word');
    ok(await validateUsername('the_admin'), 'a reserved word inside');

    // The list is a setting, compared in lower case; an automatic name is never reserved
    await setConfig('reserved_usernames', ['Bob', 'user123456']);
    refused(await validateUsername('bob'), 400, 'a word the site added');
    refused(await validateUsername('BOB'), 400, 'in any case');
    ok(await validateUsername('admin'), 'a default word the site took off the list');
    ok(await validateUsername('user123456'), 'the automatic form, even on the list');
    ok(await validateUsername('user42'), 'user and digits');
    await resetConfig();
    pass('reserved');
  },

  'every user gets an automatic username, user and six digits, made once and never changed by being asked again': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const first = ok(await ensureProfile(ann.id), 'ensuring');
    expect(/^user\d{6}$/.test(first.username) && first.usernameLower === first.username && first.kind === 'user', `an automatic username, got ${first.username}`);
    expect(first.usernameChangedAt === null && first.displayName === null, 'not chosen by the person, and no display name so the account name shows');
    expect(ok(await ensureProfile(ann.id), 'again').username === first.username, 'asking again changes nothing');
    expect(!('guestSessionId' in first), 'the row handed out carries no token field');

    // Many at once, and many people: every row is one, every username is distinct
    const people = await Promise.all(Array.from({ length: 12 }, (_, index) => makeUser(`p${index}`)));
    const rows = await Promise.all([...people, ...people, ann].map(person => ensureProfile(person.id)));
    const names = new Set(rows.map(([error, profile]) => { expect(!error, 'concurrent ensure'); return profile.username; }));
    expect(names.size === 13, `13 people have 13 usernames, got ${names.size}`);
    expect((await db.select().from(kempoProfile)).length === 13, 'and one row each, however many asked at once');

    refused(await ensureProfile('no-such-user'), 404, 'a person who does not exist');
    refused(await ensureProfile(''), 400, 'no id');
    refused(await ensureProfile(null), 400, 'a null id');
    pass('automatic');
  },

  'choosing a username: the first choice is free, it is shown as typed and unique in any case, a change waits out the cooldown': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    await ensureProfile(ann.id);

    const set = ok(await setUsername({ personId: ann.id, username: 'Ann_Marie' }), 'the first real choice');
    expect(set.username === 'Ann_Marie' && set.changed === true, 'it is changed');
    const saved = await row(ann.id);
    expect(saved.username === 'Ann_Marie' && saved.usernameLower === 'ann_marie' && saved.usernameChangedAt, 'stored as typed, compared in lower case, with the time');
    expect(!await hold(saved.usernameLower), 'the automatic name that was replaced is not held: it is only a number');

    refused(await setUsername({ personId: bob.id, username: 'ann_marie' }), 409, 'the same name in lower case');
    refused(await setUsername({ personId: bob.id, username: 'ANN_MARIE' }), 409, 'the same name in capitals');
    ok(await setUsername({ personId: bob.id, username: 'bobby' }), 'a different name');

    expect(ok(await setUsername({ personId: ann.id, username: 'Ann_Marie' }), 'the same again').changed === false, 'asking for what you have changes nothing');
    ok(await setUsername({ personId: ann.id, username: 'ANN_MARIE' }), 'only the capitals change: still the same name, so not a rename and not on cooldown');
    expect((await row(ann.id)).username === 'ANN_MARIE' && !await hold('ann_marie'), 'the capitals changed and nothing was held');

    // Now the cooldown applies
    const waiting = refused(await setUsername({ personId: ann.id, username: 'annie' }), 429, 'a second change inside the cooldown');
    expect(/again on \d{4}-\d{2}-\d{2}/.test(waiting.msg), `it says when, got "${waiting.msg}"`);
    expect((await row(ann.id)).username === 'ANN_MARIE', 'and nothing changed');

    await setConfig('username_change_cooldown_days', 0);
    ok(await setUsername({ personId: ann.id, username: 'annie' }), 'with no cooldown set');
    await resetConfig();

    // Time passing
    await db.update(kempoProfile).set({ usernameChangedAt: new Date(Date.now() - 31 * 86400000) }).where(eq(kempoProfile.id, bob.id));
    ok(await setUsername({ personId: bob.id, username: 'robert' }), 'after the cooldown has run out');

    refused(await setUsername({ personId: ann.id, username: 'admin' }), 400, 'a reserved word');
    refused(await setUsername({ personId: ann.id, username: 'a' }), 400, 'too short');
    refused(await setUsername({ personId: '', username: 'sam' }), 400, 'nobody');
    refused(await setUsername({ personId: 'no-such-user', username: 'samuel' }), 404, 'someone who does not exist');
    refused(await setUsername({ personId: ann.id }), 400, 'no username');
    pass('choosing');
  },

  'a name somebody gave up is held: nobody else can take it until the hold ends, and its owner can take it back': async ({ pass }) => {
    await purgeData();
    await setConfig('username_change_cooldown_days', 0);
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    ok(await setUsername({ personId: ann.id, username: 'annie' }), 'ann chooses');
    ok(await setUsername({ personId: ann.id, username: 'anna' }), 'ann renames');

    const held = await hold('annie');
    expect(held && held.releasedBy === ann.id && held.holdUntil > new Date(Date.now() + 80 * 86400000), 'the old name is on hold for about 90 days');
    refused(await setUsername({ personId: bob.id, username: 'annie' }), 409, 'bob taking a held name');
    refused(await setUsername({ personId: bob.id, username: 'ANNIE' }), 409, 'in capitals');
    expect((await row(bob.id)) === undefined || (await row(bob.id)).username !== 'annie', 'and he does not end up with it');

    const check = ok(await checkUsername({ personId: bob.id, username: 'annie' }), 'checking');
    expect(check.available === false && /not available/.test(check.reason), 'the form says so before he tries');
    expect(ok(await checkUsername({ personId: ann.id, username: 'annie' }), 'checking as the owner').available === true, 'but it is free for the person who let it go');

    ok(await setUsername({ personId: ann.id, username: 'annie' }), 'ann takes it back');
    expect(!await hold('annie') && (await hold('anna'))?.releasedBy === ann.id, 'her old hold is gone and "anna" is held now');
    ok(await setUsername({ personId: bob.id, username: 'annabel' }), 'bob takes another');

    // When the hold runs out, anyone may have it
    await db.update(kempoProfileUsernameHold).set({ holdUntil: new Date(Date.now() - 1000) }).where(eq(kempoProfileUsernameHold.usernameLower, 'anna'));
    ok(await setUsername({ personId: bob.id, username: 'anna' }), 'a name whose hold ended');

    // Hold days of 0 means a name is free at once
    await setConfig('username_hold_days', 0);
    ok(await setUsername({ personId: bob.id, username: 'robbie' }), 'bob renames with no holds');
    expect(!await hold('anna'), 'nothing is held');
    ok(await setUsername({ personId: ann.id, username: 'anna' }), 'so ann may take "anna" straight away; and anyone else could have');
    await resetConfig();
    pass('holds');
  },

  'two people asking for the same username at the same moment: one gets it and the other is told it is taken': async ({ pass }) => {
    await purgeData();
    const people = await Promise.all(Array.from({ length: 8 }, (_, index) => makeUser(`r${index}`)));
    const results = await Promise.all(people.map(person => setUsername({ personId: person.id, username: 'Contested' })));

    const winners = results.filter(([error]) => !error);
    expect(winners.length === 1, `exactly one wins, got ${winners.length}`);
    for(const [error] of results.filter(([error]) => error)) expect(error.code === 409, `the others are told 409, got ${JSON.stringify(error)}`);
    expect((await db.select().from(kempoProfile).where(eq(kempoProfile.usernameLower, 'contested'))).length === 1, 'and the table holds it once');
    pass('race');
  },

  'a name let go of at the moment someone asks for it cannot be taken': async ({ pass }) => {
    await purgeData();
    await setConfig('username_change_cooldown_days', 0);
    for(let round = 0; round < 6; round++){
      const ann = await makeUser(`a${round}`);
      const bob = await makeUser(`b${round}`);
      const name = `shared${round}`;
      ok(await setUsername({ personId: ann.id, username: name }), 'ann has it');

      const [, taken] = await Promise.all([
        setUsername({ personId: ann.id, username: `moved${round}` }),
        setUsername({ personId: bob.id, username: name }),
      ]);
      expect(taken[0]?.code === 409 && taken[1] === null, `bob must be refused while the name is held for ann, got ${JSON.stringify(taken)}`);
      expect((await row(bob.id))?.username !== name, 'bob does not own it');
      expect((await hold(name))?.releasedBy === ann.id, 'it is held for ann');
    }
    await resetConfig();
    pass('race with hold');
  },

  'guests have no username': async ({ pass }) => {
    await purgeData();
    const guest = await makeGuest();
    refused(await setUsername({ personId: guest.id, username: 'sneaky' }), 403, 'a guest choosing a username');
    refused(await ensureProfile(guest.id), 400, 'a guest profile without its session');
    pass('guests');
  },

  'the username_changed and updated events fire, with the old and the new name': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    await installHooks(['profiles:username_changed', 'profiles:updated', 'profiles:created']);
    ok(await ensureProfile(ann.id), 'ensuring');
    ok(await setUsername({ personId: ann.id, username: 'annie' }), 'choosing');

    const events = hookLog();
    expect(events.some(entry => entry.event === 'profiles:created' && entry.personId === ann.id && entry.kind === 'user'), 'created fires once for a new profile');
    const changed = events.find(entry => entry.event === 'profiles:username_changed');
    expect(changed && changed.personId === ann.id && /^user\d{6}$/.test(changed.from) && changed.to === 'annie', `username_changed carries from and to, got ${JSON.stringify(changed)}`);
    expect(events.some(entry => entry.event === 'profiles:updated' && entry.changed.includes('username')), 'updated says what changed');

    // A hook that explodes does not undo the rename or leak
    await installHooks(['profiles:username_changed'], { explode: ann.id });
    await setConfig('username_change_cooldown_days', 0);
    ok(await setUsername({ personId: ann.id, username: 'annabel' }), 'a hook that throws');
    expect((await row(ann.id)).username === 'annabel', 'the rename stands');
    await resetConfig();
    pass('events');
  },

  'an administrator can force a rename (no cooldown, the old name held even from its owner) and release a name': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const mod = await makeUser('mod', { moderator: true });
    const plain = await makeUser('plain');
    ok(await setUsername({ personId: ann.id, username: 'abusive' }), 'ann picks a name');

    refused(await adminUpdateProfile({ actor: plain.id, personId: ann.id, username: 'nope' }), 403, 'a member forcing a rename');
    refused(await adminUpdateProfile({ actor: undefined, personId: ann.id, username: 'nope' }), 403, 'no actor');
    refused(await adminUpdateProfile({ actor: 'guest:abc', personId: ann.id, username: 'nope' }), 403, 'a guest actor');

    const done = ok(await adminUpdateProfile({ actor: mod.id, personId: ann.id, username: 'renamed' }), 'a moderator forcing it');
    expect(done.username === 'renamed', 'it changed, though ann is inside her cooldown');
    expect((await hold('abusive'))?.releasedBy === null, 'the old name is held with nobody allowed to take it back');
    await setConfig('username_change_cooldown_days', 0);
    refused(await setUsername({ personId: ann.id, username: 'abusive' }), 409, 'ann taking it back');
    await resetConfig();
    refused(await adminUpdateProfile({ actor: mod.id, personId: ann.id, username: 'admin' }), 400, 'forcing a reserved name');
    refused(await adminUpdateProfile({ actor: mod.id, personId: 'no-one', username: 'whoever' }), 404, 'forcing a rename on no one');

    // Release: a held name becomes free, a name in use is taken from its owner who gets an automatic one
    refused(await releaseUsername({ actor: plain.id, username: 'abusive' }), 403, 'a member releasing');
    ok(await releaseUsername({ actor: mod.id, username: 'abusive' }), 'releasing a held name');
    expect(!await hold('abusive'), 'it is free');
    await setConfig('username_change_cooldown_days', 0);
    ok(await setUsername({ personId: ann.id, username: 'abusive' }), 'so ann (or anyone) may have it again');

    const released = ok(await releaseUsername({ actor: mod.id, username: 'ABUSIVE' }), 'releasing a name in use');
    expect(released.personId === ann.id, 'it says whose it was');
    const after = await row(ann.id);
    expect(/^user\d{6}$/.test(after.username) && after.usernameChangedAt === null, 'who is back to an automatic name');
    refused(await releaseUsername({ actor: mod.id, username: 'nobody_has_this' }), 404, 'a name nobody uses or holds');
    await resetConfig();
    pass('admin');
  },

  'deleting an account removes its profile and holds the username it chose, but not an automatic one': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const spare = await makeUser('spare');
    ok(await setUsername({ personId: ann.id, username: 'goner' }), 'ann chooses');
    const automatic = ok(await ensureProfile(bob.id), 'bob has an automatic name').username;
    await installHooks(['profiles:deleted']);

    await deleteUser(ann.id);
    await deleteUser(bob.id);
    expect(!await row(ann.id) && !await row(bob.id), 'both profiles are gone');
    expect((await hold('goner'))?.holdUntil > new Date(), 'the chosen username is held');
    expect(!await hold(automatic), 'an automatic one is just let go');
    refused(await setUsername({ personId: spare.id, username: 'goner' }), 409, 'someone else taking the dead account\'s name');
    expect(hookLog().filter(entry => entry.event === 'profiles:deleted').map(entry => entry.personId).sort().join() === [ann.id, bob.id].sort().join(), 'profiles:deleted tells everyone else to clean up');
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
  : skipped('usernames');
