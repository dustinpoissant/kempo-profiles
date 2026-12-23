import { searchPeopleForHook, fallbackScore } from '../server/utils/profiles/search-hook.js';

/*
  The search:query hook: kempo-search calls this for every search, and the `person` type is answered here (people, by username and
  display name). See server/utils/profiles/search-hook.js for the rules.

  This is the one file that knows kempo-search exists. It is only ever run by kempo-search, so the package is there when it runs, but it
  is loaded when needed rather than named in a static import so that this extension needs nothing from it to install or load. If it
  could not be loaded, the same scoring is written out in search-hook.js.
*/
let scorer = null;

const scoreTextOf = async () => {
  scorer ||= import('kempo-search/sdk').then(
    module => (typeof module.scoreText === 'function' ? module.scoreText : fallbackScore),
    () => fallbackScore,
  );
  return scorer;
};

export default async (input) => {
  if(!input?.types?.includes?.('person')) return;
  await searchPeopleForHook({ ...input, scoreText: await scoreTextOf() });
};
