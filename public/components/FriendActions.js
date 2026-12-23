import ShadowComponent from '/kempo-ui/components/ShadowComponent.js';
import { html } from '/kempo-ui/lit-all.min.js';
import Toast from '/kempo-ui/components/Toast.js';
import Dialog from '/kempo-ui/components/Dialog.js';
import '/kempo-ui/components/Icon.js';
import { whoAmI } from '/profile/sdk.js';
import { requestFriend, respondToFriendRequest, cancelFriendRequest, removeFriend, getRelation, block, unblock } from '/profile/friends-sdk.js';

/*
  The friend buttons for one person: Add friend, Cancel request, Accept and Decline, Remove friend, Block and Unblock, whichever apply
  to how you stand to them. Nothing on a page of your own, a guest's, or when the site has friends turned off.

  It is how the friends part fills the profile page: the profile view's `actions` slot holds one (public/friends-profile.global.html)
  and this finds the person with `closest('k-profile-view')` (its `person-id` and `.profile`, and the `profile-view-loaded` event).
  On any other page give it the person yourself:

    <k-friend-actions person-id="..."></k-friend-actions>

  Events (bubbling): `friends-changed` ({ personId, relation }) after something was done.

  Which buttons are drawn comes from what you may do (`whoAmI().abilities`); each button calls a route that decides again, so a wrong
  guess is a message and never a hole. Names are never put in a message, which a toast and a dialog read as HTML.
*/
export default class FriendActions extends ShadowComponent {
  static properties = {
    personId: { type: String, attribute: 'person-id' },
    me: { state: true },
    relation: { state: true },
    busy: { state: true },
  };

  constructor(){
    super();
    this.personId = '';
    this.me = null;
    this.relation = null;
    this.busy = false;
    this.host = null;
    this.onLoaded = () => this.start();
  }

  connectedCallback(){
    super.connectedCallback();
    this.host = this.closest('k-profile-view');
    this.host?.addEventListener('profile-view-loaded', this.onLoaded);
    this.start();
  }

  disconnectedCallback(){
    this.host?.removeEventListener('profile-view-loaded', this.onLoaded);
    super.disconnectedCallback();
  }

  /* Who the person is: this element's own attribute, else the profile view it sits in (once that has loaded, and not when it is you) */
  subject(){
    if(this.personId) return { id: this.personId, you: false };
    const profile = this.host?.profile;
    return profile ? { id: profile.id, you: Boolean(profile.you) } : null;
  }

  async start(){
    const subject = this.subject();
    if(!subject || subject.you){
      this.relation = null;
      return;
    }

    if(!this.me){
      const [error, me] = await whoAmI();
      if(error) return;
      this.me = me;
    }
    const { abilities, settings } = this.me;
    if(!this.me.signedIn || !settings.friendsEnabled || !(abilities.requestFriends || abilities.manageFriends || abilities.manageBlocks)) return;

    const [error, relation] = await getRelation(subject.id);
    if(subject.id !== this.subject()?.id) return;
    this.relation = error ? null : relation;
  }

  /*
    Doing things
  */

  async run(work, success){
    this.busy = true;
    const [error, result] = await work();
    this.busy = false;
    if(error){
      Toast.error(error.msg);
      return;
    }
    if(success) Toast.success(success(result));
    await this.start();
    this.dispatchEvent(new CustomEvent('friends-changed', { detail: { personId: this.subject()?.id, relation: this.relation }, bubbles: true, composed: true }));
    // The profile page shows a friend count and is the one place it can be out of date
    if(this.host && typeof this.host.load === 'function' && !this.personId) this.host.load();
  }

  confirm(text, confirmText, action){
    const message = document.createElement('p');
    message.className = 'p';
    message.textContent = text;
    Dialog.confirm(message, (yes) => { if(yes) action(); }, { title: confirmText, confirmText, confirmClasses: 'danger ml', cancelText: 'Cancel', cancelClasses: '' });
  }

  add = () => this.run(() => requestFriend(this.subject().id), result => (result.status === 'accepted' ? 'You are now friends' : 'Friend request sent'));
  cancel = () => this.run(() => cancelFriendRequest(this.subject().id), () => 'Friend request cancelled');
  accept = () => this.run(() => respondToFriendRequest(this.subject().id, true), () => 'You are now friends');
  decline = () => this.run(() => respondToFriendRequest(this.subject().id, false), () => 'Friend request declined');
  remove = () => this.confirm('They will no longer be in your friends list. You can ask them again later.', 'Remove friend', () => this.run(() => removeFriend(this.subject().id), () => 'Friend removed'));
  block = () => this.confirm('They will not be able to find you, see your profile, send you friend requests or contact you, and you will not be able to do those things to them. Any friendship or request between you ends. They are not told.', 'Block', () => this.run(() => block(this.subject().id), () => 'Blocked'));
  unblock = () => this.run(() => unblock(this.subject().id), () => 'Unblocked');

  /*
    Rendering
  */

  render(){
    const relation = this.relation;
    if(!relation) return html``;
    const { abilities } = this.me;
    const disabled = this.busy;

    if(relation.blocked){
      return abilities.manageBlocks ? html`<button type="button" class="mr" ?disabled=${disabled} @click=${this.unblock}><k-icon name="undo"></k-icon> Unblock</button>` : html``;
    }

    return html`
      ${relation.friends && abilities.manageFriends ? html`<button type="button" class="mr" ?disabled=${disabled} @click=${this.remove}><k-icon name="delete"></k-icon> Remove friend</button>` : ''}
      ${!relation.friends && relation.request === 'sent' && abilities.manageFriends ? html`<button type="button" class="mr" ?disabled=${disabled} @click=${this.cancel}><k-icon name="close"></k-icon> Cancel friend request</button>` : ''}
      ${!relation.friends && relation.request === 'received' && abilities.manageFriends ? html`
        <button type="button" class="primary mr" ?disabled=${disabled} @click=${this.accept}><k-icon name="check"></k-icon> Accept friend request</button>
        <button type="button" class="mr" ?disabled=${disabled} @click=${this.decline}><k-icon name="close"></k-icon> Decline</button>
      ` : ''}
      ${!relation.friends && !relation.request && abilities.requestFriends ? html`<button type="button" class="primary mr" ?disabled=${disabled} @click=${this.add}><k-icon name="person_add"></k-icon> Add friend</button>` : ''}
      ${abilities.manageBlocks ? html`<button type="button" class="mr" ?disabled=${disabled} @click=${this.block}><k-icon name="cancel"></k-icon> Block</button>` : ''}
    `;
  }
}

customElements.define('k-friend-actions', FriendActions);
