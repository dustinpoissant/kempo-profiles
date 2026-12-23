import ShadowComponent from '/kempo-ui/components/ShadowComponent.js';
import { html } from '/kempo-ui/lit-all.min.js';
import Toast from '/kempo-ui/components/Toast.js';
import Dialog from '/kempo-ui/components/Dialog.js';
import '/kempo-ui/components/Card.js';
import '/kempo-ui/components/Tabs.js';
import '/kempo-ui/components/Icon.js';
import '/profile/components/ProfileCard.js';
import { whoAmI } from '/profile/sdk.js';
import { listFriends, requestFriend, respondToFriendRequest, cancelFriendRequest, removeFriend, listBlocks, unblock } from '/profile/friends-sdk.js';

/*
  Your friends: the page at /profile/friends/. Three tabs (Friends, Requests, Blocked) and, above them, a box to add a person by their
  exact username. Searching and browsing for people to add is deliberately not here: a person is added by knowing their username.

  Every tab lists people as <k-profile-card>s and gives each a button for what can be done to them. Each button saves itself, and
  says what happened in a toast; a person's name is never put in a message, since a toast and a dialog read their text as HTML.

  Nothing here decides what you may do: a guest is told to sign in, and each button calls a route that checks again.
*/

const PAGE = 50;

const EMPTY = { people: [], more: false, loaded: false };

export default class FriendsManager extends ShadowComponent {
  static properties = {
    me: { state: true },
    loading: { state: true },
    username: { state: true },
    busy: { state: true },
    friends: { state: true },
    incoming: { state: true },
    outgoing: { state: true },
    blocked: { state: true },
  };

  constructor(){
    super();
    this.me = null;
    this.loading = true;
    this.username = '';
    this.busy = '';
    this.friends = EMPTY;
    this.incoming = EMPTY;
    this.outgoing = EMPTY;
    this.blocked = EMPTY;
  }

  connectedCallback(){
    super.connectedCallback();
    this.start();
  }

  async start(){
    const [error, me] = await whoAmI();
    this.loading = false;
    if(error){
      Toast.error(error.msg);
      return;
    }
    this.me = me;
    if(!me.signedIn || !me.settings.friendsEnabled) return;
    await this.reloadAll();
  }

  /*
    Lists. Each is one page of people, with a button for more when the page was full.
  */

  load = async (name, fetcher, { more = false } = {}) => {
    const current = this[name];
    const offset = more ? current.people.length : 0;
    const [error, people] = await fetcher({ limit: PAGE, offset });
    if(error){
      // A person who may not use this part of it sees an empty list, not an error for something they never asked for
      if(error.code !== 403) Toast.error(error.msg);
      this[name] = { ...current, loaded: true };
      return;
    }
    this[name] = { people: more ? [...current.people, ...people] : people, more: people.length === PAGE, loaded: true };
  };

  reloadAll = () => Promise.all([
    this.reloadFriends(), this.reloadRequests(), this.reloadBlocked(),
  ]);

  reloadFriends = () => (this.me.abilities.manageFriends ? this.load('friends', options => listFriends({ status: 'accepted', ...options })) : Promise.resolve());
  reloadRequests = () => (this.me.abilities.manageFriends ? Promise.all([
    this.load('incoming', options => listFriends({ status: 'incoming', ...options })),
    this.load('outgoing', options => listFriends({ status: 'outgoing', ...options })),
  ]) : Promise.resolve());
  reloadBlocked = () => (this.me.abilities.manageBlocks ? this.load('blocked', listBlocks) : Promise.resolve());

  /*
    Actions: each runs, says what happened, and reloads what it changed
  */

  act = async (key, work, success, reload) => {
    this.busy = key;
    const [error, result] = await work();
    this.busy = '';
    if(error){
      Toast.error(error.msg);
      return false;
    }
    if(success) Toast.success(success(result));
    await reload();
    return true;
  };

  confirm(text, title, action){
    const message = document.createElement('p');
    message.className = 'p';
    message.textContent = text;
    Dialog.confirm(message, (yes) => { if(yes) action(); }, { title, confirmText: title, confirmClasses: 'danger ml', cancelText: 'Cancel', cancelClasses: '' });
  }

  submitAdd = async (event) => {
    event.preventDefault();
    const username = this.username.trim().replace(/^@/, '');
    if(!username) return;
    const done = await this.act('add', () => requestFriend({ username }), result => (result.status === 'accepted' ? 'You are now friends' : 'Friend request sent'), () => Promise.all([this.reloadFriends(), this.reloadRequests()]));
    if(done) this.username = '';
  };

