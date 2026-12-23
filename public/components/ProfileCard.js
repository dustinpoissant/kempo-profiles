import ShadowComponent from '/kempo-ui/components/ShadowComponent.js';
import { html, css } from '/kempo-ui/lit-all.min.js';
import '/profile/components/ProfileAvatar.js';
import { getPerson } from '/profile/sdk.js';

/*
  A person on a line: their picture, their name (a link to their profile when they have a page the viewer may open) and, under it,
  their @username. It is how every extension draws a person, so a name and a picture look the same everywhere.

    <k-profile-card person-id="..."></k-profile-card>
    <k-profile-card person-id="..."><button slot="actions">Invite</button></k-profile-card>

  It asks for the card itself (many cards on a page are fetched as one request), or is given one: set `.card` to skip the request, which
  is what a list that already has cards does. Attributes: `size` (picture, pixels, default 40), `hide-username`.

  Slots: `actions` (at the end of the line: buttons for this person) and the default slot (under the name: a line of text).

  Parts and events: it never changes anything itself. It fires `profile-card-loaded` ({ card }) when it has a card.
*/
export default class ProfileCard extends ShadowComponent {
  static properties = {
    personId: { type: String, attribute: 'person-id' },
    card: { type: Object },
    size: { type: Number },
    hideUsername: { type: Boolean, attribute: 'hide-username' },
    failed: { state: true },
  };

  static styles = css`
    :host { display: block; }
    .line { display: flex; align-items: center; gap: var(--spacer_h, 0.5rem); }
    .who { flex: 1; min-width: 0; }
    .who a, .who span { overflow-wrap: anywhere; }
  `;

  constructor(){
    super();
    this.personId = '';
    this.card = null;
    this.size = 40;
    this.hideUsername = false;
    this.failed = false;
  }

  willUpdate(changed){
    if(changed.has('personId') && this.personId && (!this.card || this.card.id !== this.personId)) this.load();
  }

  async load(){
    const id = this.personId;
    this.failed = false;
    const [error, card] = await getPerson(id);
    if(id !== this.personId) return;
    if(error){
      this.failed = true;
      return;
    }
    this.card = card;
    this.dispatchEvent(new CustomEvent('profile-card-loaded', { detail: { card }, bubbles: true, composed: true }));
  }

  render(){
    if(this.failed) return html`<span class="tc-muted">This person could not be loaded</span>`;
    const card = this.card;
    if(!card) return html`<div class="line"><span class="tc-muted">Loading...</span></div>`;

    return html`
      <div class="line">
        <k-avatar .src=${card.avatarUrl} .name=${card.displayName} .size=${this.size}></k-avatar>
        <div class="who">
          ${card.profileUrl ? html`<a href=${card.profileUrl}>${card.displayName}</a>` : html`<span>${card.displayName}</span>`}
          ${card.username && !this.hideUsername ? html`<small class="d-b tc-muted">@${card.username}</small>` : ''}
          <slot></slot>
        </div>
        <slot name="actions"></slot>
      </div>
    `;
  }
}

customElements.define('k-profile-card', ProfileCard);
