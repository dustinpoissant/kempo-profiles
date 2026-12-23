import ShadowComponent from '/kempo-ui/components/ShadowComponent.js';
import { html } from '/kempo-ui/lit-all.min.js';
import Toast from '/kempo-ui/components/Toast.js';
import '/kempo-ui/components/Card.js';
import '/kempo-ui/components/Toggle.js';
import '/kempo-ui/components/ImageCrop.js';
import '/kempo-ui/components/Icon.js';
import '/profile/components/ProfileAvatar.js';
import { whoAmI, updateProfile, setUsername, checkUsername, setAvatar, clearAvatar, forgetPerson } from '/profile/sdk.js';

/*
  Edit my profile: display name, bio, username, picture and privacy. One element for the /profile/ page, and one other extensions can
  place on a page of their own.

  A single choice (who can see the profile, who can contact me, whether I can be found) saves itself. Display name and bio are
  typed, so they share one Save button; the username and the picture each have their own button, since each is its own change.
  A guest sees only the display name (while the site lets guests have one), with a way to sign in.

  Nothing here decides what a person may do. Every button calls a route that decides again.
*/
export default class ProfileEditor extends ShadowComponent {
  static properties = {
    me: { state: true },
    loading: { state: true },
    displayName: { state: true },
    bio: { state: true },
    username: { state: true },
    check: { state: true },
    hasPicture: { state: true },
    busy: { state: true },
  };

  constructor(){
    super();
    this.me = null;
    this.loading = true;
    this.displayName = '';
    this.bio = '';
    this.username = '';
    this.check = null;
    this.hasPicture = false;
    this.busy = '';
    this.checkTimer = null;
  }

  connectedCallback(){
    super.connectedCallback();
    this.refresh();
  }

  /*
    Data
  */

  refresh = async () => {
    const [error, me] = await whoAmI();
    this.loading = false;
    if(error){
      Toast.error(error.msg);
      return;
    }
    this.take(me);
  };

  take(me){
    this.me = me;
    const profile = me.profile;
    this.displayName = profile?.displayNameChosen || '';
    this.bio = profile?.bio || '';
    this.username = profile?.username || '';
    this.check = null;
  }

  /* Takes the profile a route answered with, and tells every card on the page to ask again */
  saved(profile){
    forgetPerson(profile.id);
    this.take({ ...this.me, profile, card: { id: profile.id, kind: profile.kind, username: profile.username, displayName: profile.displayName, avatarUrl: profile.avatarUrl, profileUrl: profile.profileUrl } });
    this.dispatchEvent(new CustomEvent('profile-saved', { detail: { profile }, bubbles: true, composed: true }));
  }

  /*
    Actions
  */

  saveProfile = async (event) => {
    event.preventDefault();
    this.busy = 'profile';
    const changes = this.me.guest ? { displayName: this.displayName } : { displayName: this.displayName, bio: this.bio };
    const [error, profile] = await updateProfile(changes);
    this.busy = '';
    if(error) return Toast.error(error.msg);
    this.saved(profile);
    Toast.success('Profile saved');
  };

  onUsername = (event) => {
    this.username = event.target.value;
    this.check = null;
    clearTimeout(this.checkTimer);
    if(!this.username.trim() || this.username === this.me.profile.username) return;
    this.checkTimer = setTimeout(async () => {
      const asked = this.username;
      const [error, result] = await checkUsername(asked);
      if(asked !== this.username) return;
      this.check = error ? { available: false, reason: error.msg } : result;
    }, 300);
  };

  saveUsername = async (event) => {
    event.preventDefault();
    this.busy = 'username';
    const [error, profile] = await setUsername(this.username);
    this.busy = '';
    if(error) return Toast.error(error.msg);
    this.saved(profile);
    Toast.success('Username changed');
  };

  pickPicture = () => { this.hasPicture = Boolean(this.shadowRoot.querySelector('k-image-crop')?.hasImage); };

  savePicture = async () => {
    const crop = this.shadowRoot.querySelector('k-image-crop');
    const picture = crop?.toDataURL('image/webp', 0.9);
    if(!picture) return Toast.error('Choose a picture first');
    this.busy = 'picture';
    const [error, profile] = await setAvatar(picture);
    this.busy = '';
    if(error) return Toast.error(error.msg);
    crop.clear();
    this.hasPicture = false;
    this.saved(profile);
    Toast.success('Picture saved');
  };

