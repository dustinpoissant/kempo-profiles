/*
  Browser client, served at /profile/sdk.js.

  Mirrors the server SDK's names so a call reads the same on either side, and returns the same [error, data] tuples the rest of kempo
  uses. The friends part and the profile groups part add to it through files of their own (/profile/friends-sdk.js and
  /profile/profile-groups-sdk.js) and import `request`, `json` and `enc` from here.

    import { whoAmI, getPeople, getPerson, updateProfile } from '/profile/sdk.js';

    const [error, me] = await whoAmI();
    const [, person] = await getPerson(someId);   // one card, fetched together with the other cards asked for in the same moment
*/

export const BASE = '/profile/api';

export const request = async (path, options = {}) => {
  try {
    const response = await fetch(`${BASE}${path}`, { credentials: 'same-origin', ...options });
    const data = await response.json().catch(() => ({}));
    if(!response.ok) return [{ code: response.status, msg: data.error || response.statusText }, null];
    return [null, data];
  } catch(error) {
    return [{ code: 0, msg: error.message }, null];
  }
};

export const json = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {}),
});

export const enc = encodeURIComponent;

/*
  Who this is: { signedIn, guest, card, profile?, abilities, settings }. Always answered, even for someone with no login and no guest.
  `abilities` is what they may do (draw a button or not); every button still calls a route that decides again.
*/
export const whoAmI = () => request('/me');

/* Change your own profile. Send only what changes: { displayName, bio, visibility, discoverable, contactPolicy }. null resets one. Resolves with your profile. */
export const updateProfile = changes => request('/me', json('PATCH', changes));

/* Choose or change your username. Resolves with your profile. 409 taken or held, 429 changed too recently, 400 breaks a rule. */
export const setUsername = username => request('/me/username', json('PUT', { username }));

/* Is this username acceptable and free for me: { available, reason, username }. Changes nothing, so it can run as you type. */
export const checkUsername = username => request('/me/username/check', json('POST', { username }));

/*
  Set your picture. `image` is a Blob or File (already cropped square and small: use <k-image-crop>), or base64 text. Resolves with your profile.
*/
export const setAvatar = async (image, provider = 'upload') => {
  const data = typeof image === 'string' ? image : await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(image);
  }).catch(() => null);
  if(data === null) return [{ code: 400, msg: 'That picture could not be read' }, null];
  return request('/me/avatar', json('PUT', { provider, data }));
};

/* Choose a picture from another extension's avatar provider (its id is <extension>:<name>); `data` is whatever that provider asked for. */
export const chooseAvatar = (provider, data) => request('/me/avatar', json('PUT', { provider, data }));

/* Back to the generated picture. */
export const clearAvatar = () => request('/me/avatar', { method: 'DELETE' });

/* The ways a picture can be made: [{ id, label, builtIn }] */
export const listAvatarProviders = async () => {
  const [error, data] = await request('/avatar-providers');
  return error ? [error, null] : [null, data.providers];
};

/* The address of anybody's picture. Always an image, even for someone who has none. */
export const avatarUrl = id => `${BASE}/avatars/${enc(id)}`;

/*
  People. A card is { id, kind, username, displayName, avatarUrl, profileUrl }, all a screen needs to draw someone.
*/
export const getPeople = async (ids) => {
  if(!ids.length) return [null, []];
  const [error, data] = await request(`/people?ids=${ids.map(enc).join(',')}`);
  return error ? [error, null] : [null, data.people];
};

/*
  One card, by id. Every call in the same moment is sent as a single request and an answer is remembered for the page's life, so a list
  with fifty <k-profile-card>s asks once. `forgetPerson` drops what is remembered (after the person changes their own profile).
*/
const remembered = new Map();
let waiting = null;

export const forgetPerson = (id) => { if(id) remembered.delete(id); else remembered.clear(); };

export const getPerson = (id) => {
  if(!id) return Promise.resolve([{ code: 400, msg: 'A person is required' }, null]);
  if(remembered.has(id)) return remembered.get(id);

  if(!waiting){
    waiting = { ids: new Set(), timer: setTimeout(() => {
      const batch = waiting;
      waiting = null;
      const ids = [...batch.ids];
      for(let start = 0; start < ids.length; start += 100){
        const chunk = ids.slice(start, start + 100);
        getPeople(chunk).then(([error, people]) => {
          for(const [index, chunkId] of chunk.entries()){
            batch.settle.get(chunkId).forEach(resolve => resolve(error ? [error, null] : [null, people[index]]));
            if(error) remembered.delete(chunkId);
          }
        });
      }
    }, 10), settle: new Map() };
  }

  const answer = new Promise((resolve) => {
    waiting.ids.add(id);
    if(!waiting.settle.has(id)) waiting.settle.set(id, []);
    waiting.settle.get(id).push(resolve);
  });
  remembered.set(id, answer);
  return answer;
};

/* Someone's profile page data, as you may see it: resolves with { ...card, bio, visibility, discoverable, contactPolicy, friendCount?, you }. 404 if you may not see it. */
export const getProfile = async (personId) => {
  const [error, data] = await request(`/profiles/${enc(personId)}`);
  return error ? [error, null] : [null, data.profile];
};

/* One person by exact username (a leading @ is fine). Resolves with a card. */
export const findByUsername = async (username) => {
  const [error, data] = await request(`/people/by-username/${enc(username)}`);
  return error ? [error, null] : [null, data.person];
};

/* People who chose to be found, by the start of their username or display name. Limited per minute. Resolves with cards. */
export const searchPeople = async (query) => {
  const [error, data] = await request(`/people/search?q=${enc(query)}`);
  return error ? [error, null] : [null, data.people];
};

/*
  Administrators (admin:view, admin:profiles:edit)
*/
export const adminListProfiles = ({ query = '', limit, offset } = {}) => {
  const params = new URLSearchParams();
  if(query) params.set('q', query);
  if(limit) params.set('limit', limit);
  if(offset) params.set('offset', offset);
  return request(`/admin/profiles?${params}`);
};
export const adminUpdateProfile = (personId, changes) => request(`/admin/profiles/${enc(personId)}`, json('PATCH', changes));
export const adminReleaseUsername = username => request('/admin/usernames/release', json('POST', { username }));
