/*
  The profiles part of the server SDK. See PLAN.md for the contract and docs/profiles.md for each function.

  Every function returns [error, data]. An error is { code, msg } with the status an HTTP route would answer: 400 bad input, 403 not
  allowed, 404 not found (also for what the caller may not know exists), 409 conflict, 413 too large, 429 limits.

  These are the data operations. Whether a person may do a thing at all (profile:edit to change their profile, username:set to change
  their username) is checked by the HTTP routes, which is the one place a person acts for themselves; code calling these directly has
  decided it is allowed. The exceptions are the ones where *who is asking* changes the answer: reading a profile or searching takes a
  `viewer` and checks what they may see, and the admin functions take an `actor` and check their permission.
*/
import { ensureProfileSafe, getPeople, getProfile, getOwnProfile, findByUsername, searchPeople } from '../utils/profiles/people.js';
import { updateProfile } from '../utils/profiles/edit.js';
import { setUsername, validateUsername, checkUsername } from '../utils/profiles/usernames.js';
import { setAvatar, clearAvatar, listAvatarProviders } from '../utils/profiles/avatars.js';
import { adminListProfiles, adminUpdateProfile, releaseUsername } from '../utils/profiles/admin.js';

export const ensureProfile = ensureProfileSafe;

export {
  getPeople, getProfile, getOwnProfile, findByUsername, searchPeople,
  updateProfile, setUsername, validateUsername, checkUsername,
  setAvatar, clearAvatar, listAvatarProviders,
  adminListProfiles, adminUpdateProfile, releaseUsername,
};
