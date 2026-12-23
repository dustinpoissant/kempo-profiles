/*
  Browser client for profile groups, served at /profile/profile-groups-sdk.js. It adds to /profile/sdk.js (the profiles part, which it
  imports the plumbing from) and mirrors the server SDK's names, every call resolving to [error, data] with `error` as { code, msg }
  (code 0 means the network failed).

  A PROFILE group is a community of people. It is not one of kempo's user groups, which hold permissions.

    import { listMyProfileGroups, joinProfileGroup } from '/profile/profile-groups-sdk.js';

    const [error, profileGroups] = await listMyProfileGroups();
    const [joinError, profileGroup] = await joinProfileGroup(profileGroups[0].id);

  Anywhere a profile group is named it is its `id` or its address (`slug`). Every button calls a route that decides again.
*/
import { request, json, enc, BASE } from '/profile/sdk.js';

const GROUPS = '/profile-groups';

const pick = (name, [error, data]) => (error ? [error, null] : [null, data[name]]);

/* Profile groups to discover: { profileGroups, total, limit, offset }. Secret ones appear only to their members. */
export const listProfileGroups = ({ query = '', limit, offset } = {}) => {
  const params = new URLSearchParams();
  if(query) params.set('q', query);
  if(limit) params.set('limit', limit);
  if(offset) params.set('offset', offset);
  return request(`${GROUPS}?${params}`);
};

/* The profile groups you are in, have an invitation to, or have asked to join. Each has `you: { status, role }`. */
export const listMyProfileGroups = async () => pick('profileGroups', await request(`${GROUPS}/mine`));

/* One profile group by id or address. `current` is false when the address was an old one: go to `slug`. */
export const getProfileGroup = async ref => pick('profileGroup', await request(`${GROUPS}/${enc(ref)}`));

/* { name, description, visibility: 'public'|'private'|'secret', joinPolicy: 'open'|'request'|'invite', slug? } */
export const createProfileGroup = async fields => pick('profileGroup', await request(GROUPS, json('POST', fields)));

/* Any of { name, description, slug, visibility, joinPolicy } */
export const updateProfileGroup = async (ref, changes) => pick('profileGroup', await request(`${GROUPS}/${enc(ref)}`, json('PATCH', changes)));

export const deleteProfileGroup = ref => request(`${GROUPS}/${enc(ref)}`, { method: 'DELETE' });

export const transferProfileGroup = async (ref, userId) => pick('profileGroup', await request(`${GROUPS}/${enc(ref)}/transfer`, json('POST', { userId })));

export const joinProfileGroup = async ref => pick('profileGroup', await request(`${GROUPS}/${enc(ref)}/join`, json('POST')));

export const requestToJoinProfileGroup = async ref => pick('profileGroup', await request(`${GROUPS}/${enc(ref)}/request`, json('POST')));

export const leaveProfileGroup = ref => request(`${GROUPS}/${enc(ref)}/leave`, json('POST'));

/* Invite by { userId } or exact { username } */
export const inviteToProfileGroup = (ref, who) => request(`${GROUPS}/${enc(ref)}/invite`, json('POST', who));

/* Answer your invitation. Accepting resolves with the profile group, declining with { declined: true }. */
export const respondToProfileGroupInvite = async (ref, accept) => {
  const [error, data] = await request(`${GROUPS}/${enc(ref)}/invitation`, json('POST', { accept }));
  return error ? [error, null] : [null, accept ? data.profileGroup : data];
};

/* Approve or turn down someone's request to join */
export const respondToProfileGroupRequest = (ref, userId, approve) => request(`${GROUPS}/${enc(ref)}/requests/${enc(userId)}`, json('POST', { approve }));

/* { members: [{ userId, person, role, status, joinedAt }], total }. `status` is member (default), invited, requested or banned. */
export const listProfileGroupMembers = (ref, { status = 'member', limit, offset } = {}) => {
  const params = new URLSearchParams({ status });
  if(limit) params.set('limit', limit);
  if(offset) params.set('offset', offset);
  return request(`${GROUPS}/${enc(ref)}/members?${params}`);
};

/* Your friends who could be invited: { available, people }. `available` is false when the friends part is not installed. */
export const listInvitableFriends = (ref, { limit } = {}) => request(`${GROUPS}/${enc(ref)}/invitable-friends${limit ? `?limit=${limit}` : ''}`);

export const removeFromProfileGroup = (ref, userId) => request(`${GROUPS}/${enc(ref)}/members/${enc(userId)}`, { method: 'DELETE' });

export const banFromProfileGroup = (ref, userId) => request(`${GROUPS}/${enc(ref)}/members/${enc(userId)}/ban`, json('POST'));

export const unbanFromProfileGroup = (ref, userId) => request(`${GROUPS}/${enc(ref)}/members/${enc(userId)}/ban`, { method: 'DELETE' });

/* role is 'moderator' or 'member' */
export const setProfileGroupRole = (ref, userId, role) => request(`${GROUPS}/${enc(ref)}/members/${enc(userId)}/role`, json('PUT', { role }));

/* The address of a profile group's page */
export const profileGroupUrl = slug => `/profile/groups/${enc(slug)}`;

/*
  Administrators (admin:view to list, profile-groups:admin to delete)
*/
export const adminListProfileGroups = ({ query = '', limit, offset } = {}) => {
  const params = new URLSearchParams();
  if(query) params.set('q', query);
  if(limit) params.set('limit', limit);
  if(offset) params.set('offset', offset);
  return request(`${GROUPS}/admin?${params}`);
};
export const adminDeleteProfileGroup = ref => request(`${GROUPS}/admin/${enc(ref)}`, { method: 'DELETE' });

export { BASE };
