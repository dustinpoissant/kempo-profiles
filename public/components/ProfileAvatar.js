import ShadowComponent from '/kempo-ui/components/ShadowComponent.js';
import { html, css } from '/kempo-ui/lit-all.min.js';
import { avatarUrl } from '/profile/sdk.js';

/*
  A person's picture, round, from the one address everybody's picture lives at.

    <k-avatar person-id="..." size="48"></k-avatar>
    <k-avatar src="/profile/api/avatars/abc?v=3" name="Sam"></k-avatar>      a card's avatarUrl, which carries the cache-buster

  `person-id` is enough; `src` (a card's `avatarUrl`) is better where there is a card, since it carries `?v=` and a changed picture
  shows at once. `size` is pixels. `name` is the text for people who cannot see the picture.

  Never fails to draw: an unknown person is the plain generated picture, which is what the address answers for them.
*/
export default class ProfileAvatar extends ShadowComponent {
  static properties = {
    personId: { type: String, attribute: 'person-id' },
    src: { type: String },
    name: { type: String },
    size: { type: Number },
  };

  static styles = css`
    :host { display: inline-block; line-height: 0; }
    img { display: block; object-fit: cover; }
  `;

  constructor(){
    super();
    this.personId = '';
    this.src = '';
    this.name = '';
    this.size = 40;
  }

  render(){
    const source = this.src || (this.personId ? avatarUrl(this.personId) : '');
    if(!source) return html``;
    return html`<img class="round" src=${source} alt=${this.name || ''} width=${this.size} height=${this.size}>`;
  }
}

customElements.define('k-avatar', ProfileAvatar);
