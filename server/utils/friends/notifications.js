import { and, eq, like } from 'drizzle-orm';
import * as kempo from 'kempo/server/sdk.js';
import { OWNER } from '../profiles/settings.js';
import { getPeople } from '../profiles/people.js';

/*
  Telling people about friend requests, with kempo's notification system. Every call is guarded twice: a kempo without notifications
  (the functions are not there) still works, and a failure to raise one is logged and never fails the friend request that caused it.

  A request to someone is one notification to them, keyed by (sender, recipient), so a request sent again re-opens the same one
  instead of piling up. Its buttons call this extension's own routes, as the person who presses them: Accept and Decline are
  POST /profile/api/friends/requests/<sender>/accept and /decline. When the request is answered or cancelled by any other way (the
  friends page, a block) the notification is removed, so a button never points at a request that is gone.
*/

const BASE = '/profile/api/friends/requests';

export const requestKey = (from, to) => `friend-request:${from}:${to}`;
export const acceptedKey = (from, to) => `friend-accepted:${from}:${to}`;

/* The notification functions to use. Tests swap them, to prove a site without notifications, or with a broken one, still has friends. */
let api = kempo;
export const useNotifications = (replacement) => { api = replacement || kempo; };

const available = () => typeof api.createNotification === 'function';

const nameOf = async (id, viewer) => {
  const [, [card]] = await getPeople([id], { viewer });
  return card || null;
};

const attempt = async (what, work) => {
  if(!available()) return;
  try {
    await work();
  } catch(error) {
    console.error(`[kempo-profiles] could not ${what}: ${error?.message || error}`);
  }
};

/* "<name> wants to be your friend", with Accept and Decline (and a link to their profile when the recipient may open it) */
export const raiseRequest = ({ from, to }) => attempt('raise a friend request notification', async () => {
  const card = await nameOf(from, to);
  const actions = [
    { label: 'Accept', api: { method: 'POST', url: `${BASE}/${encodeURIComponent(from)}/accept` } },
    { label: 'Decline', api: { method: 'POST', url: `${BASE}/${encodeURIComponent(from)}/decline` } },
  ];
  if(card?.profileUrl) actions.push({ label: 'View profile', href: card.profileUrl });

  const [error] = await api.createNotification({
    owner: OWNER,
    type: 'notice',
    subtype: 'info',
    title: 'Friend request',
    message: `${card?.displayName || 'Someone'} wants to be your friend.`,
    dedupeKey: requestKey(from, to),
    actions,
    userIds: [to],
  });
  if(error) throw new Error(error.msg);
});

/* Tells the one who asked that they were accepted */
export const raiseAccepted = ({ from, to }) => attempt('raise a friend request accepted notification', async () => {
  const card = await nameOf(to, from);
  const [error] = await api.createNotification({
    owner: OWNER,
    type: 'notice',
    subtype: 'success',
    title: 'Friend request accepted',
    message: `${card?.displayName || 'Someone'} accepted your friend request.`,
    dedupeKey: acceptedKey(from, to),
    actions: [{ label: 'See my friends', href: '/profile/friends/' }],
    expiresAt: new Date(Date.now() + 14 * 86400000),
    userIds: [from],
  });
  if(error) throw new Error(error.msg);
});

/* Finds the notification by its key and closes it for this person: acknowledged, and dismissed so it leaves their list. */
const close = async ({ dedupeKey, userId }) => {
  const [row] = await kempo.db.select({ id: kempo.schema.notification.id }).from(kempo.schema.notification)
    .where(and(eq(kempo.schema.notification.owner, OWNER), eq(kempo.schema.notification.dedupeKey, dedupeKey))).limit(1);
  if(!row) return;
  await api.markAcknowledged({ notificationId: row.id, userId });
  await api.deleteNotification({ notificationId: row.id, userId });
};

/* The request from `from` to `to` is over (answered, cancelled, or a block): `to` no longer has it. */
export const clearRequest = ({ from, to }) => attempt('clear a friend request notification', () => close({ dedupeKey: requestKey(from, to), userId: to }));

/* Everything this person raised for others, and the ones raised for them: an account that is gone leaves no buttons behind. */
export const clearAllOf = userId => attempt('clear a deleted account\'s notifications', async () => {
  for(const pattern of [`friend-request:${userId}:%`, `friend-accepted:${userId}:%`]){
    const rows = await kempo.db.select({ id: kempo.schema.notification.id }).from(kempo.schema.notification)
      .where(and(eq(kempo.schema.notification.owner, OWNER), like(kempo.schema.notification.dedupeKey, pattern)));
    for(const { id } of rows) await api.deleteNotification({ notificationId: id, everyone: true });
  }
});
