import ShadowComponent from '/kempo-ui/components/ShadowComponent.js';
import { html } from '/kempo-ui/lit-all.min.js';
import Toast from '/kempo-ui/components/Toast.js';
import '/kempo-ui/components/Icon.js';
import { createProfileGroup, updateProfileGroup } from '/profile/profile-groups-sdk.js';

/*
  Make or change a profile group: name, description, who can see it, how people join, and its address. One form, one Save button.

    <k-profile-group-form></k-profile-group-form>                                    makes a new one
    <k-profile-group-form .profileGroup=${profileGroup}></k-profile-group-form>            changes this one

  Fires `profile-group-saved` ({ profileGroup, created }) once the server has stored it. A moderator may change the name and the
  description only: the other fields are shown but cannot be changed, and the server refuses them anyway.
*/
export default class ProfileGroupForm extends ShadowComponent {
  static properties = {
    profileGroup: { type: Object },
    name: { state: true },
    description: { state: true },
    visibility: { state: true },
    joinPolicy: { state: true },
    slug: { state: true },
    busy: { state: true },
  };

  constructor(){
    super();
    this.profileGroup = null;
    this.name = '';
    this.description = '';
    this.visibility = 'public';
    this.joinPolicy = 'open';
    this.slug = '';
    this.busy = false;
  }

  willUpdate(changed){
    if(changed.has('profileGroup') && this.profileGroup){
      const profileGroup = this.profileGroup;
      this.name = profileGroup.name;
      this.description = profileGroup.description;
      this.visibility = profileGroup.visibility;
      this.joinPolicy = profileGroup.joinPolicy;
      this.slug = profileGroup.slug;
    }
  }

  get editing(){ return Boolean(this.profileGroup); }

  /* The owner may change everything; someone else who may edit changes the name and description */
  get ownerFields(){ return !this.editing || Boolean(this.profileGroup.can?.editSettings); }

  get valid(){ return Array.from(this.name.trim()).length >= 3; }

  save = async (event) => {
    event.preventDefault();
    if(!this.valid || this.busy) return;
    this.busy = true;

    let result;
    if(this.editing){
      const profileGroup = this.profileGroup;
      const changes = {};
      if(this.name.trim() !== profileGroup.name) changes.name = this.name.trim();
      if(this.description.trim() !== profileGroup.description) changes.description = this.description.trim();
      if(this.ownerFields){
        if(this.visibility !== profileGroup.visibility) changes.visibility = this.visibility;
        if(this.joinPolicy !== profileGroup.joinPolicy) changes.joinPolicy = this.joinPolicy;
        if(this.slug.trim().toLowerCase() !== profileGroup.slug) changes.slug = this.slug.trim();
      }
      if(!Object.keys(changes).length){
        this.busy = false;
        return Toast.success('Nothing has changed');
      }
      result = await updateProfileGroup(profileGroup.id, changes);
    } else {
      const fields = { name: this.name.trim(), description: this.description.trim(), visibility: this.visibility, joinPolicy: this.joinPolicy };
      if(this.slug.trim()) fields.slug = this.slug.trim();
      result = await createProfileGroup(fields);
    }

    this.busy = false;
    const [error, profileGroup] = result;
    if(error) return Toast.error(error.msg);
    Toast.success(this.editing ? 'Profile group saved' : 'Profile group created');
    this.dispatchEvent(new CustomEvent('profile-group-saved', { detail: { profileGroup, created: !this.editing }, bubbles: true, composed: true }));
  };

  render(){
    const locked = !this.ownerFields;
    return html`
      <form @submit=${this.save}>
        <label class="d-b mbq" for="pg-name">Name
          <small class="d-b tc-muted">What people see. 3 to 60 characters.</small>
        </label>
        <input id="pg-name" class="full mb" type="text" required minlength="3" maxlength="60" autocomplete="off"
          .value=${this.name} @input=${event => { this.name = event.target.value; }}>

        <label class="d-b mbq" for="pg-description">Description
          <small class="d-b tc-muted">What the profile group is for. Up to 1000 characters.</small>
        </label>
        <textarea id="pg-description" class="full mb" rows="4" maxlength="1000"
          .value=${this.description} @input=${event => { this.description = event.target.value; }}></textarea>

        <label class="d-b mbq" for="pg-visibility">Who can see it
          <small class="d-b tc-muted">Public: anyone can find it and see who is in it. Private: anyone can find it and read this page, but only members see who is in it. Secret: only members and people invited can find it.</small>
        </label>
        <select id="pg-visibility" class="full mb" ?disabled=${locked} .value=${this.visibility} @change=${event => { this.visibility = event.target.value; }}>
          <option value="public" ?selected=${this.visibility === 'public'}>Public</option>
          <option value="private" ?selected=${this.visibility === 'private'}>Private</option>
          <option value="secret" ?selected=${this.visibility === 'secret'}>Secret</option>
        </select>

        <label class="d-b mbq" for="pg-joining">How people join
          <small class="d-b tc-muted">Anyone can join, people ask and an owner or moderator approves, or only people you invite can join.</small>
        </label>
        <select id="pg-joining" class="full mb" ?disabled=${locked} .value=${this.joinPolicy} @change=${event => { this.joinPolicy = event.target.value; }}>
          <option value="open" ?selected=${this.joinPolicy === 'open'}>Anyone can join</option>
          <option value="request" ?selected=${this.joinPolicy === 'request'}>People ask to join</option>
          <option value="invite" ?selected=${this.joinPolicy === 'invite'}>By invitation only</option>
        </select>

        ${this.editing && locked ? '' : html`
          <label class="d-b mbq" for="pg-slug">Address
            <small class="d-b tc-muted">${this.editing
              ? 'Letters, numbers and hyphens. The old address keeps working, and nobody else can take it.'
              : 'Letters, numbers and hyphens. Leave it empty to make it from the name.'}</small>
          </label>
          <input id="pg-slug" class="full mb" type="text" maxlength="50" autocomplete="off" placeholder="chess-club"
            .value=${this.slug} @input=${event => { this.slug = event.target.value; }}>
        `}
        ${locked ? html`<p class="tc-muted">Only the owner can change who can see it, how people join, and the address.</p>` : ''}

        <button class="primary" type="submit" ?disabled=${!this.valid || this.busy}>
          ${this.editing ? html`<k-icon name="save"></k-icon> Save changes` : html`<k-icon name="add"></k-icon> Create profile group`}
        </button>
      </form>
    `;
  }
}

customElements.define('k-profile-group-form', ProfileGroupForm);
