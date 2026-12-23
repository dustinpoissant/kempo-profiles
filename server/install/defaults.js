import { createRequire } from 'module';
import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import { db, schema } from 'kempo/server/sdk.js';

/*
  Who gets what, on the first install only.

  Having a profile is something an ordinary member of the site does, so the permissions of the `kempo-profiles:Members` group are given
  to every signed-in user (`system:Users`), and `profile:view` to guests (`system:Guests`), because public profiles are meant to be
  public. Creating profile groups (`kempo-profiles:Group Creators`) is given to nobody: a site decides who may.

  kempo runs this script before it creates the declared permissions, so a permission row that already exists means an earlier install
  left it behind, and a site that took one away from its users must not have it handed back by an update or a reinstall that finds
  it. update.js runs this too and so never grants anything.
*/

const require = createRequire(import.meta.url);
const config = require('../../kempo-config.json');

const members = config.groups.find(group => group.name === 'kempo-profiles:Members').permissions;
/*
  The permission whose row says an install has happened. It is one nobody is given by default, and it is written last, so an install that
  stopped half way is finished by the next one.
*/
const MARKER = 'kempo-profiles:admin:view';
const GUEST_PERMISSIONS = ['kempo-profiles:profile:view'];

const describe = name => config.permissions.find(entry => entry.name === name)?.description || null;

const firstInstall = async () => {
  const [existing] = await db.select().from(schema.permission).where(eq(schema.permission.name, MARKER)).limit(1);
  return !existing;
};

const declare = permissionName => db.insert(schema.permission).values({ name: permissionName, description: describe(permissionName), owner: 'kempo-profiles', createdAt: new Date() }).onConflictDoNothing();

const grant = async (groupName, permissionName) => {
  await declare(permissionName);
  const [granted] = await db.select().from(schema.groupPermission)
    .where(and(eq(schema.groupPermission.groupName, groupName), eq(schema.groupPermission.permissionName, permissionName))).limit(1);
  if(!granted) await db.insert(schema.groupPermission).values({ id: randomUUID(), groupName, permissionName, createdAt: new Date() });
};

const groupExists = async (name) => (await db.select().from(schema.group).where(eq(schema.group.name, name)).limit(1)).length > 0;

export default async () => {
  if(!await firstInstall()) return;

  if(await groupExists('system:Users')){
    for(const name of members) await grant('system:Users', name);
  } else {
    console.warn('[kempo-profiles] There is no system:Users group, so nobody can use profiles until the kempo-profiles:Members permissions are given to a group.');
  }

  if(await groupExists('system:Guests')){
    for(const name of GUEST_PERMISSIONS) await grant('system:Guests', name);
  } else {
    console.warn('[kempo-profiles] There is no system:Guests group, so guests cannot open profiles until profile:view is given to one.');
  }

  await declare(MARKER);
};
