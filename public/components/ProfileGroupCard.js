import ShadowComponent from '/kempo-ui/components/ShadowComponent.js';
import { html } from '/kempo-ui/lit-all.min.js';
import '/kempo-ui/components/Icon.js';

/*
  A profile group on a line: its name (a link to its page), what it is (public, private or secret; how people join; how many are in
  it), and its description. A PROFILE group is a community of people; it is not one of kempo's user groups, which hold permissions.

    <k-profile-group-card .profileGroup=${profileGroup}><button slot="actions">Join</button></k-profile-group-card>

  Give it the profile group the API returned in `.profileGroup`. Slot `actions` (at the end of the line) is for the buttons that belong
  to this profile group; the default slot goes under the description. It never changes anything itself.
*/

export const JOINING = {
  open: 'Anyone can join',
  request: 'People ask to join',
  invite: 'By invitation only',
};

export const VISIBILITY = {
  public: 'Public',
  private: 'Private',
  secret: 'Secret',
};

export default class ProfileGroupCard extends ShadowComponent {
  static properties = {
    profileGroup: { type: Object },
  };

  constructor(){
    super();
    this.profileGroup = null;
  }

  render(){
    const profileGroup = this.profileGroup;
    if(!profileGroup) return html``;
    const members = `${profileGroup.memberCount} ${profileGroup.memberCount === 1 ? 'member' : 'members'}`;

    return html`
      <div class="b r p mb d-f">
        <div class="flex mr">
          <a href="/profile/groups/${encodeURIComponent(profileGroup.slug)}"><strong>${profileGroup.name}</strong></a>
          <p class="tc-muted mb0">
            ${profileGroup.visibility === 'public' ? html`<k-icon name="public"></k-icon>` : ''}
            ${profileGroup.visibility === 'private' ? html`<k-icon name="lock"></k-icon>` : ''}
            ${profileGroup.visibility === 'secret' ? html`<k-icon name="hide"></k-icon>` : ''}
            ${VISIBILITY[profileGroup.visibility]} &middot; ${members} &middot; ${JOINING[profileGroup.joinPolicy]}
          </p>
          ${profileGroup.description ? html`<p class="mb0">${profileGroup.description}</p>` : ''}
          <slot></slot>
        </div>
        <div class="d-f">
          <slot name="actions"></slot>
        </div>
      </div>
    `;
  }
}

customElements.define('k-profile-group-card', ProfileGroupCard);