  removePicture = async () => {
    this.busy = 'picture';
    const [error, profile] = await clearAvatar();
    this.busy = '';
    if(error) return Toast.error(error.msg);
    this.saved(profile);
    Toast.success('Picture removed');
  };

  /* One choice, one save: the control is disabled while it saves and goes back to what it was if the save fails. */
  chooseSelect = async (field, event) => {
    const select = event.target;
    const before = this.me.profile[field];
    select.disabled = true;
    const [error, profile] = await updateProfile({ [field]: select.value });
    select.disabled = false;
    if(error){
      select.value = before;
      return Toast.error(error.msg);
    }
    this.saved(profile);
    Toast.success('Saved');
  };

  chooseDiscoverable = async (event) => {
    const toggle = event.target;
    const value = toggle.value;
    if(value === this.me.profile.discoverable) return;
    toggle.disabled = true;
    const [error, profile] = await updateProfile({ discoverable: value });
    toggle.disabled = false;
    if(error){
      toggle.value = this.me.profile.discoverable;
      return Toast.error(error.msg);
    }
    this.saved(profile);
    Toast.success('Saved');
  };

  /*
    Rendering
  */

  renderGuest(){
    const { abilities, settings } = this.me;
    return html`
      ${abilities.setDisplayName ? html`
        <k-card label="Display name" class="mb">
          <form @submit=${this.saveProfile}>
            <label class="d-b mbq" for="display-name">Display name
              <small class="d-b tc-muted">What other people see you as. It moves to your account if you sign in.</small>
            </label>
            <input id="display-name" class="full mb" type="text" maxlength=${settings.displayNameMaxLength} .value=${this.displayName} @input=${event => { this.displayName = event.target.value; }}>
            <button class="primary" type="submit" ?disabled=${this.busy === 'profile'}>Save display name</button>
          </form>
        </k-card>
      ` : ''}
      <p class="tc-muted">
        You are browsing as a guest. A username, a picture, a bio, friends and groups are for people with an account.
        <a href="/login?next=/profile/">Log in</a> or <a href="/register">register</a> to have them.
      </p>
    `;
  }

  renderUsername(){
    const { profile, abilities, settings } = this.me;
    if(!abilities.setUsername) return '';
    const waitUntil = profile.usernameChangeableAt ? new Date(profile.usernameChangeableAt) : null;
    const waiting = waitUntil && waitUntil > new Date();
    const changed = this.username.trim() && this.username !== profile.username;
    const rules = settings.usernameRules;

    return html`
      <k-card label="Username" class="mb">
        <form @submit=${this.saveUsername}>
          <label class="d-b mbq" for="username">Username
            <small class="d-b tc-muted">Your address is /profile/u/${this.username || profile.username}. ${rules.minLength} to ${rules.maxLength} letters, numbers or underscores.${rules.changeCooldownDays ? ` After you change it, you can change it again ${rules.changeCooldownDays} days later.` : ''}</small>
          </label>
          <input id="username" class="full mbq" type="text" autocomplete="off" maxlength=${rules.maxLength} .value=${this.username} ?disabled=${waiting} @input=${this.onUsername}>
          ${waiting ? html`<p class="tc-muted">You can change your username again on ${waitUntil.toLocaleDateString()}.</p>` : ''}
          ${this.check ? html`<p class=${this.check.available ? 'tc-success' : 'tc-danger'}>${this.check.available ? 'That username is available' : this.check.reason}</p>` : ''}
          <button class="primary" type="submit" ?disabled=${waiting || !changed || (this.check && !this.check.available) || this.busy === 'username'}>Change username</button>
        </form>
      </k-card>
    `;
  }

