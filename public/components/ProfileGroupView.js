import ShadowComponent from '/kempo-ui/components/ShadowComponent.js';
import { html } from '/kempo-ui/lit-all.min.js';
import Toast from '/kempo-ui/components/Toast.js';
import Dialog from '/kempo-ui/components/Dialog.js';
import '/kempo-ui/components/Icon.js';
import '/kempo-ui/components/Tabs.js';
import '/kempo-ui/components/Pagination.js';
import '/profile/components/ProfileCard.js';
import '/profile/components/ProfileGroupForm.js';
import { JOINING, VISIBILITY } from '/profile/components/ProfileGroupCard.js';
import { whoAmI, forgetPerson } from '/profile/sdk.js';
import {
  getProfileGroup, joinProfileGroup, requestToJoinProfileGroup, leaveProfileGroup, respondToProfileGroupInvite, respondToProfileGroupRequest,
  listProfileGroupMembers, listInvitableFriends, inviteToProfileGroup, removeFromProfileGroup, banFromProfileGroup, unbanFromProfileGroup,
  setProfileGroupRole, transferProfileGroup, deleteProfileGroup,
} from '/profile/profile-groups-sdk.js';

/*
  A profile group's page, /profile/groups/<address>: what it is, who is in it, the buttons that fit where you stand (join, ask, accept,
  leave) and, for the owner and moderators, the people who are waiting, who is invited, who is banned, and its settings.

  A PROFILE group is a community of people; it is not one of kempo's user groups, which hold permissions.

  What to offer comes from `profileGroup.can`, which the server worked out for this person. Every button calls a route that decides
  again, so a button that should not have been there is refused, not obeyed.
*/

const PAGE_SIZE = 20;

const ask = (text, title) => new Promise(resolve => Dialog.confirm(text, resolve, { title }));

export default class ProfileGroupView extends ShadowComponent {
  static properties = {
    address: { type: String },
    me: { state: true },
    profileGroup: { state: true },
    status: { state: true },
    message: { state: true },
    members: { state: true },
    page: { state: true },
    requests: { state: true },
    invited: { state: true },
    banned: { state: true },
    friends: { state: true },
    candidates: { state: true },
    username: { state: true },
    newOwner: { state: true },
    busy: { state: true },
  };

  constructor(){
    super();
    this.address = '';
    this.me = null;
    this.profileGroup = null;
    this.status = 'loading';
    this.message = '';
    this.members = { members: [], total: 0 };
    this.page = 1;
    this.requests = [];
    this.invited = [];
    this.banned = [];
    this.friends = { available: false, people: [] };
    this.candidates = [];
    this.username = '';
    this.newOwner = '';
    this.busy = '';
  }

  connectedCallback(){
    super.connectedCallback();
    if(!this.address){
      const segments = window.location.pathname.split('/').filter(Boolean);
      this.address = decodeURIComponent(segments[segments.indexOf('groups') + 1] || '');
    }
    this.load();
  }

  get can(){ return this.profileGroup?.can || {}; }

  /*
    Data
  */

  load = async () => {
    const [meError, me] = await whoAmI();
    if(meError){
      this.status = 'failed';
      this.message = meError.msg;
      return;
    }
    this.me = me;
    if(!me.signedIn){
      this.status = 'failed';
      this.message = 'signed-out';
      return;
    }

    const [error, profileGroup] = await getProfileGroup(this.address);
    if(error){
      this.status = 'failed';
      this.message = error.code === 403 ? error.msg : 'This profile group cannot be found.';
      return;
    }
    this.take(profileGroup);
    this.status = 'ready';
    await this.loadPeople();
  };

  /* Takes the profile group as the server describes it, and follows it to its current address if it was opened by an old one */
  take(profileGroup){
    this.profileGroup = profileGroup;
    document.title = `${profileGroup.name} - Profile group`;
    if(profileGroup.slug !== this.address){
      this.address = profileGroup.slug;
      window.history.replaceState(null, '', `/profile/groups/${encodeURIComponent(profileGroup.slug)}`);
    }
  }

