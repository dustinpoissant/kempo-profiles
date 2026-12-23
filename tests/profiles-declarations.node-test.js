import { readFile, readdir, access } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { DEFAULTS } from '../server/utils/profiles/settings.js';
import * as sdk from '../sdk.js';

/*
  Static checks that what the code asks for is what the extension declares.

  A permission check against a name nobody registered does not error: it answers no, forever, and only for people who are not
  administrators, which is why that kind of bug survives manual testing. And a hook file that is declared but missing would make kempo
  fail to import it on every event.
*/

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(await readFile(path.join(root, 'kempo-config.json'), 'utf8'));

const expect = (condition, message) => {
  if(!condition) throw new Error(message);
};

const walk = async (dir) => {
  const files = [];
  for(const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])){
    if(entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if(entry.isDirectory()) files.push(...await walk(full));
    else if(/\.(js|html)$/.test(entry.name)) files.push(full);
  }
  return files;
};

const exists = target => access(target).then(() => true, () => false);

const sources = new Map();
for(const dir of ['server', 'public', 'hooks', 'admin']){
  for(const file of await walk(path.join(root, dir))) sources.set(file, await readFile(file, 'utf8'));
}

const PREFIX = 'kempo-profiles:';
const declared = new Set(config.permissions.map(permission => permission.name));
/* The permissions the profiles part of the extension checks. The friends and profile groups parts check their own. */
const PROFILES = ['profile:view', 'profile:edit', 'username:set', 'people:search', 'admin:view', 'admin:profiles:edit'];

export default {
  'every permission the profiles code checks is declared, and every one of its own is checked': async ({ pass }) => {
    const text = [...sources.entries()].filter(([file]) => !file.includes(`${path.sep}tests${path.sep}`)).map(([, source]) => source).join('\n');

    // A call that checks a permission names it as a string
    for(const match of text.matchAll(/(?:hasPermission|requirePermission|requireAccount|requireAllowed|holds|allowed)\([^)]*?['"]([a-z:-]+)['"]\)/g)){
      const name = match[1].startsWith(PREFIX) ? match[1] : PREFIX + match[1];
      expect(declared.has(name), `the code checks "${match[1]}" but kempo-config.json does not declare "${name}"`);
    }
    for(const match of text.matchAll(/['"`]kempo-profiles:([a-z:-]+)['"`]/g)){
      if(/^[A-Z]/.test(match[1])) continue;
      expect(declared.has(PREFIX + match[1]) || /^(Members|Group)/.test(match[1]), `"${PREFIX}${match[1]}" is named in the code but not declared`);
    }
    for(const short of PROFILES){
      expect(new RegExp(`['"\`]${short.replace(/[:-]/g, '\\$&')}['"\`]`).test(text), `"${short}" is declared but nothing checks it`);
    }
    pass('permissions');
  },

  'every group grants only declared permissions, and the four groups are what the plan says': async ({ pass }) => {
    for(const group of config.groups){
      expect(group.name.startsWith(PREFIX), `${group.name} should be prefixed with the extension name`);
      for(const name of group.permissions) expect(declared.has(name), `${group.name} grants "${name}", which is not declared`);
    }
    const byName = Object.fromEntries(config.groups.map(group => [group.name, new Set(group.permissions)]));
    expect(Object.keys(byName).sort().join('|') === ['Administrators', 'Group Creators', 'Members', 'Moderators'].map(name => PREFIX + name).sort().join('|'), 'the four permission groups');

    for(const name of declared) expect(byName[`${PREFIX}Administrators`].has(name), `Administrators should hold ${name}`);
    expect(byName[`${PREFIX}Members`].has(`${PREFIX}profile:view`) && byName[`${PREFIX}Members`].has(`${PREFIX}username:set`), 'Members can view and name themselves');
    expect(![...byName[`${PREFIX}Members`]].some(name => /create|delete|admin/.test(name)), 'Members cannot create or delete profile groups or administer');
    expect(byName[`${PREFIX}Moderators`].has(`${PREFIX}admin:profiles:edit`) && byName[`${PREFIX}Moderators`].has(`${PREFIX}profile-groups:admin`), 'Moderators fix profiles and act in any profile group');
    pass('groups');
  },

  'the fallbacks in the code are the defaults the extension declares': async ({ pass }) => {
    for(const setting of config.settings){
      expect(setting.name in DEFAULTS, `${setting.name} is declared but has no fallback in settings.js`);
      const value = setting.type === 'boolean' ? setting.value === 'true' : setting.type === 'number' ? Number(setting.value) : setting.type === 'json' ? JSON.parse(setting.value) : setting.value;
      expect(JSON.stringify(DEFAULTS[setting.name]) === JSON.stringify(value), `${setting.name}: declared ${JSON.stringify(value)}, fallback ${JSON.stringify(DEFAULTS[setting.name])}`);
    }
    for(const name of Object.keys(DEFAULTS)) expect(config.settings.some(setting => setting.name === name), `${name} has a fallback but is not declared`);
    expect(config.settings.length === 22, `the plan says 22 settings, found ${config.settings.length}`);
    pass('settings');
  },

  'every declared hook is a file that exists and exports a function': async ({ pass }) => {
    for(const event of ['guest:merged', 'guest:expired', 'user:deleted', 'profiles:deleted']) expect(config.hooks[event], `${event} should be handled`);
    for(const [event, callback] of Object.entries(config.hooks)){
      expect(callback.startsWith('./'), `${event} should be a path inside the package`);
      const file = path.join(root, callback);
      expect(await exists(file), `${event} names ${callback}, which does not exist`);
      const loaded = await import(`file:///${file.replace(/\\/g, '/')}`);
      expect(typeof loaded.default === 'function', `${callback} should export a function`);
    }
    const { default: cleanup } = await import('../hooks/profiles-deleted.js');
    await cleanup({}); await cleanup({ personId: 'nobody' });
    pass('hooks');
  },

  'the server SDK has every function the plan promises for profiles': async ({ pass }) => {
    for(const name of [
      'getPeople', 'ensureProfile', 'getProfile', 'findByUsername', 'searchPeople', 'updateProfile', 'setUsername', 'setAvatar', 'clearAvatar',
      'validateUsername', 'listAvatarProviders', 'adminUpdateProfile', 'releaseUsername',
    ]){
      expect(typeof sdk[name] === 'function', `sdk.js should export ${name}`);
    }
    pass('sdk');
  },

  'the extension answers on /profile, and its public scope is not one kempo keeps': async ({ pass }) => {
    expect(config['public-scope'] === 'profile', 'public-scope is profile');
    expect(config.schema === './server/db/schema.js', 'the schema is declared');
    for(const dir of ['public/index.page.html', 'public/u/[username]/index.page.html', 'public/sdk.js', 'public/components/ProfileAvatar.js', 'public/components/ProfileCard.js', 'admin/profiles/index.page.html', 'admin/nav-profiles.global.html']){
      expect(await exists(path.join(root, dir)), `${dir} should exist`);
    }
    pass('layout');
  },

  'kempo user groups and profile groups are never confused: nothing in the profiles code calls this feature a bare group': async ({ pass }) => {
    const bad = /\bkempoGroup\b|\bkempoGroupMember\b|\/profile\/api\/groups\b/;
    for(const [file, source] of sources){
      if(file.includes(`${path.sep}tests${path.sep}`)) continue;
      expect(!bad.test(source), `${path.relative(root, file)} names profile groups without the word profile`);
    }
    pass('vocabulary');
  },
};
