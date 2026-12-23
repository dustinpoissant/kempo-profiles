import { getSetting } from 'kempo/server/sdk.js';

export const OWNER = 'kempo-profiles';

/*
  What a site can tune without a deploy. The declared defaults live in kempo-config.json; these are the fallbacks used when a setting
  has somehow not been created yet, so the two must agree (tests/declarations checks that they do).

  Settings are read on every use and never cached, so a change in the admin takes effect without a restart.
*/
export const DEFAULTS = {
  guest_display_names: true,
  default_visibility: 'public',
  discoverable_by_default: false,
  contact_policy_default: 'everyone',
  friends_enabled: true,
  profile_groups_enabled: true,
  username_min_length: 3,
  username_max_length: 20,
  username_change_cooldown_days: 30,
  username_hold_days: 90,
  reserved_usernames: ['admin', 'administrator', 'root', 'system', 'support', 'help', 'moderator', 'mod', 'staff', 'kempo', 'profile', 'profiles', 'u', 'api', 'me', 'you', 'guest', 'user', 'null', 'undefined'],
  display_name_max_length: 30,
  bio_max_length: 300,
  avatar_max_bytes: 204800,
  search_results_max: 20,
  search_per_minute: 30,
  search_hook_per_minute: 120,
  max_friends: 500,
  friend_requests_per_day: 30,
  profile_groups_max_owned: 10,
  profile_groups_max_joined: 50,
  profile_groups_max_members: 500,
};

export const VISIBILITIES = ['public', 'friends', 'private'];
export const CONTACT_POLICIES = ['everyone', 'friends', 'nobody'];

const read = async (name) => {
  const [, value] = await getSetting(OWNER, name, DEFAULTS[name]);
  return value;
};

export const readBoolean = async (name) => {
  const value = await read(name);
  if(typeof value === 'boolean') return value;
  if(value === 'true') return true;
  if(value === 'false') return false;
  return DEFAULTS[name];
};

export const readNumber = async (name) => {
  const value = Number(await read(name));
  return Number.isFinite(value) && value >= 0 ? value : DEFAULTS[name];
};

export const readChoice = async (name, choices) => {
  const value = await read(name);
  return choices.includes(value) ? value : DEFAULTS[name];
};

export const readList = async (name) => {
  const value = await read(name);
  const list = Array.isArray(value) ? value : (() => { try { return JSON.parse(value); } catch { return null; } })();
  return Array.isArray(list) ? list.filter(entry => typeof entry === 'string').map(entry => entry.trim().toLowerCase()).filter(Boolean) : DEFAULTS[name];
};

/*
  Everything at once, for the code that needs several. A site that sets "0" for a number gets 0, not the default.
*/
export const readConfig = async () => ({
  guestDisplayNames: await readBoolean('guest_display_names'),
  defaultVisibility: await readChoice('default_visibility', VISIBILITIES),
  discoverableByDefault: await readBoolean('discoverable_by_default'),
  contactPolicyDefault: await readChoice('contact_policy_default', CONTACT_POLICIES),
  friendsEnabled: await readBoolean('friends_enabled'),
  profileGroupsEnabled: await readBoolean('profile_groups_enabled'),
  usernameMinLength: await readNumber('username_min_length'),
  usernameMaxLength: await readNumber('username_max_length'),
  usernameChangeCooldownDays: await readNumber('username_change_cooldown_days'),
  usernameHoldDays: await readNumber('username_hold_days'),
  reservedUsernames: await readList('reserved_usernames'),
  displayNameMaxLength: await readNumber('display_name_max_length'),
  bioMaxLength: await readNumber('bio_max_length'),
  avatarMaxBytes: await readNumber('avatar_max_bytes'),
  searchResultsMax: await readNumber('search_results_max'),
  searchPerMinute: await readNumber('search_per_minute'),
  searchHookPerMinute: await readNumber('search_hook_per_minute'),
});
