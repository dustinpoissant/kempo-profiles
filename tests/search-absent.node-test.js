import { rename, access } from 'fs/promises';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, resetSearchLimits, expect, ok, root, db, schema,
} from './helpers/harness.js';
import { person } from './helpers/people.js';
import { getPeople, searchPeople } from '../server/sdk/profiles.js';
import { eq } from 'drizzle-orm';

/*
  kempo-profiles with kempo-search not there at all: it installs, it works, and its search hook, which only kempo-search ever calls,
  still scores people by itself if it is called. kempo-search is a devDependency of this repo (the other suite uses it), so for this
  suite its folder is moved away, and put back at the end (and at the start, if an earlier run was stopped half way).
*/

const here = path.join(root, 'node_modules', 'kempo-search');
const away = path.join(root, 'node_modules', '.kempo-search-away');
const exists = target => access(target).then(() => true, () => false);

const restore = async () => {
  if(await exists(away) && !await exists(here)) await rename(away, here);
};

export default databaseReachable
  ? {
    'setup: kempo-search is not there, and kempo-profiles installs': async ({ pass }) => {
      await restore();
      expect(await exists(here), 'this suite needs kempo-search in devDependencies (npm install)');
      await rename(here, away);
      await install();
      pass('installed without it');
    },

    'kempo-search cannot be loaded, and profiles and their search work anyway': async ({ pass }) => {
      await purgeData();
      resetSearchLimits();
      expect(await import('kempo-search/sdk').then(() => false, () => true), 'kempo-search really is absent');

      const [hook] = await db.select().from(schema.hook).where(eq(schema.hook.event, 'search:query'));
      expect(hook && hook.owner === 'kempo-profiles', 'the hook is registered, and harmless: nothing fires it');

      const ann = await person('ann', { username: 'sam_ann', displayName: 'Ann Able' });
      const bob = await person('bob', { username: 'bob_sam', displayName: 'Sam Smith' });
      const searcher = await makeUser('searcher');
      expect(ok(await getPeople([ann.id, bob.id], { viewer: searcher.id }), 'cards').map(card => card.displayName).join() === 'Ann Able,Sam Smith', 'cards');
      expect(ok(await searchPeople({ query: 'sam', viewer: searcher.id }), 'search').map(card => card.username).sort().join() === 'bob_sam,sam_ann', 'and the SDK search');
      pass('works');
    },

    'its search hook, run by hand, scores for itself when kempo-search cannot be loaded': async ({ pass }) => {
      await purgeData();
      resetSearchLimits();
      await person('dee', { username: 'sam', name: 'Dee Diaz' });
      await person('bob', { username: 'bobby', displayName: 'Sam Smith' });
      await person('cy', { username: 'cyrus', displayName: 'Mr Samuel' });
      await person('eve', { username: 'gossam', displayName: 'Eve' });
      const searcher = await makeUser('searcher');

      // A fresh copy of the hook, so a kempo-search loaded earlier in this process cannot have been remembered
      const { default: hook } = await import(`${pathToFileURL(path.join(root, 'hooks', 'search.js')).href}?absent=${Date.now()}`);
      const results = { person: [] };
      const totals = {};
      await hook(Object.freeze({
        search: 'sam', types: ['person'], limit: 20, offset: 0, window: 20, user: { id: searcher.id, name: searcher.name, email: searcher.email },
        permissions: ['kempo-profiles:people:search', 'kempo-profiles:profile:view'], isAdmin: false, results, totals,
      }));
      expect(results.person.map(result => result.username).join() === 'sam,bobby,cyrus,gossam', `found, best first, got ${results.person.map(result => result.username)}`);
      expect(results.person.map(result => result.score).join() === '1,0.9,0.8,0.65', `with kempo-search's scale, got ${results.person.map(result => result.score)}`);
      expect(totals.person === 4, 'and the total');
      pass('fallback scoring');
    },

    'cleanup: kempo-search is put back, and everything the suite created is removed': async ({ pass }) => {
      await restore();
      await uninstall();
      expect(await exists(here) && !await exists(away), 'kempo-search is back where it was');
      pass('restored');
    },
  }
  : skipped('search-absent');
