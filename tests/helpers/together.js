/* What the friends-with-profile-groups suite needs from the friends part and the profiles part, in one place. */
import { requestFriend, respondToFriendRequest, block } from '../../server/sdk/friends.js';
import { updateProfile, ensureProfile } from '../../server/sdk/profiles.js';

export { requestFriend, respondToFriendRequest, block };

export const setContactPolicyForTest = async (personId, contactPolicy) => {
  await ensureProfile(personId);
  const [error] = await updateProfile({ personId, contactPolicy });
  if(error) throw new Error(`could not set the contact policy: ${error.msg}`);
};
