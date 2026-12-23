/*
  Browser client for the friends part, served at /profile/friends-sdk.js. The same names as the server SDK (server/sdk/friends.js),
  every call resolving to [error, data] where error is { code, msg } (code 0: the network failed). It builds on /profile/sdk.js.

    import { requestFriend, listFriends, block } from '/profile/friends-sdk.js';

    const [error, result] = await requestFriend({ username: 'sam_42' });
    const [, friends] = await listFriends();        // cards

  Nothing here decides what you may do: every call goes to a route that checks your permissions, and a guest is told to sign in.
*/
import { request, json, enc } from '/profile/sdk.js';

const paging = ({ limit, offset } = {}) => {
  const params = new URLSearchParams();
  if(limit !== undefined) params.set('limit', limit);
  if(offset !== undefined) params.set('offset', offset);
  const text = params.toString();
  return text ? `&${text}` : '';
};

/*
  Your friends as cards. `status`: 'accepted' (default), 'incoming' (requests waiting for you) or 'outgoing' (requests you made;
  a declined one still shows here, you are never told). `limit` 1 to 100 (default 50), `offset`.
*/
export const listFriends = async ({ status = 'accepted', limit, offset } = {}) => {
  const [error, data] = await request(`/friends?status=${enc(status)}${paging({ limit, offset })}`);
  return error ? [error, null] : [null, data.people];
};

/*
  Ask someone to be your friend, by id: requestFriend('their-id'), or by their exact username: requestFriend({ username: 'sam_42' }).
  Resolves with { status: 'pending' | 'accepted', person: card } ('accepted' when they had already asked you).
  404 "That person cannot be found" for no one and for anyone who blocked you or whom you blocked, 409 already sent or already friends,
  429 too many today.
*/
export const requestFriend = target => request('/friends/requests', json('POST', typeof target === 'string' ? { userId: target } : target));

/* Answer a request someone sent you. Resolves with { status: 'accepted' | 'declined' }. A decline tells nobody. */
export const respondToFriendRequest = (userId, accept) => request(`/friends/requests/${enc(userId)}/${accept ? 'accept' : 'decline'}`, { method: 'POST' });

/* Take back a request you sent. */
export const cancelFriendRequest = userId => request(`/friends/requests/${enc(userId)}`, { method: 'DELETE' });

/* End a friendship. */
export const removeFriend = userId => request(`/friends/${enc(userId)}`, { method: 'DELETE' });

/* How you stand to a person, for buttons: { friends, request: 'sent' | 'received' | null, blocked }. 404 if you may not know them. */
export const getRelation = personId => request(`/friends/relation/${enc(personId)}`);

/* Block someone (safe to repeat): ends any friendship and request between you; they cannot find, see, ask or contact you. They are not told. */
export const block = userId => request(`/blocks/${enc(userId)}`, { method: 'PUT' });

/* Lift a block. It does not bring a friendship back. */
export const unblock = userId => request(`/blocks/${enc(userId)}`, { method: 'DELETE' });

/* The people you blocked, as cards. */
export const listBlocks = async ({ limit, offset } = {}) => {
  const [error, data] = await request(`/blocks?${paging({ limit, offset }).slice(1)}`);
  return error ? [error, null] : [null, data.people];
};
