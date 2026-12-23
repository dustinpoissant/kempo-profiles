import { readConfig } from '../server/utils/profiles/settings.js';
import { db, findProfile, deleteProfileRow, deleteUpload, putHold, AUTOMATIC } from '../server/utils/profiles/store.js';
import { notify } from '../server/utils/profiles/hooks.js';

/*
  A user account was deleted (kempo has removed it already; a handler that fails does not undo that). Their profile and picture go,
  and the username they chose is held, so nobody can take it the next minute and pose as them. An automatic username is just a
  number and is let go at once.

  Fires `profiles:deleted` afterwards, so the rest of this extension (friends, profile groups) and others can remove what they keep
  about the person.
*/
export default async ({ id }) => {
  if(!id) return;
  const profile = await findProfile(id);
  const { usernameHoldDays } = await readConfig();

  if(profile){
    await db.transaction(async (tx) => {
      await deleteUpload(id, tx);
      await deleteProfileRow(id, tx);
      const chosen = profile.usernameLower && !(profile.usernameChangedAt === null && AUTOMATIC.test(profile.usernameLower));
      if(chosen) await putHold({ usernameLower: profile.usernameLower, releasedBy: id, days: usernameHoldDays, exec: tx });
    });
  }
  await notify('profiles:deleted', { personId: id });
};
