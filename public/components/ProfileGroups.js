import ShadowComponent from '/kempo-ui/components/ShadowComponent.js';
import { html } from '/kempo-ui/lit-all.min.js';
import Toast from '/kempo-ui/components/Toast.js';
import '/kempo-ui/components/Icon.js';
import '/kempo-ui/components/Tabs.js';
import '/profile/components/ProfileGroupCard.js';
import '/profile/components/ProfileGroupForm.js';
import { whoAmI } from '/profile/sdk.js';
import {
  listMyProfileGroups, listProfileGroups, joinProfileGroup, requestToJoinProfileGroup, leaveProfileGroup, respondToProfileGroupInvite,
} from '/profile/profile-groups-sdk.js';

/*
  /profile/groups/: the profile groups you are in, the invitations and requests waiting on you, the ones you can discover and join,
  and making a new one. A PROFILE group is a community of people; it is not one of kempo's user groups, which hold permissions.

  Nothing here decides what a person may do. Every button calls a route that decides again.
*/
export default class ProfileGroups extends ShadowComponent {
  static properties = {
    me: { state: true },
    loading: { state: true },
    mine: { state: true },
    found: { state: true },
    query: { state: true },
    searching: { state: true },
    busy: { state: true },
  };

  constructor(){
    super();
    this.me = null;
    this.loading = true;
    this.mine = [];
    this.found = null;
    this.query = '';
    this.searching = false;
    this.busy = '';
    this.searchTimer = null;
  }

  connectedCallback(){
    super.connectedCallback();
    this.refresh();
  }

  get usable(){
    return this.me?.signedIn && this.me.settings?.profileGroupsEnabled !== false && this.me.abilities?.viewProfileGroups;
  }

  /*
    Data
  */

  refresh = async () => {
    const [error, me] = await whoAmI();
    if(error){
      this.loading = false;
      return Toast.error(error.msg);
    }
    this.me = me;
    if(this.usable){
      await Promise.all([this.loadMine(), this.search()]);
    }
    this.loading = false;
  };

  loadMine = async () => {
    const [error, profileGroups] = await listMyProfileGroups();
    if(error) return Toast.error(error.msg);
    this.mine = profileGroups;
  };

  search = async () => {
    this.searching = true;
    const asked = this.query;
    const [error, data] = await listProfileGroups({ query: asked.trim(), limit: 30 });
    if(asked !== this.query) return;
    this.searching = false;
    if(error) return Toast.error(error.msg);
    this.found = data;
  };

  onQuery = (event) => {
    this.query = event.target.value;
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(this.search, 300);
  };

  /*
    Actions: each calls a route that decides again, says what happened, and reloads what changed
  */

  act = async (key, work, done) => {
    this.busy = key;
    const [error] = await work();
    this.busy = '';
    if(error) return Toast.error(error.msg);
    Toast.success(done);
    await Promise.all([this.loadMine(), this.search()]);
  };

  join = profileGroup => this.act(profileGroup.id, () => joinProfileGroup(profileGroup.id), `You joined ${profileGroup.name}`);
  request = profileGroup => this.act(profileGroup.id, () => requestToJoinProfileGroup(profileGroup.id), `You asked to join ${profileGroup.name}`);
  withdraw = profileGroup => this.act(profileGroup.id, () => leaveProfileGroup(profileGroup.id), 'Your request was withdrawn');
  accept = profileGroup => this.act(profileGroup.id, () => respondToProfileGroupInvite(profileGroup.id, true), `You joined ${profileGroup.name}`);
  decline = profileGroup => this.act(profileGroup.id, () => respondToProfileGroupInvite(profileGroup.id, false), 'Invitation declined');

  created = (event) => {
    window.location.href = `/profile/groups/${encodeURIComponent(event.detail.profileGroup.slug)}`;
  };

  /*
    Drawing
  */

  button(profileGroup, label, action, { primary = false } = {}){
    return html`<button class="${primary ? 'primary ' : ''}mbq" ?disabled=${this.busy === profileGroup.id} @click=${() => action(profileGroup)}>${label}</button>`;
  }

