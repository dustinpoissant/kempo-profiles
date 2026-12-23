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
