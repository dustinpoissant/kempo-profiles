import { and, eq, like, sql } from 'drizzle-orm';
import {
  databaseReachable, skipped, install, uninstall, purgeData, setConfig, resetConfig, revokeUsers, revokeGuests, expect, db, schema, makeUser, makeGuest,
  kempoProfile,
} from './helpers/harness.js';
import installScript from '../install.js';
import updateScript from '../update.js';
import uninstallScript from '../uninstall.js';
import { getSetting } from 'kempo/server/sdk.js';

/*
  Installing the way a site does, and installing again: the first install gives people their permissions, and no later install gives
  them back what a site took away or changes what a site set.
*/

const PREFIX = 'kempo-profiles:';

const granted = async group => (await db.select().from(schema.groupPermission).where(eq(schema.groupPermission.groupName, group)))
  .map(row => row.permissionName).filter(name => name.startsWith(PREFIX)).sort();

const permissions = async () => (await db.select().from(schema.permission).where(like(schema.permission.name, `${PREFIX}%`))).map(row => row.name).sort();

const indexes = async () => (await db.execute(sql`SELECT indexname FROM pg_indexes WHERE tablename = 'kempoProfile'`)).map(row => row.indexname).sort();

const MEMBERS = [
  'profile:view', 'profile:edit', 'username:set', 'people:search', 'friends:request', 'friends:manage', 'blocks:manage',
  'profile-groups:view', 'profile-groups:join',
].map(name => PREFIX + name).sort();

