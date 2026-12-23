import * as kempo from 'kempo/server/sdk.js';
import { getPeople } from '../profiles/people.js';

/*
  Invitations and requests, told to the people they are for through kempo's notification system (docs/notifications.md): a notice in the
  bell with buttons that call this extension's own routes as the person who presses them, so the routes decide again whether they may.

  Every call is guarded. A kempo without notifications, or a notification that fails to be made, never stops what the person did: the
  invitation or request exists, and the pages show it whatever the bell does. They are not a place anything is stored.

  One notification is kept for each (profile group, person), named by a `dedupeKey`, so inviting someone twice, or asking again, refreshes
  the one and does not pile up. It is closed for everyone when the invitation or request is answered, withdrawn, or the profile group goes.
*/

export const OWNER = 'kempo-profiles';

export const inviteKey = (profileGroupId, userId) => `profile-group-invite:${profileGroupId}:${userId}`;
export const requestKey = (profileGroupId, userId) => `profile-group-request:${profileGroupId}:${userId}`;

const API = '/profile/api/profile-groups';
const PAGE = '/profile/groups';

const quiet = (what, error) => console.error(`[kempo-profiles] a notification about a profile group (${what}) could not be made: ${error?.message || error?.msg || error}`);

const send = async (what, input) => {
  if(typeof kempo.createNotification !== 'function') return;
  try {
    const [error] = await kempo.createNotification({ owner: OWNER, ...input });
    if(error) quiet(what, error);
  } catch(error) {
    quiet(what, error);
  }
};

const close = async (what, dedupeKey) => {
  if(typeof kempo.markAcknowledged !== 'function') return;
  try {
    await kempo.markAcknowledged({ owner: OWNER, dedupeKey });
  } catch(error) {
    quiet(what, error);
  }
};

/* The name a person is shown by, for a sentence. Never an email: a card has none. */
const nameOf = async (personId) => {
  try {
    const [, cards] = await getPeople([personId]);
    return cards?.[0]?.displayName || 'Someone';
  } catch {
    return 'Someone';
  }
};

const clip = (text, max) => (Array.from(text).length > max ? `${Array.from(text).slice(0, max - 1).join('')}\u2026` : text);

export const tellInvited = async ({ profileGroup, userId, invitedBy }) => {
  const inviter = await nameOf(invitedBy);
  await send('invitation', {
    type: 'notice',
    subtype: 'info',
    title: clip(`Invitation to join ${profileGroup.name}`, 190),
    message: clip(`${inviter} invited you to join the profile group ${profileGroup.name}.`, 1900),
    dedupeKey: inviteKey(profileGroup.id, userId),
    userIds: [userId],
    actions: [
      { label: 'Accept', api: { method: 'POST', url: `${API}/${profileGroup.id}/invitation`, body: { accept: true } } },
      { label: 'Decline', api: { method: 'POST', url: `${API}/${profileGroup.id}/invitation`, body: { accept: false } } },
      { label: 'View', href: `${PAGE}/${profileGroup.slug}` },
    ],
  });
};

/* `managerIds` are the owner and moderators who may act on it */
export const tellRequested = async ({ profileGroup, userId, managerIds }) => {
  if(!managerIds.length) return;
  const requester = await nameOf(userId);
  await send('request', {
    type: 'notice',
    subtype: 'info',
    title: clip(`${requester} asked to join ${profileGroup.name}`, 190),
    message: clip(`${requester} asked to join the profile group ${profileGroup.name}.`, 1900),
    dedupeKey: requestKey(profileGroup.id, userId),
    userIds: managerIds,
    actions: [
      { label: 'Approve', api: { method: 'POST', url: `${API}/${profileGroup.id}/requests/${encodeURIComponent(userId)}`, body: { approve: true } } },
      { label: 'Decline', api: { method: 'POST', url: `${API}/${profileGroup.id}/requests/${encodeURIComponent(userId)}`, body: { approve: false } } },
      { label: 'View', href: `${PAGE}/${profileGroup.slug}` },
    ],
  });
};

/* The person who asked is told they are in */
export const tellApproved = async ({ profileGroup, userId }) => {
  await send('approval', {
    type: 'toast',
    subtype: 'success',
    title: clip(`You joined ${profileGroup.name}`, 190),
    message: clip(`Your request to join the profile group ${profileGroup.name} was approved.`, 1900),
    expiresAt: new Date(Date.now() + 3600000),
    userIds: [userId],
    actions: [{ label: 'Open', href: `${PAGE}/${profileGroup.slug}` }],
  });
};

export const clearInvitation = (profileGroupId, userId) => close('closing an invitation', inviteKey(profileGroupId, userId));
export const clearRequest = (profileGroupId, userId) => close('closing a request', requestKey(profileGroupId, userId));

/* Everything about a profile group that is still waiting, closed (it was deleted) */
export const clearAllFor = async (profileGroupId, rows) => {
  for(const row of rows){
    if(row.status === 'invited') await clearInvitation(profileGroupId, row.userId);
    if(row.status === 'requested') await clearRequest(profileGroupId, row.userId);
  }
};
