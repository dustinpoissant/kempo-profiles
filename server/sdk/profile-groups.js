/*
  The profile groups part of the server SDK. See PLAN.md for the contract and docs/profile-groups.md for each function.

  A PROFILE group is a community of people (a page, members, roles, join rules). It is not one of kempo's user groups, which hold
  permissions: nothing here touches those.

  Every function returns [error, data]. An error is { code, msg } with the status an HTTP route would answer: 400 bad input, 403 not
  allowed, 404 not found (also for a secret profile group the caller may not know exists), 409 conflict, 429 limits.

  Every function that changes or reads on behalf of someone takes that person's id as `actor` (or `viewer`) and checks BOTH the site
  permission (kempo-profiles:profile-groups:*) AND the role they have in the profile group; `profile-groups:admin` overrides the role.
  A guest is always refused: profile groups are for signed-in people. Code that has already decided may use the three functions
  at the end, which take no person and check nothing.
*/
import {
  createProfileGroup, getProfileGroup, listProfileGroups, listMyProfileGroups, updateProfileGroup, deleteProfileGroup, transferProfileGroup,
  adminListProfileGroups, adminDeleteProfileGroup, resolveProfileGroup,
} from '../utils/profile-groups/lifecycle.js';
import {
  joinProfileGroup, requestToJoinProfileGroup, inviteToProfileGroup, respondToProfileGroupInvite, respondToProfileGroupRequest,
  removeFromProfileGroup, banFromProfileGroup, unbanFromProfileGroup, setProfileGroupRole, leaveProfileGroup, listProfileGroupMembers,
  listInvitableFriends, isProfileGroupMember, getProfileGroupRole,
} from '../utils/profile-groups/membership.js';
import { onPersonDeleted } from '../utils/profile-groups/cleanup.js';
import { validateSlug, slugFromName } from '../utils/profile-groups/rules.js';

export {
  createProfileGroup, getProfileGroup, listProfileGroups, listMyProfileGroups, updateProfileGroup, deleteProfileGroup, transferProfileGroup,
  joinProfileGroup, requestToJoinProfileGroup, inviteToProfileGroup, respondToProfileGroupInvite, respondToProfileGroupRequest,
  removeFromProfileGroup, banFromProfileGroup, unbanFromProfileGroup, setProfileGroupRole, leaveProfileGroup, listProfileGroupMembers,
  listInvitableFriends, isProfileGroupMember, getProfileGroupRole,
  adminListProfileGroups, adminDeleteProfileGroup, resolveProfileGroup, onPersonDeleted,
};

/* A form can check an address as you type: [error, address]. Format and reserved words only; whether it is free is asked on saving. */
export const validateProfileGroupSlug = slug => validateSlug(slug);
/* The address a name would make, before it is made unique */
export const profileGroupSlugFromName = name => slugFromName(name);