  accept = card => this.act(`accept:${card.id}`, () => respondToFriendRequest(card.id, true), () => 'You are now friends', () => Promise.all([this.reloadFriends(), this.reloadRequests()]));
  decline = card => this.act(`decline:${card.id}`, () => respondToFriendRequest(card.id, false), () => 'Friend request declined', this.reloadRequests);
  cancel = card => this.act(`cancel:${card.id}`, () => cancelFriendRequest(card.id), () => 'Friend request cancelled', this.reloadRequests);
  remove = card => this.confirm('They will no longer be in your friends list. You can ask them again later.', 'Remove friend',
    () => this.act(`remove:${card.id}`, () => removeFriend(card.id), () => 'Friend removed', this.reloadFriends));
  unblock = card => this.act(`unblock:${card.id}`, () => unblock(card.id), () => 'Unblocked', this.reloadBlocked);

  /*
    Rendering
  */

  renderPeople(list, empty, actions, name, reload){
    if(!list.loaded) return html`<p class="tc-muted">Loading...</p>`;
    if(!list.people.length) return html`<p class="tc-muted">${empty}</p>`;
    return html`
      ${list.people.map(card => html`
        <div class="mb">
          <k-profile-card .card=${card} size="48">${actions(card)}</k-profile-card>
        </div>
      `)}
      ${list.more ? html`<button type="button" @click=${() => this.load(name, reload, { more: true })}>Show more</button>` : ''}
    `;
  }

  button(card, key, label, icon, handler, classes = 'mr'){
    return html`<button type="button" slot="actions" class=${classes} ?disabled=${this.busy === `${key}:${card.id}`} @click=${() => handler(card)}><k-icon name=${icon}></k-icon> ${label}</button>`;
  }

  renderAdd(){
    if(!this.me.abilities.requestFriends) return '';
    return html`
      <k-card label="Add a friend" class="mb">
        <form @submit=${this.submitAdd}>
          <label class="d-b mbq" for="friend-username">Their username
            <small class="d-b tc-muted">Type the exact username of the person you want to add, for example sam_42. You will find it on their profile page.</small>
          </label>
          <input id="friend-username" class="full mb" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" .value=${this.username} @input=${event => { this.username = event.target.value; }}>
          <button class="primary" type="submit" ?disabled=${!this.username.trim() || this.busy === 'add'}><k-icon name="person_add"></k-icon> Send friend request</button>
        </form>
      </k-card>
    `;
  }

  render(){
    if(this.loading) return html`<p class="tc-muted">Loading...</p>`;
    if(!this.me) return html`<p>Friends could not be loaded.</p>`;
    const { me } = this;

    if(!me.signedIn){
      return html`<p>Friends are for people with an account. <a href="/login?next=/profile/friends/">Log in</a> or <a href="/register">register</a> to add friends.</p>`;
    }
    if(!me.settings.friendsEnabled) return html`<p>Friends are turned off on this site.</p>`;
    const { abilities } = me;
    if(!abilities.manageFriends && !abilities.requestFriends && !abilities.manageBlocks) return html`<p>You do not have permission to use friends.</p>`;

    const waiting = this.incoming.people.length;
    return html`
      ${this.renderAdd()}

      <k-tabs persistent-id="friends-page">
        ${abilities.manageFriends ? html`<k-tab for="friends">Friends</k-tab>` : ''}
        ${abilities.manageFriends ? html`<k-tab for="requests">Requests${waiting ? ` (${waiting})` : ''}</k-tab>` : ''}
        ${abilities.manageBlocks ? html`<k-tab for="blocked">Blocked</k-tab>` : ''}

        ${abilities.manageFriends ? html`
          <k-tab-content name="friends">
            <div class="pt">
              ${this.renderPeople(this.friends, 'You have no friends yet. Add someone by their username above.',
                card => this.button(card, 'remove', 'Remove', 'delete', this.remove), 'friends', options => listFriends({ status: 'accepted', ...options }))}
            </div>
          </k-tab-content>
          <k-tab-content name="requests">
            <div class="pt">
              <h3>Received</h3>
              ${this.renderPeople(this.incoming, 'Nobody is waiting for your answer.', card => html`
                ${this.button(card, 'accept', 'Accept', 'check', this.accept, 'primary mr')}
                ${this.button(card, 'decline', 'Decline', 'close', this.decline)}
              `, 'incoming', options => listFriends({ status: 'incoming', ...options }))}
              <h3>Sent</h3>
              <p class="tc-muted">Requests you sent that nobody has accepted.</p>
              ${this.renderPeople(this.outgoing, 'You have no requests waiting.',
                card => this.button(card, 'cancel', 'Cancel request', 'close', this.cancel), 'outgoing', options => listFriends({ status: 'outgoing', ...options }))}
            </div>
          </k-tab-content>
        ` : ''}

        ${abilities.manageBlocks ? html`
          <k-tab-content name="blocked">
            <div class="pt">
              <p class="tc-muted">People you blocked cannot find you, see your profile, ask you to be friends or contact you, and you cannot do those things to them. They are not told.</p>
              ${this.renderPeople(this.blocked, 'You have not blocked anyone.',
                card => this.button(card, 'unblock', 'Unblock', 'undo', this.unblock), 'blocked', listBlocks)}
            </div>
          </k-tab-content>
        ` : ''}
      </k-tabs>
    `;
  }
}

customElements.define('k-friends-manager', FriendsManager);
