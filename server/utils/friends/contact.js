import { isGuestId } from 'kempo/server/sdk.js';
import { readChoice, CONTACT_POLICIES } from '../profiles/settings.js';
import { findProfile, userExists } from '../profiles/store.js';
import { guard } from '../profiles/hooks.js';
import { blockedEitherWay, findFriendship } from './store.js';

/*
  May `from` reach `to` for this `kind` of thing ('message', 'game', 'friend-request', 'profile-group-invite', or a word of the caller's own)?

  The order, which the answer's `reason` reports:
    1. a guest is reachable only where the site's default policy is "everyone" (a guest has no profile to choose otherwise)  -> 'guest'
    2. a block, either way                                                                                                    -> 'blocked'
    3. the person's own contact policy (or the site's): everyone, friends (an accepted friend), nobody                           -> 'policy'
    4. the `profiles:before_contact` guard hook, where another extension may refuse                                           -> 'vetoed'

  A friend request is the one kind the policy does not apply to: a person who takes contact from friends only could otherwise never
  be asked to be one. Blocks and the guard hook still do.

  A caller that does not want to know why (most) reads `allowed`. `reason` is for the caller's own message to its own user: tell them
  "that person cannot be reached", never "you are blocked".
*/

const MAX_KIND = 60;

export const FRIEND_REQUEST = 'friend-request';

export const canContact = async ({ from, to, kind } = {}) => {
  if(typeof from !== 'string' || !from || typeof to !== 'string' || !to) return [{ code: 400, msg: 'from and to are required' }, null];
  if(typeof kind !== 'string' || !kind.trim() || kind.length > MAX_KIND) return [{ code: 400, msg: 'kind is required: a short word such as "message" or "game"' }, null];
  if(from === to) return [{ code: 400, msg: 'A person cannot contact themselves' }, null];

  const fromGuest = isGuestId(from);
  const toGuest = isGuestId(to);
  if(!fromGuest && !await userExists(from)) return [{ code: 404, msg: 'That person cannot be found' }, null];
  if(!toGuest && !await userExists(to)) return [{ code: 404, msg: 'That person cannot be found' }, null];

  const defaultPolicy = await readChoice('contact_policy_default', CONTACT_POLICIES);

  if(toGuest){
    if(defaultPolicy !== 'everyone' || kind === FRIEND_REQUEST) return [null, { allowed: false, reason: 'guest' }];
  } else {
    if(!fromGuest && await blockedEitherWay(from, to)) return [null, { allowed: false, reason: 'blocked' }];

    if(kind === FRIEND_REQUEST && fromGuest) return [null, { allowed: false, reason: 'guest' }];

    if(kind !== FRIEND_REQUEST){
      const profile = await findProfile(to);
      const policy = CONTACT_POLICIES.includes(profile?.contactPolicy) ? profile.contactPolicy : defaultPolicy;
      if(policy === 'nobody') return [null, { allowed: false, reason: 'policy' }];
      if(policy === 'friends' && (fromGuest || (await findFriendship(from, to))?.status !== 'accepted')) return [null, { allowed: false, reason: 'policy' }];
    }
  }

  const refusal = await guard('profiles:before_contact', { from, to, kind });
  if(refusal) return [null, { allowed: false, reason: 'vetoed', message: refusal.msg }];

  return [null, { allowed: true }];
};
