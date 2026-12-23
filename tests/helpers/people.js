import { makeUser, ok } from './harness.js';
import { ensureProfile, setUsername, updateProfile } from '../../server/sdk/profiles.js';

/*
  People for the search suites, on top of the harness (which they only read).

    person(label, options)  a signed-in user with a profile: { username, displayName, discoverable (default true), visibility, name }
*/

export const person = async (label, { username, displayName, discoverable = true, visibility, name } = {}) => {
  const user = await makeUser(label, name ? { name } : {});
  ok(await ensureProfile(user.id), `profile for ${label}`);
  if(username) ok(await setUsername({ personId: user.id, username }), `username for ${label}`);
  const changes = { personId: user.id };
  if(displayName !== undefined) changes.displayName = displayName;
  if(discoverable !== undefined) changes.discoverable = discoverable;
  if(visibility !== undefined) changes.visibility = visibility;
  if(Object.keys(changes).length > 1) ok(await updateProfile(changes), `profile choices for ${label}`);
  return { ...user, username, displayName };
};