  /* The buttons for a profile group in the discover list, from what the server says this person may do */
  discoverActions(profileGroup){
    if(profileGroup.you?.status === 'member') return html`<a class="btn mbq" href="/profile/groups/${encodeURIComponent(profileGroup.slug)}">Open</a>`;
    if(profileGroup.you?.status === 'requested') return this.button(profileGroup, 'Withdraw request', this.withdraw);
    if(profileGroup.can.answerInvitation) return html`${this.button(profileGroup, 'Accept invitation', this.accept, { primary: true })}${this.button(profileGroup, 'Decline', this.decline)}`;
    if(profileGroup.can.join) return this.button(profileGroup, html`<k-icon name="add"></k-icon> Join`, this.join, { primary: true });
    if(profileGroup.can.request) return this.button(profileGroup, 'Ask to join', this.request, { primary: true });
    return '';
  }

  renderMine(){
    const invited = this.mine.filter(profileGroup => profileGroup.you.status === 'invited');
    const waiting = this.mine.filter(profileGroup => profileGroup.you.status === 'requested');
    const member = this.mine.filter(profileGroup => profileGroup.you.status === 'member');

    return html`
      ${invited.length ? html`
        <h2>Invitations</h2>
        ${invited.map(profileGroup => html`
          <k-profile-group-card .profileGroup=${profileGroup}>
            ${this.button(profileGroup, 'Accept', this.accept, { primary: true })}
            ${this.button(profileGroup, 'Decline', this.decline)}
          </k-profile-group-card>
        `)}
      ` : ''}
      ${waiting.length ? html`
        <h2>Waiting for approval</h2>
        ${waiting.map(profileGroup => html`
          <k-profile-group-card .profileGroup=${profileGroup}>${this.button(profileGroup, 'Withdraw request', this.withdraw)}</k-profile-group-card>
        `)}
      ` : ''}
      <h2>Your profile groups</h2>
      ${member.length
        ? member.map(profileGroup => html`<k-profile-group-card .profileGroup=${profileGroup}>${profileGroup.you.role !== 'member' ? html`<span class="tc-muted">You are the ${profileGroup.you.role}</span>` : ''}</k-profile-group-card>`)
        : html`<p class="tc-muted">You are not in any profile group yet. Find one in Discover${this.me.abilities.createProfileGroups ? ', or create your own' : ''}.</p>`}
    `;
  }

  renderDiscover(){
    return html`
      <label class="d-b mbq" for="pg-search">Search
        <small class="d-b tc-muted">By name, address or description. Secret profile groups are not listed unless you are in them or invited.</small>
      </label>
      <input id="pg-search" class="full mb" type="search" autocomplete="off" .value=${this.query} @input=${this.onQuery}>
      ${this.found === null ? html`<p class="tc-muted">Loading...</p>` : ''}
      ${this.found && !this.found.profileGroups.length ? html`<p class="tc-muted">${this.query.trim() ? 'No profile groups match that search.' : 'There are no profile groups yet.'}</p>` : ''}
      ${(this.found?.profileGroups || []).map(profileGroup => html`<k-profile-group-card .profileGroup=${profileGroup}>${html`<span slot="actions">${this.discoverActions(profileGroup)}</span>`}</k-profile-group-card>`)}
      ${this.found && this.found.total > this.found.profileGroups.length ? html`<p class="tc-muted">Showing ${this.found.profileGroups.length} of ${this.found.total}. Search to narrow them down.</p>` : ''}
    `;
  }

  render(){
    if(this.loading) return html`<p class="tc-muted">Loading...</p>`;
    if(!this.me?.signedIn){
      return html`<p>Profile groups are for people with an account. <a href="/login?next=/profile/groups/">Log in</a> or <a href="/register">register</a> to join them.</p>`;
    }
    if(this.me.settings?.profileGroupsEnabled === false) return html`<p>Profile groups are turned off on this site.</p>`;
    if(!this.me.abilities?.viewProfileGroups) return html`<p>You do not have permission to see profile groups.</p>`;

    const canCreate = this.me.abilities.createProfileGroups;
    return html`
      <k-tabs>
        <k-tab for="mine"><k-icon name="group"></k-icon> My profile groups</k-tab>
        <k-tab for="discover"><k-icon name="search"></k-icon> Discover</k-tab>
        ${canCreate ? html`<k-tab for="create"><k-icon name="add"></k-icon> Create</k-tab>` : ''}
        <k-tab-content name="mine">${this.renderMine()}</k-tab-content>
        <k-tab-content name="discover">${this.renderDiscover()}</k-tab-content>
        ${canCreate ? html`<k-tab-content name="create"><k-profile-group-form @profile-group-saved=${this.created}></k-profile-group-form></k-tab-content>` : ''}
      </k-tabs>
    `;
  }
}

customElements.define('k-profile-groups', ProfileGroups);