  reload = async () => {
    const [error, profileGroup] = await getProfileGroup(this.profileGroup.id);
    if(error){
      this.status = 'failed';
      this.message = 'This profile group cannot be found.';
      return;
    }
    this.take(profileGroup);
    await this.loadPeople();
  };

  /* The people, and for those who manage them, the lists of who is waiting, invited and banned */
  loadPeople = async () => {
    const { id } = this.profileGroup;
    const can = this.can;
    const jobs = [];

    if(can.seeMembers){
      jobs.push(listProfileGroupMembers(id, { limit: PAGE_SIZE, offset: (this.page - 1) * PAGE_SIZE }).then(([error, data]) => { if(!error) this.members = data; }));
    }
    if(can.manageMembers){
      jobs.push(listProfileGroupMembers(id, { status: 'requested', limit: 200 }).then(([error, data]) => { if(!error) this.requests = data.members; }));
      jobs.push(listProfileGroupMembers(id, { status: 'invited', limit: 200 }).then(([error, data]) => { if(!error) this.invited = data.members; }));
      jobs.push(listProfileGroupMembers(id, { status: 'banned', limit: 200 }).then(([error, data]) => { if(!error) this.banned = data.members; }));
      jobs.push(listInvitableFriends(id, { limit: 50 }).then(([error, data]) => { if(!error) this.friends = data; }));
    }
    if(can.transfer){
      jobs.push(listProfileGroupMembers(id, { limit: 200 }).then(([error, data]) => { if(!error) this.candidates = data.members.filter(entry => entry.role !== 'owner'); }));
    }
    await Promise.all(jobs);
  };

  onPage = async (event) => {
    if(event.detail.currentPage === this.page) return;
    this.page = event.detail.currentPage;
    await this.loadPeople();
  };

  /*
    Actions. Each says what happened, then reloads what changed.
  */

  act = async (key, work, done, { after } = {}) => {
    this.busy = key;
    const [error, data] = await work();
    this.busy = '';
    if(error){
      Toast.error(error.msg);
      return false;
    }
    Toast.success(done);
    if(after) await after(data);
    else await this.reload();
    return true;
  };

  join = () => this.act('join', () => joinProfileGroup(this.profileGroup.id), `You joined ${this.profileGroup.name}`);
  request = () => this.act('request', () => requestToJoinProfileGroup(this.profileGroup.id), 'Your request was sent');
  withdraw = () => this.act('withdraw', () => leaveProfileGroup(this.profileGroup.id), 'Your request was withdrawn');
  accept = () => this.act('accept', () => respondToProfileGroupInvite(this.profileGroup.id, true), `You joined ${this.profileGroup.name}`);
  decline = () => this.act('decline', () => respondToProfileGroupInvite(this.profileGroup.id, false), 'Invitation declined');

  leave = async () => {
    if(!await ask(`Leave ${this.profileGroup.name}?`, 'Leave profile group')) return;
    await this.act('leave', () => leaveProfileGroup(this.profileGroup.id), 'You left the profile group');
  };

  approve = (entry, approve) => this.act(entry.userId, () => respondToProfileGroupRequest(this.profileGroup.id, entry.userId, approve), approve ? 'Request approved' : 'Request declined');

  invite = async (who) => {
    const done = await this.act('invite', () => inviteToProfileGroup(this.profileGroup.id, who), 'Invitation sent');
    if(done) this.username = '';
  };

  inviteByUsername = (event) => {
    event.preventDefault();
    if(this.username.trim()) this.invite({ username: this.username.trim() });
  };

  cancelInvitation = entry => this.act(entry.userId, () => removeFromProfileGroup(this.profileGroup.id, entry.userId), 'Invitation cancelled');

  remove = async (entry) => {
    if(!await ask(`Remove ${entry.person.displayName} from ${this.profileGroup.name}? They can join again if it lets them.`, 'Remove person')) return;
    await this.act(entry.userId, () => removeFromProfileGroup(this.profileGroup.id, entry.userId), `${entry.person.displayName} was removed`);
  };

