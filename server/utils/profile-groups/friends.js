import * as relations from '../profiles/relations.js';

/*
  The seam to the friends part of this extension. Profile groups work with no friends at all: this file asks server/sdk/friends.js
  for `canContact` and `listFriends` when it exports them, and answers "yes" and "not available" when it does not. It is a dynamic
  import, never a static one, so neither part has to load the other (a test stands in for it with `useFriends`).

  Blocks are asked through the profiles part's own seam (`relations.blocked`), which reads the same friends SDK.
*/

let override = null;

export const useFriends = (provider) => { override = provider || null; };

const provider = async () => {
  if(override) return override;
  try {
    return await import('../../sdk/friends.js');
  } catch {
    return {};
  }
};

/* Is the friends part there, so the screen may offer "invite a friend"? */
export const friendsAvailable = async () => typeof (await provider()).listFriends === 'function';

/*
  May `from` invite `to` to a profile group: not if either has blocked the other, and not if `canContact` (kind `profile-group-invite`)
  says no, which covers the person's own contact policy and anything a site added to the profiles:before_contact guard. If the friends
  part fails to answer (it is switched off, say), the answer is the block check alone.
*/
export const mayInvite = async ({ from, to }) => {
  if(await relations.blocked(from, to)) return false;
  const { canContact } = await provider();
  if(typeof canContact !== 'function') return true;
  const [error, answer] = await canContact({ from, to, kind: 'profile-group-invite' });
  if(error) return true;
  return answer?.allowed === true;
};

/*
  A person's accepted friends as cards, or null when there is no friends part. The friends part answers a list of cards; a
  `{ friends }` or `{ people }` wrapper is accepted too.
*/
export const friendsOf = async ({ userId, limit = 100, offset = 0 }) => {
  const { listFriends } = await provider();
  if(typeof listFriends !== 'function') return null;

  // The friends part answers at most this many in one call (it refuses a bigger page), so a long list is read a page at a time
  const PAGE = 100;
  const cards = [];
  for(let skip = offset; cards.length < limit; skip += PAGE){
    const wanted = Math.min(PAGE, limit - cards.length);
    const [error, data] = await listFriends({ userId, status: 'accepted', limit: wanted, offset: skip });
    if(error) return null;
    const list = Array.isArray(data) ? data : (data?.friends || data?.people || []);
    cards.push(...list.filter(card => card && typeof card.id === 'string'));
    if(list.length < wanted) break;
  }
  return cards;
};
