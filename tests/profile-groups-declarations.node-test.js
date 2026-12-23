import { readFile, readdir, access } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { DEFAULTS } from '../server/utils/profiles/settings.js';
import * as serverSdk from '../server/sdk/profile-groups.js';
import * as rootSdk from '../sdk.js';

/*
  Static checks on the profile groups part: that what the code asks for is what the extension declares, that nothing here is called by
  the name of kempo's own groups, and that the pages follow the interface rules (no custom CSS, kempo-ui components, icons by name).

  A permission check against a name nobody declared does not error: it answers no for everyone but administrators, which is why that
  kind of bug survives manual testing.
*/

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(await readFile(path.join(root, 'kempo-config.json'), 'utf8'));

const expect = (condition, message) => {
  if(!condition) throw new Error(message);
};

const exists = target => access(target).then(() => true, () => false);

const walk = async (dir) => {
  const files = [];
  for(const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])){
    if(entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if(entry.isDirectory()) files.push(...await walk(full));
    else files.push(full);
  }
  return files;
};

const relative = file => path.relative(root, file).replace(/\\/g, '/');

/* Everything this part owns, as a map of path to text */
const owned = new Map();
for(const dir of ['server/utils/profile-groups', 'public/api/profile-groups', 'public/groups', 'admin/profile-groups']){
  for(const file of await walk(path.join(root, dir))) owned.set(relative(file), await readFile(file, 'utf8'));
}
for(const file of ['server/sdk/profile-groups.js', 'server/db/schema/profile-groups.js', 'server/install/profile-groups.js', 'public/profile-groups-sdk.js', 'admin/nav-profile-groups.global.html']){
  owned.set(file, await readFile(path.join(root, file), 'utf8'));
}
for(const file of await readdir(path.join(root, 'public', 'components'))){
  if(file.startsWith('ProfileGroup')) owned.set(`public/components/${file}`, await readFile(path.join(root, 'public', 'components', file), 'utf8'));
}

/*
  The code of a JavaScript file with its strings, comments and the text of its template literals blanked out, so a word is looked for
  where it would be an identifier. (The expressions inside a template literal are code, and are kept.)
*/
const codeOf = (source) => {
  let out = '';
  let i = 0;
  const n = source.length;
  const template = () => {
    while(i < n){
      const c = source[i];
      if(c === '\\'){ i += 2; continue; }
      if(c === '`'){ i++; return; }
      if(c === '$' && source[i + 1] === '{'){ i += 2; code(true); i++; continue; }
      i++;
    }
  };
  const code = (stop) => {
    let depth = 0;
    while(i < n){
      const c = source[i];
      const next = source[i + 1];
      if(c === '/' && next === '/'){ const end = source.indexOf('\n', i); i = end === -1 ? n : end; continue; }
      if(c === '/' && next === '*'){ const end = source.indexOf('*/', i + 2); i = end === -1 ? n : end + 2; continue; }
      if(c === '\'' || c === '"'){ let j = i + 1; while(j < n && source[j] !== c){ if(source[j] === '\\') j++; j++; } i = j + 1; continue; }
      if(c === '`'){ i++; template(); continue; }
      if(c === '{'){ depth++; out += c; i++; continue; }
      if(c === '}'){ if(stop && depth === 0) return; depth--; out += c; i++; continue; }
      out += c; i++;
    }
  };
  code(false);
  return out;
};

const scriptsOf = html => [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]).join('\n');

const code = new Map();
for(const [file, text] of owned){
  if(file.endsWith('.js')) code.set(file, codeOf(text));
  else if(file.endsWith('.html')) code.set(file, codeOf(scriptsOf(text)));
}