  ban = async (entry) => {
    if(!await ask(`Ban ${entry.person.displayName}? They are removed, and cannot join, ask to join or find this profile group if it is secret.`, 'Ban person')) return;
    await this.act(entry.userId, () => banFromProfileGroup(this.profileGroup.id, entry.userId), `${entry.person.displayName} was banned`);
  };

  unban = entry => this.act(entry.userId, () => unbanFromProfileGroup(this.profileGroup.id, entry.userId), `${entry.person.displayName} was unbanned`);

  /* A single choice saves itself: the select is disabled while it saves, and goes back to what it was if the save fails */
  setRole = async (entry, event) => {
    const select = event.target;
    const role = select.value;
    select.disabled = true;
    const [error] = await setProfileGroupRole(this.profileGroup.id, entry.userId, role);
    select.disabled = false;
    if(error){
      select.value = entry.role;
      return Toast.error(error.msg);
    }
    Toast.success(role === 'moderator' ? `${entry.person.displayName} is now a moderator` : `${entry.person.displayName} is now a member`);
    await this.reload();
  };

  handOver = async () => {
    const person = this.candidates.find(entry => entry.userId === this.newOwner);
    if(!person) return Toast.error('Choose who to hand it to');
    if(!await ask(`Hand ${this.profileGroup.name} over to ${person.person.displayName}? You will become a moderator and cannot undo this yourself.`, 'Hand over')) return;
    await this.act('transfer', () => transferProfileGroup(this.profileGroup.id, person.userId), `${person.person.displayName} is now the owner`);
    this.newOwner = '';
  };

  destroy = async () => {
    if(!await ask(`Delete ${this.profileGroup.name} for good? Everyone in it is removed and its address is released.`, 'Delete profile group')) return;
    await this.act('delete', () => deleteProfileGroup(this.profileGroup.id), 'Profile group deleted', { after: () => { window.location.href = '/profile/groups/'; } });
  };

  saved = async (event) => {
    this.take(event.detail.profileGroup);
    forgetPerson();
    await this.loadPeople();
  };

  /*
    Drawing
  */

  renderActions(){
    const { you } = this.profileGroup;
    const can = this.can;
    const busy = Boolean(this.busy);

    if(you?.status === 'member' && you.role === 'owner') return html`<p class="tc-muted">You are the owner. To leave, hand it over to someone else or delete it in Settings.</p>`;
    if(you?.status === 'member') return html`<button ?disabled=${busy} @click=${this.leave}>Leave</button>`;
    if(you?.status === 'requested') return html`<p class="tc-muted">Waiting for an owner or moderator to approve your request.</p><button ?disabled=${busy} @click=${this.withdraw}>Withdraw request</button>`;
    if(can.answerInvitation) return html`<button class="primary mr" ?disabled=${busy} @click=${this.accept}>Accept invitation</button><button ?disabled=${busy} @click=${this.decline}>Decline</button>`;
    if(you?.status === 'banned') return html`<p class="tc-muted">You cannot join this profile group.</p>`;
    if(can.join) return html`<button class="primary" ?disabled=${busy} @click=${this.join}><k-icon name="add"></k-icon> Join</button>`;
    if(can.request) return html`<button class="primary" ?disabled=${busy} @click=${this.request}>Ask to join</button>`;
    if(this.profileGroup.joinPolicy === 'invite') return html`<p class="tc-muted">This profile group is by invitation only.</p>`;
    return html`<p class="tc-muted">This profile group is full.</p>`;
  }

  /* What an owner or moderator may do to this person: never the owner or yourself, and a moderator only for the owner */
  manageControls(entry){
    const can = this.can;
    if(!can.manageMembers || entry.role === 'owner' || entry.userId === this.me.card.id) return '';
    if(entry.role === 'moderator' && !can.setRoles) return '';
    return html`
      <span slot="actions" class="d-f">
        ${can.setRoles ? html`
          <select class="mr mbq" aria-label="Role of ${entry.person.displayName}" @change=${event => this.setRole(entry, event)}>
            <option value="member" ?selected=${entry.role === 'member'}>Member</option>
            <option value="moderator" ?selected=${entry.role === 'moderator'}>Moderator</option>
          </select>
        ` : ''}
        <button class="mr mbq" ?disabled=${this.busy === entry.userId} @click=${() => this.remove(entry)}>Remove</button>
        <button class="danger mbq" ?disabled=${this.busy === entry.userId} @click=${() => this.ban(entry)}>Ban</button>
      </span>
    `;
  }

