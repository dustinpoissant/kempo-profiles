import { isGuestId } from 'kempo/server/sdk.js';

/*
  How a person is drawn: the identity card. Pure functions over rows, so the same rules run for a list of ten thousand people without
  a query each. Nothing here reads the database.
*/

export const guestDefaultName = id => `Guest ${String(id).slice(-4).toUpperCase()}`;

export const avatarUrlOf = (id, version = 0) => `/profile/api/avatars/${encodeURIComponent(id)}${version ? `?v=${version}` : ''}`;

/* Where a placeholder (an unknown person, or one who must not be shown) gets its picture: nobody's, the plain generated one. */
export const PLACEHOLDER_AVATAR = '/profile/api/avatars/someone';

export const profileUrlOf = username => `/profile/u/${encodeURIComponent(username)}`;

/*
  What someone is called: their own display name, else the account's name, else for a guest "Guest" and four characters of their id so
  two guests are never alike. A guest's own name is shown only while the site lets guests have one.
*/
export const displayNameOf = ({ id, row, accountName, guestDisplayNames }) => {
  if(isGuestId(id)){
    return guestDisplayNames && row?.displayName ? row.displayName : guestDefaultName(id);
  }
  return row?.displayName || accountName || 'Someone';
};

export const placeholderCard = id => ({
  id,
  kind: isGuestId(id) ? 'guest' : 'user',
  username: null,
  displayName: 'Someone',
  avatarUrl: PLACEHOLDER_AVATAR,
  profileUrl: null,
});

/*
  `canOpen` is whether the person asking may open this person's profile page; it is decided by the caller, who knows who is asking.
*/
export const cardOf = ({ id, row, accountName, guestDisplayNames, canOpen }) => {
  const guest = isGuestId(id);
  return {
    id,
    kind: guest ? 'guest' : 'user',
    username: guest ? null : row?.username || null,
    displayName: displayNameOf({ id, row, accountName, guestDisplayNames }),
    avatarUrl: avatarUrlOf(id, row?.avatarVersion || 0),
    profileUrl: !guest && row?.username && canOpen ? profileUrlOf(row.username) : null,
  };
};