const suite = () => ({
  'the first install gives every signed-in user the Members permissions and guests profile:view, and creating profile groups to nobody': async ({ pass }) => {
    expect((await granted('system:Users')).join() === MEMBERS.join(), `system:Users should hold exactly the Members permissions, got ${await granted('system:Users')}`);
    expect((await granted('system:Guests')).join() === `${PREFIX}profile:view`, `system:Guests should hold profile:view only, got ${await granted('system:Guests')}`);
    for(const name of ['profile-groups:create', 'profile-groups:edit', 'profile-groups:members:manage', 'profile-groups:delete', 'profile-groups:admin', 'admin:view', 'admin:profiles:edit']){
      expect(!(await granted('system:Users')).includes(PREFIX + name) && !(await granted('system:Guests')).includes(PREFIX + name), `nobody is given ${name} by default`);
    }

    const all = await permissions();
    expect(all.length === 16, `all sixteen permissions are declared, got ${all.length}`);
    const groups = (await db.select().from(schema.group).where(like(schema.group.name, `${PREFIX}%`))).map(row => row.name).sort();
    expect(groups.join() === ['Administrators', 'Group Creators', 'Members', 'Moderators'].map(name => PREFIX + name).sort().join(), `the four permission groups, got ${groups}`);
    expect((await granted(`${PREFIX}Administrators`)).length === 16 && (await granted(`${PREFIX}Members`)).join() === MEMBERS.join(), 'holding what the plan says');

    const [, retention] = await getSetting('kempo-profiles', 'guest_display_names');
    expect(retention === true, 'the settings exist, with their defaults, and guest display names are on');
    pass('first install');
  },

  'installing or updating again changes nothing, gives back nothing a site took away and overwrites no setting': async ({ pass }) => {
    const users = await granted('system:Users');
    const guests = await granted('system:Guests');
    const permissionsBefore = await permissions();
    const indexesBefore = await indexes();

    await installScript();
    await installScript();
    await updateScript({ oldVersion: '0.0.1', newVersion: '0.0.2' });
    expect((await granted('system:Users')).join() === users.join() && (await granted('system:Guests')).join() === guests.join(), 'the same grants after three more runs');
    expect((await permissions()).join() === permissionsBefore.join() && (await indexes()).join() === indexesBefore.join(), 'the same permissions and indexes');

    // A site takes things away and changes settings
    await revokeUsers('people:search');
    await revokeUsers('friends:request');
    await revokeGuests('profile:view');
    await setConfig('max_friends', 7);
    await setConfig('guest_display_names', false);
    await setConfig('reserved_usernames', ['only-this']);

    await installScript();
    await updateScript({ oldVersion: '0.0.1', newVersion: '0.0.2' });

    const after = await granted('system:Users');
    expect(!after.includes(`${PREFIX}people:search`) && !after.includes(`${PREFIX}friends:request`) && after.length === users.length - 2, 'what the site took from users stays taken');
    expect((await granted('system:Guests')).length === 0, 'and from guests');
    const [, friends] = await getSetting('kempo-profiles', 'max_friends');
    const [, guestNames] = await getSetting('kempo-profiles', 'guest_display_names');
    const [, reserved] = await getSetting('kempo-profiles', 'reserved_usernames');
    expect(friends === 7 && guestNames === false && JSON.stringify(reserved) === '["only-this"]', 'and the settings are the site\'s');
    await resetConfig();
    pass('idempotent');
  },

  'the unique index on the username is created by install, and is what makes a username unique': async ({ pass }) => {
    await purgeData();
    expect((await indexes()).includes('kempoProfileUsernameLower') && (await indexes()).includes('kempoProfileByGuest'), 'the indexes exist after an install');

    // Without it a duplicate would go in; install puts it back
    await db.execute(sql`DROP INDEX "kempoProfileUsernameLower"`);
    await db.execute(sql`DROP INDEX "kempoProfileByGuest"`);
    await db.execute(sql`DROP INDEX "kempoProfileUsernamePrefix"`);
    expect(!(await indexes()).includes('kempoProfileUsernameLower'), 'dropped');
    await installScript();
    expect((await indexes()).join() === ['kempoProfileByGuest', 'kempoProfile_pkey', 'kempoProfileUsernameLower', 'kempoProfileUsernamePrefix'].sort().join(), `install makes the three again, got ${await indexes()}`);

    const now = new Date();
    const insert = (id, usernameLower) => db.insert(kempoProfile).values({ id, kind: id.startsWith('guest:') ? 'guest' : 'user', usernameLower, username: usernameLower, createdAt: now, updatedAt: now });
    await insert('a', 'same');
    let refused = null;
    try { await insert('b', 'same'); } catch(error) { refused = error; }
    expect(refused && (refused.code === '23505' || refused.cause?.code === '23505'), 'two rows with one username are refused by the database itself');
    await insert('guest:1', null);
    await insert('guest:2', null);
    expect((await db.select().from(kempoProfile)).length === 3, 'but any number of guests, who have none, are fine');
    await purgeData();
    pass('index');
  },

  'uninstalling and installing again is a first install again, and uninstall.js has nothing of its own to do': async ({ pass }) => {
    await uninstallScript();
    await uninstall();
    expect((await permissions()).length === 0 && (await granted('system:Users')).length === 0, 'everything is gone');
    await install();
    expect((await granted('system:Users')).join() === MEMBERS.join() && (await granted('system:Guests')).join() === `${PREFIX}profile:view`, 'the permissions are given again');
    expect((await db.select().from(schema.user).where(like(schema.user.email, 'profiles-test-%'))).length === 0, 'and the harness left nobody behind');
    const person = await makeUser('after');
    const guest = await makeGuest();
    expect(person.id && guest.id, 'people can be made');
    pass('reinstall');
  },

  'an install that stopped half way is finished by the next one': async ({ pass }) => {
    // The marker permission is written last: take it away and take a grant away, as an interrupted install would leave things
    await db.delete(schema.groupPermission).where(and(eq(schema.groupPermission.groupName, 'system:Users'), eq(schema.groupPermission.permissionName, `${PREFIX}people:search`)));
    await db.delete(schema.groupPermission).where(eq(schema.groupPermission.permissionName, `${PREFIX}admin:view`));
    await db.delete(schema.permission).where(eq(schema.permission.name, `${PREFIX}admin:view`));
    await installScript();
    expect((await granted('system:Users')).includes(`${PREFIX}people:search`), 'the missing grant is made');
    expect((await permissions()).includes(`${PREFIX}admin:view`), 'and the marker is back');
    pass('resume');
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
  : skipped('install');