  renderPeople(){
    if(!this.can.seeMembers) return html`<p class="tc-muted">Only members can see who is in this profile group.</p>`;
    const { members, total } = this.members;
    return html`
      ${members.map(entry => html`
        <k-profile-card class="mb" .card=${entry.person}>
          ${entry.role !== 'member' ? html`<small class="d-b tc-muted">${entry.role === 'owner' ? 'Owner' : 'Moderator'}</small>` : ''}
          ${this.manageControls(entry)}
        </k-profile-card>
      `)}
      ${total > PAGE_SIZE ? html`<k-pagination controls="simple" total-items=${total} items-per-page=${PAGE_SIZE} page=${this.page} @page-change=${this.onPage}></k-pagination>` : ''}
    `;
  }

  renderRequests(){
    if(!this.requests.length) return html`<p class="tc-muted">Nobody is waiting to join.</p>`;
    return this.requests.map(entry => html`
      <k-profile-card class="mb" .card=${entry.person}>
        <span slot="actions" class="d-f">
          <button class="primary mr mbq" ?disabled=${this.busy === entry.userId} @click=${() => this.approve(entry, true)}>Approve</button>
          <button class="mbq" ?disabled=${this.busy === entry.userId} @click=${() => this.approve(entry, false)}>Decline</button>
        </span>
      </k-profile-card>
    `);
  }

  renderInvitations(){
    return html`
      <form @submit=${this.inviteByUsername} class="mb">
        <label class="d-b mbq" for="pg-invite-username">Invite by username
          <small class="d-b tc-muted">Their exact username, for example sam_42. They are told, and choose whether to join.</small>
        </label>
        <input id="pg-invite-username" class="full mb" type="text" autocomplete="off" .value=${this.username} @input=${event => { this.username = event.target.value; }}>
        <button class="primary" type="submit" ?disabled=${!this.username.trim() || this.busy === 'invite'}><k-icon name="person_add"></k-icon> Send invitation</button>
      </form>

      ${this.friends.available && this.friends.people.length ? html`
        <h3 class="mt">Invite a friend</h3>
        ${this.friends.people.map(card => html`
          <k-profile-card class="mb" .card=${card}>
            <button slot="actions" class="mbq" ?disabled=${this.busy === 'invite'} @click=${() => this.invite({ userId: card.id })}>Invite</button>
          </k-profile-card>
        `)}
      ` : ''}

      <h3 class="mt">Waiting for an answer</h3>
      ${this.invited.length ? this.invited.map(entry => html`
        <k-profile-card class="mb" .card=${entry.person}>
          <button slot="actions" class="mbq" ?disabled=${this.busy === entry.userId} @click=${() => this.cancelInvitation(entry)}>Cancel invitation</button>
        </k-profile-card>
      `) : html`<p class="tc-muted">No invitations are waiting.</p>`}
    `;
  }

  renderBanned(){
    if(!this.banned.length) return html`<p class="tc-muted">Nobody is banned.</p>`;
    return this.banned.map(entry => html`
      <k-profile-card class="mb" .card=${entry.person}>
        <button slot="actions" class="mbq" ?disabled=${this.busy === entry.userId} @click=${() => this.unban(entry)}>Unban</button>
      </k-profile-card>
    `);
  }

