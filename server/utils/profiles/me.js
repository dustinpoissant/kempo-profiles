import { readConfig } from './settings.js';
import { hasPermission } from './gate.js';
import { getOwnProfile } from './people.js';

/*
  Who the page is: what `GET /profile/api/me` answers. Never an error for "nobody", never a token, never an email. A page asks this
  once and decides what to draw from `abilities` and `settings`; every button it draws still calls a route that decides again, so an
  ability that is wrong is a wrong label and never a hole.
*/

const ABILITIES = {
  viewProfiles: 'profile:view',
  editProfile: 'profile:edit',
  setUsername: 'username:set',
  searchPeople: 'people:search',
  requestFriends: 'friends:request',
  manageFriends: 'friends:manage',
  manageBlocks: 'blocks:manage',
  viewProfileGroups: 'profile-groups:view',
  joinProfileGroups: 'profile-groups:join',
  createProfileGroups: 'profile-groups:create',
  administerProfiles: 'admin:profiles:edit',
};

export const publicSettings = async () => {
  const config = await readConfig();
  return {
    guestDisplayNames: config.guestDisplayNames,
    friendsEnabled: config.friendsEnabled,
    profileGroupsEnabled: config.profileGroupsEnabled,
    usernameRules: {
      minLength: config.usernameMinLength,
      maxLength: config.usernameMaxLength,
      changeCooldownDays: config.usernameChangeCooldownDays,
    },
    displayNameMaxLength: config.displayNameMaxLength,
    bioMaxLength: config.bioMaxLength,
    avatarMaxBytes: config.avatarMaxBytes,
    defaultVisibility: config.defaultVisibility,
  };
};

export const buildMe = async (session) => {
  const settings = await publicSettings();
  const abilities = Object.fromEntries(Object.keys(ABILITIES).map(name => [name, false]));
  abilities.setDisplayName = false;

  if(!session) return { signedIn: false, guest: false, card: null, abilities, settings };

  const guest = session.user.guest;
  for(const [name, permission] of Object.entries(ABILITIES)) abilities[name] = await hasPermission(session, permission);
  abilities.setDisplayName = guest ? settings.guestDisplayNames && !session.restricted : abilities.editProfile;

  const [error, profile] = await getOwnProfile({ personId: session.user.id, guestSessionId: session.guestSessionId, restricted: session.restricted });
  if(error) return { signedIn: !guest, guest, card: null, abilities, settings };

  const { id, kind, username, displayName, avatarUrl, profileUrl } = profile;
  return { signedIn: !guest, guest, card: { id, kind, username, displayName, avatarUrl, profileUrl }, profile, abilities, settings };
};
