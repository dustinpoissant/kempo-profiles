/*
  What profiles need to know about how two people stand to each other (blocked? friends?), which friends.js (the friends part of this
  extension) knows. Profiles work with no friends at all, so the seam is dynamic: it asks server/sdk/friends.js for `isBlocked`,
  `areFriends` and `friendCount` when they exist, and answers "no, no and unknown" when they do not.

  It is a dynamic import, not a static one, so profiles never depend on the friends part loading (and the friends part can use profiles
  without a cycle).

  A test (or any code that wants to stand in for the friends part) swaps the answers with `useRelations`.
*/

let override = null;

export const useRelations = (provider) => { override = provider || null; };

const provider = async () => {
  if(override) return override;
  try {
    return await import('../../sdk/friends.js');
  } catch {
    return {};
  }
};

/* True if either of them has blocked the other. */
export const blocked = async (a, b) => {
  if(!a || !b || a === b) return false;
  const { isBlocked } = await provider();
  if(typeof isBlocked !== 'function') return false;
  const [error, answer] = await isBlocked(a, b);
  return !error && answer === true;
};

export const friends = async (a, b) => {
  if(!a || !b || a === b) return false;
  const { areFriends } = await provider();
  if(typeof areFriends !== 'function') return false;
  const [error, answer] = await areFriends(a, b);
  return !error && answer === true;
};

/* The number of accepted friends, or null when there is nothing that counts them. */
export const friendCountOf = async (id) => {
  const { friendCount } = await provider();
  if(typeof friendCount !== 'function') return null;
  const [error, count] = await friendCount(id);
  return error || !Number.isInteger(count) ? null : count;
};

/* Whether the friends part is there at all, so a page can say whether to offer "Add friend". */
export const friendsAvailable = async () => typeof (await provider()).areFriends === 'function';

/*
  Many at once, for search, which must not ask a question per person it scans. `blockedAmong(viewer, ids)` is the set of those ids
  that have blocked the viewer or been blocked by them; `friendsAmong(viewer, ids)` the set that are the viewer's accepted friends.

  They use `blockedAmong` and `friendsAmong` from the friends part when it has them (one query each) and otherwise ask the questions
  above one person at a time, so a stand-in with only `isBlocked` and `areFriends` still works.

  If the friends part cannot answer, a search treats everyone as blocked and nobody as a friend: showing nobody is better than showing
  someone who should have been hidden.
*/
const asSet = async (name, viewer, ids, single) => {
  const found = new Set();
  const wanted = [...new Set(ids)].filter(id => id && id !== viewer);
  if(!viewer || !wanted.length) return found;

  const batch = (await provider())[name];
  if(typeof batch === 'function'){
    const [error, list] = await batch(viewer, wanted);
    if(error || !Array.isArray(list)) return name === 'blockedAmong' ? new Set(wanted) : found;
    for(const id of list) found.add(id);
    return found;
  }
  for(const id of wanted) if(await single(viewer, id)) found.add(id);
  return found;
};

export const blockedAmong = (viewer, ids) => asSet('blockedAmong', viewer, ids, blocked);
export const friendsAmong = (viewer, ids) => asSet('friendsAmong', viewer, ids, friends);
