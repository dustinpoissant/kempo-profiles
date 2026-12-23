/*
  A person's profile was removed (their account was deleted: see user-deleted.js). The friends part and the profile groups part keep
  rows about people too, and kempo-config.json can name only one file for an event, so this one file tells each part: if its SDK
  exports `onPersonDeleted(personId)`, it is called. A part that is not built yet exports nothing and is skipped, and one that fails
  does not stop the others.
*/
const PARTS = ['../server/sdk/friends.js', '../server/sdk/profile-groups.js'];

export default async ({ personId }) => {
  if(!personId) return;
  for(const part of PARTS){
    try {
      const { onPersonDeleted } = await import(part);
      if(typeof onPersonDeleted === 'function') await onPersonDeleted(personId);
    } catch(error) {
      console.error(`[kempo-profiles] cleaning up after a deleted person failed in ${part}: ${error?.message || error}`);
    }
  }
};
