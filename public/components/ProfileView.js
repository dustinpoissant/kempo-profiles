import ShadowComponent from '/kempo-ui/components/ShadowComponent.js';
import { html, css } from '/kempo-ui/lit-all.min.js';
import '/kempo-ui/components/Icon.js';
import '/profile/components/ProfileAvatar.js';
import { findByUsername, getProfile } from '/profile/sdk.js';

/*
  A person's public profile page: picture, display name, @username, bio. Used by /profile/u/<username>, and available to any page.

    <k-profile-view username="sam_42"></k-profile-view>      with no username it reads it from the address (/profile/u/<username>)

  It is made to be added to. Other extensions put their own elements into its slots (with `slot="..."` on the element, found by that
  element with `this.closest('k-profile-view')`), so nobody reaches into anybody's DOM:

    actions   buttons for this person: "Add friend", "Block" (the friends part of this extension), "Message" (kempo-chat)
    extra     more content below the bio: a person's profile groups, their games

  The host carries what the contributor needs: `person-id` and `username` attributes once the profile has loaded, the `profile` property
  (the same object `getProfile` resolves with), and a bubbling `profile-view-loaded` event ({ profile }).
*/
export default class ProfileView extends ShadowComponent {
  static properties = {
    username: { type: String },
    personId: { type: String, attribute: 'person-id', reflect: true },
    profile: { type: Object },
    status: { state: true },
    message: { state: true },
  };

  static styles = css`
    :host { display: block; }
    .bio { white-space: pre-line; overflow-wrap: anywhere; }
  `;

  constructor(){
    super();
    this.username = '';
    this.personId = '';
    this.profile = null;
    this.status = 'loading';
    this.message = '';
  }

  connectedCallback(){
    super.connectedCallback();
    if(!this.username){
      const segments = window.location.pathname.split('/').filter(Boolean);
      this.username = decodeURIComponent(segments[segments.indexOf('u') + 1] || '');
    }
    this.load();
  }

  async load(){
    this.status = 'loading';
    const [findError, card] = await findByUsername(this.username);
    if(findError) return this.fail(findError);

    const [error, profile] = await getProfile(card.id);
    if(error) return this.fail(error);

    this.profile = profile;
    this.personId = profile.id;
    this.status = 'ready';
    document.title = `${profile.displayName} (@${profile.username})`;
    this.dispatchEvent(new CustomEvent('profile-view-loaded', { detail: { profile }, bubbles: true, composed: true }));
  }

  fail(error){
    this.status = 'failed';
    this.message = error.code === 403 ? 'You do not have permission to view profiles.' : error.code === 401 ? 'Open this page in a browser to see profiles.' : 'That profile cannot be found.';
  }

  render(){
    if(this.status === 'loading') return html`<p class="tc-muted">Loading...</p>`;
    if(this.status === 'failed') return html`<p>${this.message}</p>`;

    const { profile } = this;
    return html`
      <div class="d-f mb">
        <k-avatar class="mr" .src=${profile.avatarUrl} .name=${profile.displayName} .size=${128}></k-avatar>
        <div>
          <h1 class="mb0">${profile.displayName}</h1>
          <p class="tc-muted mb0">@${profile.username}</p>
          ${profile.friendCount !== undefined ? html`<p class="tc-muted mb0">${profile.friendCount} ${profile.friendCount === 1 ? 'friend' : 'friends'}</p>` : ''}
        </div>
      </div>

      <div class="d-f mb">
        ${profile.you ? html`<a class="btn" href="/profile/"><k-icon name="edit"></k-icon> Edit my profile</a>` : ''}
        <slot name="actions"></slot>
      </div>

      ${profile.bio ? html`<p class="bio">${profile.bio}</p>` : html`<p class="tc-muted">${profile.you ? 'You have not written a bio yet.' : 'No bio.'}</p>`}
      <slot name="extra"></slot>
    `;
  }
}

customElements.define('k-profile-view', ProfileView);