  renderPicture(){
    const { profile, settings } = this.me;
    const custom = profile.avatarProvider !== 'generated';
    return html`
      <k-card label="Picture" class="mb">
        <div class="d-f mb">
          <k-avatar class="mr" .src=${profile.avatarUrl} .name=${profile.displayName} .size=${96}></k-avatar>
          ${custom ? html`<button type="button" ?disabled=${this.busy === 'picture'} @click=${this.removePicture}><k-icon name="delete"></k-icon> Use the generated picture</button>` : ''}
        </div>
        <label class="d-b mbq">New picture
          <small class="d-b tc-muted">Choose an image, then drag the box over the part to keep. It is cropped square and shrunk to fit (at most ${Math.round(settings.avatarMaxBytes / 1024)} KB). PNG, JPEG or WebP.</small>
        </label>
        <k-image-crop class="mb" aspect-ratio="1" max-width="256" max-height="256" type="image/webp" quality="0.9" label="Choose a picture" placeholder="or drop one here" @change=${this.pickPicture}></k-image-crop>
        <button class="primary" type="button" ?disabled=${!this.hasPicture || this.busy === 'picture'} @click=${this.savePicture}>Save picture</button>
      </k-card>
    `;
  }

  renderPrivacy(){
    const { profile } = this.me;
    return html`
      <k-card label="Privacy" class="mb">
        <label class="d-b mbq" for="visibility">Who can open my profile
          <small class="d-b tc-muted">Your name and picture still show wherever you take part, such as in a game. This is about your profile page and bio.</small>
        </label>
        <select id="visibility" class="mb" .value=${profile.visibility} @change=${event => this.chooseSelect('visibility', event)}>
          <option value="public">Anyone</option>
          <option value="friends">Only my friends</option>
          <option value="private">Only me</option>
        </select>

        <label class="d-b mbq" for="contact">Who can start a conversation or a game with me
          <small class="d-b tc-muted">People you have blocked can never contact you.</small>
        </label>
        <select id="contact" class="mb" .value=${profile.contactPolicy} @change=${event => this.chooseSelect('contactPolicy', event)}>
          <option value="everyone">Anyone</option>
          <option value="friends">Only my friends</option>
          <option value="nobody">Nobody</option>
        </select>

        <label class="d-b mbq">Searching
          <small class="d-b tc-muted">When this is on, people can find me by searching for my username or name. When it is off they need my exact username.</small>
        </label>
        <k-toggle .value=${profile.discoverable} @change=${this.chooseDiscoverable}>People can find me by searching</k-toggle>
      </k-card>
    `;
  }

  renderMember(){
    const { profile, abilities, settings } = this.me;
    if(!abilities.editProfile) return html`<p class="tc-muted">You do not have permission to edit a profile.</p>`;

    return html`
      <div class="d-f mb">
        <k-avatar class="mr" .src=${profile.avatarUrl} .name=${profile.displayName} .size=${64}></k-avatar>
        <div>
          <h2 class="mb0">${profile.displayName}</h2>
          <span class="tc-muted">@${profile.username}</span>
          <div><a href=${profile.profileUrl}>View my profile page</a></div>
        </div>
      </div>

      <k-card label="Profile" class="mb">
        <form @submit=${this.saveProfile}>
          <label class="d-b mbq" for="display-name">Display name
            <small class="d-b tc-muted">What other people see you as. Leave it empty to use your account name${profile.accountName ? ` (${profile.accountName})` : ''}.</small>
          </label>
          <input id="display-name" class="full mb" type="text" maxlength=${settings.displayNameMaxLength} .value=${this.displayName} @input=${event => { this.displayName = event.target.value; }}>

          <label class="d-b mbq" for="bio">Bio
            <small class="d-b tc-muted">A few words about you, shown on your profile page. Up to ${settings.bioMaxLength} characters.</small>
          </label>
          <textarea id="bio" class="full mb" rows="4" maxlength=${settings.bioMaxLength} .value=${this.bio} @input=${event => { this.bio = event.target.value; }}></textarea>

          <button class="primary" type="submit" ?disabled=${this.busy === 'profile'}>Save profile</button>
        </form>
      </k-card>

      ${this.renderUsername()}
      ${this.renderPicture()}
      ${this.renderPrivacy()}
    `;
  }

  render(){
    if(this.loading) return html`<p class="tc-muted">Loading...</p>`;
    if(!this.me?.card) return html`<p>Open this page in a browser to set up your profile, or <a href="/login">log in</a>.</p>`;
    return this.me.guest ? this.renderGuest() : this.renderMember();
  }
}

customElements.define('k-profile-editor', ProfileEditor);
