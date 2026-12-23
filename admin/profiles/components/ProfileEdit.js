import ButtonControl from '/kempo-ui/components/controls/ButtonControl.js';
import { html } from '/kempo-ui/lit-all.min.js';
import '/kempo-ui/components/Icon.js';

/*
  Opens a person's profile for editing from their row. The page owns the dialog and the requests, so this reports the row as a
  `profileEdit` event on the table: { record }.

    <k-profile-edit slot="after"></k-profile-edit>
*/
export default class ProfileEdit extends ButtonControl {
  get record(){
    const index = this.closest('.record')?.dataset?.index;
    return index === undefined ? null : this.host?.records?.[index] ?? null;
  }

  connectedCallback(){
    super.connectedCallback();
    if(!this.hasAttribute('title')) this.title = 'Edit';
  }

  handleAction(){
    if(!this.record) return;
    this.host.dispatchEvent(new CustomEvent('profileEdit', { detail: { record: this.record } }));
  }

  render(){
    return html`<slot><k-icon name="edit"></k-icon></slot>`;
  }
}

customElements.define('k-profile-edit', ProfileEdit);