export default {
  'every profile groups permission the code checks is declared, and every one declared is checked': async ({ pass }) => {
    const declared = new Set(config.permissions.map(permission => permission.name));
    const own = ['view', 'join', 'create', 'edit', 'members:manage', 'delete', 'admin'];
    for(const name of own) expect(declared.has(`kempo-profiles:profile-groups:${name}`), `${name} is not declared`);
    expect([...declared].filter(name => name.includes(':profile-groups:')).length === own.length, 'only the seven profile groups permissions are declared');

    const access = owned.get('server/utils/profile-groups/access.js');
    for(const name of own) expect(access.includes(`'${name}'`), `access.js never checks ${name}`);

    // Every permission any file here names exists
    const text = [...owned.values()].join('\n').replace(/kempo-profiles:[a-z-]+:\*/g, '');
    for(const match of text.matchAll(/kempo-profiles:([a-z:-]+[a-z])/g)){
      if(/^[A-Z]/.test(match[1])) continue;
      expect(declared.has(`kempo-profiles:${match[1]}`), `"kempo-profiles:${match[1]}" is named but not declared`);
    }
    expect(/holds\(\{ id: actor \}, 'admin:view'\)/.test(owned.get('server/utils/profile-groups/lifecycle.js')), 'the admin screen checks admin:view');
    expect(declared.has('kempo-profiles:admin:view'), 'which is declared');
    pass('permissions');
  },

  'the permission groups hold what the plan says': async ({ pass }) => {
    const groups = Object.fromEntries(config.groups.map(entry => [entry.name, new Set(entry.permissions)]));
    const need = (group, names) => { for(const name of names) expect(groups[`kempo-profiles:${group}`]?.has(`kempo-profiles:${name}`), `${group} must hold ${name}`); };
    need('Members', ['profile-groups:view', 'profile-groups:join']);
    need('Group Creators', ['profile-groups:create', 'profile-groups:edit', 'profile-groups:members:manage', 'profile-groups:delete']);
    need('Moderators', ['profile-groups:admin', 'admin:view']);
    need('Administrators', ['profile-groups:view', 'profile-groups:join', 'profile-groups:create', 'profile-groups:edit', 'profile-groups:members:manage', 'profile-groups:delete', 'profile-groups:admin']);
    for(const name of ['create', 'edit', 'members:manage', 'delete', 'admin']) expect(!groups['kempo-profiles:Members'].has(`kempo-profiles:profile-groups:${name}`), `Members must not hold ${name}`);
    pass('groups');
  },

  'the settings this part reads are declared, with the same default the code falls back to': async ({ pass }) => {
    for(const name of ['profile_groups_enabled', 'profile_groups_max_owned', 'profile_groups_max_joined', 'profile_groups_max_members']){
      const declared = config.settings.find(setting => setting.name === name);
      expect(declared, `${name} is not declared`);
      const value = declared.type === 'boolean' ? declared.value === 'true' : declared.type === 'number' ? Number(declared.value) : declared.value;
      expect(value === DEFAULTS[name], `${name}: declared ${declared.value}, code falls back to ${DEFAULTS[name]}`);
    }
    const text = [...owned.values()].join('\n');
    for(const name of ['profile_groups_enabled', 'profile_groups_max_owned', 'profile_groups_max_joined', 'profile_groups_max_members']){
      expect(text.includes(`'${name}'`), `${name} is declared but nothing reads it`);
    }
    pass('settings');
  },

  'the hook, the nav entry and the pages are where the plan says': async ({ pass }) => {
    expect(config.hooks['profiles:deleted'] === './hooks/profiles-deleted.js', 'profiles:deleted is handled by the one file that fans it out');
    expect(!Object.values(config.hooks).some(file => /profile-group/.test(file)), 'this part declares no hook of its own for it');
    expect(typeof serverSdk.onPersonDeleted === 'function', 'server/sdk/profile-groups.js exports onPersonDeleted for it');

    const nav = owned.get('admin/nav-profile-groups.global.html');
    expect(/group="Profiles"/.test(nav) && /owner="kempo-profiles"/.test(nav), 'the nav entry joins the Profiles menu');
    const href = nav.match(/href="([^"]+)"/)[1];
    expect(href === '/admin/extension/kempo-profiles/profile-groups/' && await exists(path.join(root, 'admin', 'profile-groups', 'index.page.html')), `it points at the admin page, got ${href}`);
    expect(/require-permissions: kempo-profiles:admin:view/.test(owned.get('admin/profile-groups/index.page.html')), 'which needs admin:view');

    for(const page of ['public/groups/index.page.html', 'public/groups/[slug]/index.page.html']) expect(owned.has(page), `${page} exists`);
    expect(!rootSdk.onPersonDeleted || typeof rootSdk.onPersonDeleted === 'function', 'the root sdk may leave the duplicate name out');
    for(const name of ['createProfileGroup', 'getProfileGroup', 'listProfileGroups', 'listMyProfileGroups', 'updateProfileGroup', 'deleteProfileGroup', 'transferProfileGroup', 'joinProfileGroup', 'requestToJoinProfileGroup', 'inviteToProfileGroup', 'respondToProfileGroupInvite', 'respondToProfileGroupRequest', 'removeFromProfileGroup', 'banFromProfileGroup', 'unbanFromProfileGroup', 'setProfileGroupRole', 'leaveProfileGroup', 'listProfileGroupMembers', 'isProfileGroupMember', 'getProfileGroupRole']){
      expect(typeof serverSdk[name] === 'function', `the plan's ${name} is exported by the server SDK`);
      expect(typeof rootSdk[name] === 'function', `and by kempo-profiles/sdk`);
    }
    pass('wiring');
  },

  'the browser SDK has a function for every server SDK function that a page can call': async ({ pass }) => {
    const browser = owned.get('public/profile-groups-sdk.js');
    const exported = new Set([...browser.matchAll(/export const (\w+)/g)].map(match => match[1]));
    for(const name of ['listProfileGroups', 'listMyProfileGroups', 'getProfileGroup', 'createProfileGroup', 'updateProfileGroup', 'deleteProfileGroup', 'transferProfileGroup', 'joinProfileGroup', 'requestToJoinProfileGroup', 'leaveProfileGroup', 'inviteToProfileGroup', 'respondToProfileGroupInvite', 'respondToProfileGroupRequest', 'listProfileGroupMembers', 'listInvitableFriends', 'removeFromProfileGroup', 'banFromProfileGroup', 'unbanFromProfileGroup', 'setProfileGroupRole', 'adminListProfileGroups', 'adminDeleteProfileGroup']){
      expect(exported.has(name), `the browser SDK lacks ${name}`);
    }
    expect(/from '\/profile\/sdk\.js'/.test(browser), 'it builds on the profiles SDK');
    pass('browser sdk');
  },

  'nothing here is called by the name of kempo\'s own groups: no bare group, groups or groupId in code, no kempo group tables, no file called group': async ({ pass }) => {
    for(const [file, text] of code){
      const bare = text.match(/\b(group|groups|groupId|userGroup|groupPermission|addUserToGroup|removeUserFromGroup|getGroupMembers|listGroups|createGroup)\b/);
      expect(!bare, `${file} uses the name "${bare?.[0]}" for something: it must say profileGroup`);
      expect(!/schema\.(group|userGroup|groupPermission)\b/.test(text), `${file} touches kempo's own group tables`);
    }
    for(const file of owned.keys()){
      const name = path.basename(file);
      expect(!/^groups?\./i.test(name) && !/^[a-z]*-?groups?\.js$/.test(name.replace(/profile-groups?\.js$/, '')), `${file} is called after a bare group`);
    }
    // Every file under public/groups says profileGroup inside
    for(const [file, text] of owned){
      if(file.startsWith('public/groups/')) expect(/profile-?group/i.test(text), `${file} must say profileGroup inside`);
    }
    const tables = (await readFile(path.join(root, 'server/db/schema/profile-groups.js'), 'utf8')).match(/pgTable\('(\w+)'/g).map(match => match.slice(9, -1));
    expect(tables.length === 3 && tables.every(name => name.startsWith('kempoProfileGroup')), `the tables are kempoProfileGroup*, got ${tables}`);
    pass(`${code.size} files`);
  },

  'the pages and components have no custom CSS, use kempo-ui components, icons by literal name, and toasts for feedback': async ({ pass }) => {
    const kempoUi = path.join(root, 'node_modules', 'kempo-ui', 'src');
    for(const [file, text] of owned){
      if(!/\.(js|html)$/.test(file) || file.startsWith('server/') || file.startsWith('public/api/')) continue;
      if(file === 'public/profile-groups-sdk.js') continue;
      expect(!/<style[\s>]/.test(text) && !/\sstyle=/.test(text) && !/static styles/.test(text) && !/\bcss`/.test(text), `${file} must not carry custom CSS`);
      expect(!/<k-icon[^>]*\bname="[^"]*\$\{/.test(text) && !/<k-icon[^>]*\bname=\$\{/.test(text), `${file} must name icons literally`);
      expect(!/[\u{1F300}-\u{1FAFF}\u2190-\u21FF\u2600-\u27BF]/u.test(text), `${file} must use <k-icon>, not an emoji or an arrow character`);
      expect(!/<details|<dialog|<table/.test(text) || file.startsWith('admin/'), `${file} must use a kempo-ui component, not <details>, <dialog> or <table>`);

      for(const match of text.matchAll(/(?:from |src=)['"]\/kempo-ui\/(components\/[A-Za-z/]+\.js|lit-all\.min\.js)['"]/g)){
        expect(await exists(path.join(kempoUi, match[1])), `${file} imports ${match[1]}, which kempo-ui does not have`);
      }
      for(const match of text.matchAll(/['"]\/profile\/(components\/\w+\.js|sdk\.js|profile-groups-sdk\.js)['"]/g)){
        expect(await exists(path.join(root, 'public', match[1])), `${file} imports /profile/${match[1]}, which this extension does not serve`);
      }
    }
    const components = [...owned.entries()].filter(([file]) => file.startsWith('public/components/'));
    expect(components.length === 4, `the four components, got ${components.map(([file]) => file)}`);
    for(const [file, text] of components){
      if(/Card\.js$/.test(file)) continue;
      expect(/import Toast from/.test(text) && /Toast\.(success|error)/.test(text), `${file} gives feedback with a Toast`);
    }
    expect(/<k-tabs>/.test(owned.get('public/components/ProfileGroups.js')) && /<k-tabs>/.test(owned.get('public/components/ProfileGroupView.js')), 'tabs are k-tabs');
    expect(/<k-table/.test(owned.get('admin/profile-groups/index.page.html')), 'the admin list is a kempo-ui table');

    // Every name imported from the browser SDK is exported by it
    const sdk = owned.get('public/profile-groups-sdk.js');
    const exported = new Set([...sdk.matchAll(/export (?:const|\{)\s*(\w+)/g)].map(match => match[1]));
    for(const [file, text] of owned){
      for(const match of text.matchAll(/import \{([^}]+)\} from '\/profile\/profile-groups-sdk\.js'/g)){
        for(const name of match[1].split(',').map(part => part.trim()).filter(Boolean)) expect(exported.has(name), `${file} imports ${name} from the browser SDK, which does not export it`);
      }
    }
    pass('pages');
  },

  'every field the pages read of a profile group is one the server sends': async ({ pass }) => {
    const present = owned.get('server/utils/profile-groups/present.js');
    for(const field of ['id', 'slug', 'name', 'description', 'visibility', 'joinPolicy', 'ownerId', 'memberCount', 'you', 'can']) expect(new RegExp(`\\b${field}\\b`).test(present), `present.js does not send ${field}`);
    const access = owned.get('server/utils/profile-groups/access.js');
    const abilities = access.slice(access.indexOf('export const abilitiesOf'));
    for(const file of ['public/components/ProfileGroups.js', 'public/components/ProfileGroupView.js']){
      for(const match of owned.get(file).matchAll(/\bcan\??\.(\w+)/g)) expect(new RegExp(`\\b${match[1]}:`).test(abilities) || new RegExp(`\\n\\s+${match[1]},`).test(abilities), `${file} reads can.${match[1]}, which abilitiesOf does not compute`);
    }
    pass('fields');
  },

  'the docs name every route, every server SDK function and every event, and say nothing of one that does not exist': async ({ pass }) => {
    const docs = await readFile(path.join(root, 'docs', 'profile-groups.md'), 'utf8');

    const routes = [...owned.keys()].filter(file => file.startsWith('public/api/profile-groups/')).map((file) => {
      const method = /(GET|POST|PUT|PATCH|DELETE)\.js$/.exec(file)[1];
      const directory = file.replace('public/api/profile-groups/', '').replace(/(GET|POST|PUT|PATCH|DELETE)\.js$/, '').replace(/\[(\w+)\]/g, '{$1}').replace(/\/$/, '');
      return `${method} /${directory}`;
    });
    expect(routes.length === 21, `21 route files, got ${routes.length}`);
    for(const route of routes) expect(docs.includes(`\`${route}\``) || docs.includes(`\`${route} `), `docs/profile-groups.md does not document ${route}`);

    for(const name of Object.keys(serverSdk)) expect(docs.includes(name), `docs/profile-groups.md does not mention ${name}`);

    const fired = new Set([...[...owned.entries()].filter(([file]) => file.startsWith('server/')).map(([, text]) => text).join('\n').matchAll(/notify\('(profile-groups:\w+)'/g)].map(match => match[1]));
    expect(fired.size === 12, `twelve events are fired, got ${[...fired]}`);
    for(const event of [...fired, 'profile-groups:before_join']) expect(docs.includes(`\`${event}\``), `docs/profile-groups.md does not document ${event}`);
    for(const match of docs.matchAll(/`(profile-groups:[a-z_]+)`/g)){
      if(['profile-groups:before_join'].includes(match[1])) continue;
      expect(fired.has(match[1]) || /^profile-groups:(view|join|create|edit|delete|admin)$/.test(match[1]), `the docs name the event ${match[1]}, which nothing fires`);
    }
    pass('docs');
  },
};