  renderSettings(){
    const can = this.can;
    return html`
      <k-profile-group-form .profileGroup=${this.profileGroup} @profile-group-saved=${this.saved}></k-profile-group-form>

      ${can.transfer ? html`
        <h3 class="mt">Hand over</h3>
        <label class="d-b mbq" for="pg-new-owner">New owner
          <small class="d-b tc-muted">Choose a member. You become a moderator.</small>
        </label>
        <select id="pg-new-owner" class="full mb" .value=${this.newOwner} @change=${event => { this.newOwner = event.target.value; }}>
          <option value="">Choose a member</option>
          ${this.candidates.map(entry => html`<option value=${entry.userId} ?selected=${this.newOwner === entry.userId}>${entry.person.displayName}</option>`)}
        </select>
        <button class="mb" ?disabled=${!this.newOwner || this.busy === 'transfer'} @click=${this.handOver}>Hand over ownership</button>
      ` : ''}

      ${can.delete ? html`
        <h3 class="mt">Delete</h3>
        <p class="tc-muted">Everyone in the profile group is removed and its address is released. This cannot be undone.</p>
        <button class="danger" ?disabled=${this.busy === 'delete'} @click=${this.destroy}><k-icon name="delete"></k-icon> Delete profile group</button>
      ` : ''}
    `;
  }

  render(){
    if(this.status === 'loading') return html`<p class="tc-muted">Loading...</p>`;
    if(this.status === 'failed'){
      return this.message === 'signed-out'
        ? html`<p>Profile groups are for people with an account. <a href=${`/login?next=${encodeURIComponent(window.location.pathname)}`}>Log in</a> or <a href="/register">register</a> to see this one.</p>`
        : html`<p>${this.message}</p><p><a href="/profile/groups/">Back to profile groups</a></p>`;
    }

    const profileGroup = this.profileGroup;
    const can = this.can;
    const manager = can.manageMembers;
    const owner = profileGroup.ownerId ? this.members.members.find(entry => entry.userId === profileGroup.ownerId) : null;

    return html`
      <p class="mb0"><a href="/profile/groups/"><k-icon name="group"></k-icon> Profile groups</a></p>
      <h1 class="mb0">${profileGroup.name}</h1>
      <p class="tc-muted">
        ${profileGroup.visibility === 'public' ? html`<k-icon name="public"></k-icon>` : ''}
        ${profileGroup.visibility === 'private' ? html`<k-icon name="lock"></k-icon>` : ''}
        ${profileGroup.visibility === 'secret' ? html`<k-icon name="hide"></k-icon>` : ''}
        ${VISIBILITY[profileGroup.visibility]} &middot; ${profileGroup.memberCount} ${profileGroup.memberCount === 1 ? 'member' : 'members'} &middot; ${JOINING[profileGroup.joinPolicy]}
        ${owner ? html`&middot; Owner: ${owner.person.displayName}` : ''}
      </p>
      ${profileGroup.description ? profileGroup.description.split('\n').filter(Boolean).map(line => html`<p>${line}</p>`) : html`<p class="tc-muted">No description.</p>`}
      <div class="mb">${this.renderActions()}</div>

      <k-tabs>
        <k-tab for="people"><k-icon name="group"></k-icon> People</k-tab>
        ${manager ? html`<k-tab for="requests">Requests${this.requests.length ? ` (${this.requests.length})` : ''}</k-tab>` : ''}
        ${manager ? html`<k-tab for="invitations">Invitations</k-tab>` : ''}
        ${manager ? html`<k-tab for="banned">Banned</k-tab>` : ''}
        ${can.edit ? html`<k-tab for="settings"><k-icon name="settings"></k-icon> Settings</k-tab>` : ''}
        <k-tab-content name="people">${this.renderPeople()}</k-tab-content>
        ${manager ? html`<k-tab-content name="requests">${this.renderRequests()}</k-tab-content>` : ''}
        ${manager ? html`<k-tab-content name="invitations">${this.renderInvitations()}</k-tab-content>` : ''}
        ${manager ? html`<k-tab-content name="banned">${this.renderBanned()}</k-tab-content>` : ''}
        ${can.edit ? html`<k-tab-content name="settings">${this.renderSettings()}</k-tab-content>` : ''}
      </k-tabs>
    `;
  }
}

customElements.define('k-profile-group-view', ProfileGroupView);
