import ButtonControl from '/kempo-ui/components/controls/ButtonControl.js';
import { html } from '/kempo-ui/lit-all.min.js';
import '/kempo-ui/components/Icon.js';

/*
  Deletes a profile group from its row in the admin table. The page owns the confirmation and the request, so this reports the row as a
  `profileGroupDelete` event on the table: { record }.

    <k-profile-group-delete slot="after"></k-profile-group-delete>
*/
export default class ProfileGroupDelete extends ButtonControl {
  get record(){
    const index = this.closest('.record')?.dataset?.index;
    return index === undefined ? null : this.host?.records?.[index] ?? null;
  }

  connectedCallback(){
    super.connectedCallback();
    if(!this.hasAttribute('title')) this.title = 'Delete the profile group';
  }

  handleAction(){
    if(!this.record) return;
    this.host.dispatchEvent(new CustomEvent('profileGroupDelete', { detail: { record: this.record } }));
  }

  render(){
    return html`<slot><k-icon name="delete"></k-icon></slot>`;
  }
}

customElements.define('k-profile-group-delete', ProfileGroupDelete);
