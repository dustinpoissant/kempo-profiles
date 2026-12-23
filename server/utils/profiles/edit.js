import { isGuestId } from 'kempo/server/sdk.js';
import { readConfig, VISIBILITIES, CONTACT_POLICIES } from './settings.js';
import { sql, updateProfileRow, kempoProfile } from './store.js';
import { ensureUserProfile, ensureGuestProfile } from './ensure.js';
import { notify } from './hooks.js';
import { getOwnProfile } from './people.js';

/*
  Changing your own profile. Each field is checked here, so every way in (the page, the SDK, another extension) has the same rules.
  A field left out (undefined) is not touched; null puts it back to "whatever the site decides" (the display name goes back to the
  account's, the bio is emptied).
*/

const FORBIDDEN_CHARACTERS = /\p{C}/u;

export const cleanDisplayName = (value, max) => {
  if(value === null || value === '') return [null, null];
  if(typeof value !== 'string') return [{ code: 400, msg: 'A display name must be text' }, null];
  const name = value.replace(/\s+/g, ' ').trim();
  if(!name) return [null, null];
  if(FORBIDDEN_CHARACTERS.test(name)) return [{ code: 400, msg: 'A display name cannot contain control characters' }, null];
  if(Array.from(name).length > max) return [{ code: 400, msg: `A display name can be at most ${max} characters` }, null];
  return [null, name];
};

export const cleanBio = (value, max) => {
  if(value === null || value === '') return [null, null];
  if(typeof value !== 'string') return [{ code: 400, msg: 'A bio must be text' }, null];
  const bio = value.replace(/\r\n?/g, '\n').trim();
  if(!bio) return [null, null];
  if(FORBIDDEN_CHARACTERS.test(bio.replace(/\n/g, ' '))) return [{ code: 400, msg: 'A bio cannot contain control characters' }, null];
  if(Array.from(bio).length > max) return [{ code: 400, msg: `A bio can be at most ${max} characters` }, null];
  return [null, bio];
};

const choice = (value, allowed, what) => {
  if(value === null) return [null, null];
  if(!allowed.includes(value)) return [{ code: 400, msg: `${what} must be one of: ${allowed.join(', ')}` }, null];
  return [null, value];
};

export const updateProfile = async ({ personId, guestSessionId, displayName, bio, visibility, discoverable, contactPolicy } = {}) => {
  if(typeof personId !== 'string' || !personId) return [{ code: 400, msg: 'A person is required' }, null];

  const config = await readConfig();
  const changes = {};
  const changed = [];

  const [nameError, name] = displayName === undefined ? [null, undefined] : cleanDisplayName(displayName, config.displayNameMaxLength);
  if(nameError) return [nameError, null];
  if(name !== undefined){
    changes.displayName = name;
    changed.push('displayName');
  }

  if(isGuestId(personId)){
    if([bio, visibility, discoverable, contactPolicy].some(value => value !== undefined)) return [{ code: 403, msg: 'Guests can only choose a display name. Sign in for the rest' }, null];
    if(name === undefined) return [{ code: 400, msg: 'Nothing to change' }, null];
    if(!config.guestDisplayNames) return [{ code: 403, msg: 'Guests cannot choose a display name on this site. Sign in first' }, null];

    const [error] = await ensureGuestProfile({ personId, guestSessionId });
    if(error) return [error, null];
    await updateProfileRow(personId, changes);
    await notify('profiles:updated', { personId, changed });
    return getOwnProfile({ personId, guestSessionId });
  }

  if(bio !== undefined){
    const [error, clean] = cleanBio(bio, config.bioMaxLength);
    if(error) return [error, null];
    changes.bio = clean;
    changed.push('bio');
  }
  if(visibility !== undefined){
    const [error, clean] = choice(visibility, VISIBILITIES, 'Visibility');
    if(error) return [error, null];
    changes.visibility = clean;
    changed.push('visibility');
  }
  if(discoverable !== undefined){
    if(discoverable !== null && typeof discoverable !== 'boolean') return [{ code: 400, msg: 'Discoverable must be true or false' }, null];
    changes.discoverable = discoverable;
    changed.push('discoverable');
  }
  if(contactPolicy !== undefined){
    const [error, clean] = choice(contactPolicy, CONTACT_POLICIES, 'Contact policy');
    if(error) return [error, null];
    changes.contactPolicy = clean;
    changed.push('contactPolicy');
  }
  if(!changed.length) return [{ code: 400, msg: 'Nothing to change' }, null];

  const [error] = await ensureUserProfile(personId);
  if(error) return [error, null];

  // The generated picture is drawn from the name, so a new name is a new picture
  if(changes.displayName !== undefined) changes.avatarVersion = sql`${kempoProfile.avatarVersion} + 1`;
  await updateProfileRow(personId, changes);
  await notify('profiles:updated', { personId, changed });
  return getOwnProfile({ personId });
};
