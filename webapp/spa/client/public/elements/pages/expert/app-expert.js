import { LitElement } from 'lit';
import {render} from "./app-expert.tpl.js";

// sets globals Mixin and EventInterface
import {Mixin, LitCorkUtils} from "@ucd-lib/cork-app-utils";

import '@ucd-lib/theme-elements/ucdlib/ucdlib-md/ucdlib-md.js';
import "@ucd-lib/theme-elements/ucdlib/ucdlib-icon/ucdlib-icon";
import '../../utils/app-icons.js';
import '../../components/modal-overlay.js';
import '../../components/app-request-change-modal.js';

import Citation from '../../../lib/utils/citation.js';
import utils from '../../../lib/utils';

export default class AppExpert extends Mixin(LitElement)
  .with(LitCorkUtils) {

  static get properties() {
    return {
      expertId : { type : String },
      expert : { type : Object },
      expertName : { type : String },
      introduction : { type : String },
      researchInterests : { type : String },
      showMoreAboutMeLink : { type : Boolean },
      truncateIntroduction : { type : Boolean },
      truncateResearchInterests : { type : Boolean },
      roles : { type : Array },
      orcId : { type : String },
      scopusIds : { type : Array },
      researcherId : { type : String },
      websites : { type : Array },
      citations : { type : Array },
      citationsDisplayed : { type : Array },
      featuredCitations : { type : Array },
      grants : { type : Array },
      grantsActiveDisplayed : { type : Array },
      grantsCompletedDisplayed : { type : Array },
      totalGrants : { type : Number },
      totalCitations : { type : Number },
      hiddenGrants : { type : Number },
      hiddenCitations : { type : Number },
      canEdit : { type : Boolean },
      isAdmin : { type : Boolean },
      modalTitle : { type : String },
      modalSaveText : { type : String },
      modalContent : { type : String },
      modalAction : { type : String },
      showModal : { type : Boolean },
      hideCancel : { type : Boolean },
      hideSave : { type : Boolean },
      hideOK : { type : Boolean },
      hideOaPolicyLink : { type : Boolean },
      errorMode : { type : Boolean },
      showRequestChangeModal : { type : Boolean },
      requestChangeCitation : { type : String },
      requestChangeType : { type : String },
      grantsPerPage : { type : Number },
      worksPerPage : { type : Number },
      expertEditing : { type : String },
      hideEdit : { type : Boolean },
      isVisible : { type : Boolean },
      elementsUserId : { type : String },
      hideAvailability : { type : Boolean },
      collabProjects : { type : Boolean },
      commPartner : { type : Boolean },
      industProjects : { type : Boolean },
      mediaInterviews : { type : Boolean },
      lastUpdated : { type : String },
      refreshingProfileData : { type : Boolean },
      dagsterHealthy : { type : Boolean },
      failedUpdates : { type : Array }
    }
  }

  constructor() {
    super();
    this._injectModel('AppStateModel', 'ExpertModel', 'DagsterModel');

    this.expertId = '';
    this._reset();

    this._profileSyncIntervalId = null;
    this._dagsterHealthIntervalId = null;

    this.render = render.bind(this);
  }

  async firstUpdated() {
    this._onAppStateUpdate(await this.AppStateModel.get());
  }

  /**
   * @method _onAppStateUpdate
   * @description bound to AppStateModel app-state-update event
   *
   * @return {Object} e
   */
  async _onAppStateUpdate(e) {
    this.expertEditing = utils.getCookie('editingExpertId');

    if( e.location.page !== 'expert' ) {
      clearInterval(this._profileSyncIntervalId);
      clearTimeout(this._dagsterHealthIntervalId);
      this._profileSyncIntervalId = null;
      this._dagsterHealthIntervalId = null;
      this.refreshingProfileData = false;
      return;
    }

    let expertId = e.location.pathname.substr(1);

    // Always re-read failed-update banners on arrival, even when nothing below warrants a
    // full expert re-fetch - a failed update tracked on the edit page (e.g. a CDL failure
    // with no eligible force action) doesn't set modifiedWorks/modifiedGrants, since no
    // visible data actually changed, so it would otherwise never trigger the checks below.
    if( expertId ) this.failedUpdates = await utils.getFailedUpdates(expertId);

    if( APP_CONFIG.user?.loggedIn && (APP_CONFIG.user.expertId === expertId || this.isAdmin) ) {
      await this._checkDagsterHealthLoop();

      try {
        await this._updateProfileLastUpdated();
      } catch (e) {
        // ignore errors from profile last-updated refresh for this view
      }
    }

    let modified = e.modifiedWorks || e.modifiedGrants;
    if( expertId === this.expertId && !modified ) {
      utils.setPageTitle(this.expertName);
      return;
    }

    this._reset();
    utils.setPageTitle();

    if( (this.expertEditing === expertId && expertId.length > 0) || APP_CONFIG.user?.expertId === expertId ) this.canEdit = true;
    if( !this.isAdmin && APP_CONFIG.user?.expertId !== expertId) this.canEdit = false;

    try {
      let expert = await this.ExpertModel.get(expertId, '', utils.getExpertApiOptions({ favouriteWorksFirst : true }), this.canEdit);
      if( expert.state === 'error' || (!this.isAdmin && !this.isVisible) ) throw new Error();

      this._onExpertUpdate(expert, this.canEdit);
    } catch (error) {
      this.logger.warn('expert ' + expertId + ' not found, throwing 404');

      this.dispatchEvent(
        new CustomEvent("show-404", {})
      );
    }

       
  }

  /**
   * @method _onExpertUpdate
   * @description bound to ExpertModel expert-update event
   *
   * @return {Object} e
   * @return {Boolean} modified
   */
  async _onExpertUpdate(e, modified=false) {
    if( e.state !== 'loaded' ) return;
    if( this.AppStateModel.location.page !== 'expert' ) return;

    if( e.expertId === this.expertId && !modified ) return;
    if( e.id.includes('/works-download') || e.id.includes('/grants-download') ) return;

    this.expertId = e.expertId;
    this.expert = JSON.parse(JSON.stringify(e.payload));
    this.canEdit = APP_CONFIG.user.expertId === this.expertId || utils.getCookie('editingExpertId') === this.expertId;
    this.failedUpdates = await utils.getFailedUpdates(this.expertId);

    this.isVisible = this.expert['is-visible'];

    // update page data
    let graphRoot = (this.expert['@graph'] || []).filter(item => item['@id'] === this.expertId)[0];
    this.elementsUserId = graphRoot.identifier?.filter(i => i.includes('ark:/87287/d7mh2m/user'))?.[0]?.split('/')?.pop() || '';

    this.expertName = graphRoot.hasName?.given + (graphRoot.hasName?.middle ? ' ' + graphRoot.hasName.middle : '') + ' ' + graphRoot.hasName?.family;
    utils.setPageTitle(this.expertName);

    // max 500 characters, unless 'show me more' is clicked
    this.introduction = graphRoot.overview || '';
    this.researchInterests = graphRoot.researchInterests || '';

    this.showMoreAboutMeLink = this.introduction.length + this.researchInterests.length > 500;
    this.truncateIntroduction = this.introduction.length > 500;
    this.truncateResearchInterests = this.introduction.length + this.researchInterests.length > 500;

    // title or dept may be hidden for privacy
    this.roles = [].concat(graphRoot.contactInfo || []).filter(c => c['isPreferred'] === true && (c.hasTitle || c.hasOrganizationalUnit)).map(c => {

      let emails = [];
      if( c.hasEmail && Array.isArray(c.hasEmail) ) {
        emails = c.hasEmail;
      } else if( c.hasEmail ) {
        emails = [c.hasEmail];
      }
      emails = emails.map(email => email.replace('mailto:', ''));

      return {
        title : c.hasTitle?.prefLabel || c.hasTitle?.name,
        department : c.hasOrganizationalUnit?.prefLabel || c.hasOrganizationalUnit?.name,
        emails,
        websiteUrl : c.hasURL?.['url'],
        rank : c.rank
      }
    });
    this.roles.sort((a, b) => a.rank - b.rank);

    // if all emails match, only show email under the last role
    let uniqueEmails = [...new Set(this.roles.flatMap(role => role.emails))];
    if( uniqueEmails.length === 1 ) {
      for( let i = 0; i < this.roles.length - 1; i++ ) {
        this.roles[i].emails = [];
      }
      this.roles[this.roles.length - 1].emails = uniqueEmails;
    }

    this.orcId = graphRoot.orcidId;
    this.scopusIds = Array.isArray(graphRoot.scopusId) ? graphRoot.scopusId : [graphRoot.scopusId];
    this.researcherId = graphRoot.researcherId;

    let websites = graphRoot.contactInfo?.filter(c => (!c['isPreferred'] || c['isPreferred'] === false) && c['rank'] === 20 && c.hasURL);
    websites.forEach(w => {
      if( !Array.isArray(w.hasURL) ) w.hasURL = [w.hasURL];

      // create 'name' label with abbrev url if not present
      w.hasURL.forEach(url => {
        if( !url.name ) {
          // remove http(s)://, www., and trailing slashes
          url.name = url.url?.replace(/^(http:\/\/|https:\/\/)|www\.|\/*$/g, '');
        }

        try {
          // also set custom icon depending on type of website
          if( url['@type'].includes('URL_googlescholar') ) {
            url.icon = 'fa-google-scholar';
          } else if( url['@type'].includes('URL_researchgate') ) {
            url.icon = 'fa-researchgate';
          } else if( url['@type'].includes('URL_linkedin') ) {
            url.icon = 'fa-linkedin';
          } else if( url['@type'].includes('URL_twitter') ) {
            url.icon = 'fa-x-twitter';
          } else if( url['@type'].includes('URL_mendeley') ) {
            url.icon = 'fa-mendeley';
          } else if( url['@type'].includes('URL_rssfeed') ) {
            url.icon = 'fa-square-rss';
          } else if( url['@type'].includes('URL_figshare') ) {
            url.icon = 'ai-figshare';
          }
        } catch(e) {
          this.logger.warn('error setting website icon', e);
        }
      });

      this.websites.push(...w.hasURL);
    });

    await this._loadCitations();

    this.totalCitations = this.expert?.totals?.works || 0;
    this.hiddenCitations = this.expert?.totals?.hiddenWorks || 0;

    let grants = JSON.parse(JSON.stringify((this.expert['@graph'] || []).filter(g => g['@type'].includes('Grant'))));
    this.totalGrants = this.expert?.totals?.grants || 0;
    this.hiddenGrants = this.expert?.totals?.hiddenGrants || 0;

    this.grants = utils.parseGrants(this.expertId, grants);

    this.grantsActiveDisplayed = (this.grants.filter(g => !g.completed) || []).slice(0, this.grantsPerPage);
    this.grantsCompletedDisplayed = (this.grants.filter(g => g.completed) || []).slice(0, this.grantsPerPage - this.grantsActiveDisplayed.length);

    // availability
    let availLabels = {
      collab : 'Collaborative projects',
      community : 'Community partnerships',
      industry : 'Industry Projects',
      media : 'Media enquiries'
    };

    if( !graphRoot.hasAvailability ) graphRoot.hasAvailability = [];
    if( !Array.isArray(graphRoot.hasAvailability) ) graphRoot.hasAvailability = [graphRoot.hasAvailability];

    this.collabProjects = graphRoot.hasAvailability.some(a => a.prefLabel === availLabels.collab);
    this.commPartner = graphRoot.hasAvailability.some(a => a.prefLabel === availLabels.community);
    this.industProjects = graphRoot.hasAvailability.some(a => a.prefLabel === availLabels.industry);
    this.mediaInterviews = graphRoot.hasAvailability.some(a => a.prefLabel === availLabels.media);
    this.hideAvailability = (!this.collabProjects && !this.commPartner && !this.industProjects && !this.mediaInterviews && !this.canEdit);
  }

  /**
   * @method _reset
   * @description clear all page data, called on connected and when expertId changes
   */
  _reset() {
    let acExpertId = APP_CONFIG.user?.expertId;
    let editingExpertId = utils.getCookie('editingExpertId');

    this.expert = {};
    this.expertName = '';
    this.introduction = '';
    this.showMoreAboutMeLink = false;
    this.truncateIntroduction = false;
    this.truncateResearchInterests = false;
    this.roles = [];
    this.orcId = '';
    this.scopusIds = [];
    this.researcherId = '';
    this.websites = [];
    this.citations = [];
    this.citationsDisplayed = [];
    this.featuredCitations = [];
    this.grants = [];
    this.grantsActiveDisplayed = [];
    this.grantsCompletedDisplayed = [];
    this.totalGrants = 0;
    this.totalCitations = 0;
    this.hiddenGrants = 0;
    this.hiddenCitations = 0;
    this.canEdit = (acExpertId === this.expertId || (editingExpertId === this.expertId && this.expertId.length > 0));
    this.modalTitle = '';
    this.modalSaveText = '';
    this.modalContent = '';
    this.showModal = false;
    this.hideCancel = false;
    this.hideSave = false;
    this.hideOK = false;
    this.hideOaPolicyLink = false;
    this.errorMode = false;
    this.showRequestChangeModal = false;
    this.requestChangeCitation = '';
    this.requestChangeType = '';
    this.grantsPerPage = 5;
    this.worksPerPage = 10;
    this.isAdmin = (APP_CONFIG.user?.roles || []).includes('admin');
    this.modalAction = '';
    this.isVisible = true;
    this.elementsUserId = '';
    this.hideAvailability = true;
    this.collabProjects = false;
    this.commPartner = false;
    this.industProjects = false;
    this.mediaInterviews = false;
    this.refreshingProfileData = false;
    this.failedUpdates = [];
    if( !this.expertEditing ) {
      this.expertEditing = '';
      this.hideEdit = (
        (!this.isAdmin && acExpertId && acExpertId !== this.expertId) ||
        (editingExpertId && editingExpertId !== this.expertId) ||
        !this.isAdmin
      );
    }
  }

  /**
   * @method toggleAdminUi
   * @description toggle admin ui based on user expertId
   *
  */
  toggleAdminUi() {
    this.canEdit = (APP_CONFIG.user?.expertId === this.expertId || utils.getCookie('editingExpertId') === this.expertId);
  }

  _showMoreAboutMeClick(e) {
    this.showMoreAboutMeLink = false;
    this.truncateIntroduction = false;
    this.truncateResearchInterests = false;
  }

  /**
   * @method _loadCitations
   * @description load citations for expert async
   *
   * @param {Boolean} all load all citations, not just first 10, used for downloading all citations
   * @param {Object} apiResponse optional response from ExpertModel.get
   * @param {Boolean} isDownload indicate if this is a download request, to include favourites, and not reset local data
   */
  async _loadCitations(all=false, apiResponse={}, isDownload=false) {
    let citations = all ? JSON.parse(JSON.stringify((apiResponse['@graph'] || []).filter(g => g.issued))) : JSON.parse(JSON.stringify((this.expert['@graph'] || []).filter(g => g.issued)));

    citations = citations.map(c => {
      let citation = { ...c };
      citation.title = Array.isArray(citation.title) ? citation.title.join(' | ') : citation.title;
      citation.author = Array.isArray(citation.author) ? citation.author : [citation.author];
      return citation;
    });

    if( !all && !isDownload ) this.citations = citations;

    let citationResults = all ? await Citation.generateCitations(citations) : await Citation.generateCitations(this.citations.slice(0, this.worksPerPage));
    citationResults = citationResults.map(c => c.value || c.reason?.data);

    let featuredCitations = citationResults.filter(c => c.relatedBy && Array.isArray(c.relatedBy)
        ? c.relatedBy.some(rel => rel['ucdlib:favourite'] === true)
        : c.relatedBy && c.relatedBy['ucdlib:favourite'] === true
      );

    if( featuredCitations.length ) {
      // ensure sorted by year descending
      featuredCitations.sort((a, b) => {
        let aYear = Array.isArray(a.issued) ? a.issued[0] : a.issued.split('-')[0];
        let bYear = Array.isArray(b.issued) ? b.issued[0] : b.issued.split('-')[0];
        return bYear - aYear;
      });

      // featuredCitations = featuredCitations.slice(0, 10);

      if( !isDownload ) citationResults = citationResults.filter(c => !featuredCitations.includes(c));
      citationResults.sort((a, b) => {
        let aYear = Array.isArray(a.issued) ? a.issued[0] : a.issued.split('-')[0];
        let bYear = Array.isArray(b.issued) ? b.issued[0] : b.issued.split('-')[0];
        return bYear - aYear;
      });
    }

    // also remove issued date from citations if not first displayed on page from that year
    let lastPrintedYear;
    citationResults.forEach((cite, i) => {
      if( !Array.isArray(cite.issued) ) cite.issued = cite.issued.split('-');
      let newIssueDate = cite.issued?.[0];
      if( i > 0 && ( newIssueDate === citationResults[i-1].issued?.[0] || lastPrintedYear === newIssueDate ) ) {
        delete cite.issued;
        lastPrintedYear = newIssueDate;
      }
    });

    // make sure container-title is a single string
    citationResults.forEach(cite => {
      if( Array.isArray(cite['container-title']) ) cite['container-title'] = cite['container-title'][0];
    });

    if( all ) return citationResults;

    if( !isDownload ) {
      this.citationsDisplayed = citationResults;
      this.featuredCitations = featuredCitations;
      this.requestUpdate();
    }
  }

  /**
   * @method _downloadWorks
   * @description bound to click events of download button in works list. download .ris file of all works
   *
   * @param {Object} e click|keyup event
   */
  async _downloadWorks(e) {
    e.preventDefault();

    let res = await this.ExpertModel.get(
      this.expertId,
      '/works-download', // subpage
      utils.getExpertApiOptions({
        includeGrants : false,
        worksSize : 10000,
        includeHidden : false
      }),
      true
    );

    let allCitations = await this._loadCitations(true, res.payload, true);

    let text = allCitations.map(c => c.ris).join('\n');
    let blob = new Blob([text], { type: 'text/plain;charset=utf-8;' });
    let url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', 'works.ris');
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    if( window.gtag ) gtag('event', 'citation_download', {});
    this.logger.info('all citations downloaded for expert', { expertId : this.expertId, ris : text });
  }

  /**
   * @method _downloadGrants
   * @description bound to click events of download button in grants list. download csv file of all grants
   *
   * @param {Object} e click|keyup event
   */
  async _downloadGrants(e) {
    e.preventDefault();

    let res = await this.ExpertModel.get(
      this.expertId,
      '/grants-download', // subpage
      utils.getExpertApiOptions({
        includeWorks : false,
        grantsSize : 10000,
        includeHidden : false
      }),
      true
    );

    let allGrants = JSON.parse(JSON.stringify((res?.payload?.['@graph'] || []).filter(g => g['@type'].includes('Grant'))));
    allGrants = utils.parseGrants(this.expertId, allGrants);

    let body = [];
    allGrants.forEach(grant => {
      body.push([
        '"' + (grant.name || '') + '"',                               // Title
        '"' + (grant.awardedBy || '') + '"',                          // Funding Agency
        '"' + (grant.sponsorAwardId || '') + '"',                     // Grant id {the one given by the agency, not ours}
        '"' + (grant.dateTimeInterval?.start?.dateTime || '') + '"',  // Start date
        '"' + (grant.dateTimeInterval?.end?.dateTime || '') + '"',    // End date
        '"' + grant.types.join(', ') + '"',                           // Type of Grant
        '"' + (grant.role || '') + '"',                               // Role of Grant
        '"' + grant.contributors.map(c => c.name).join('; ') + '"',   // List of contributors (CoPIs)
      ]);
    });

    if( !body.length ) return;

    let headers = ['Title', 'Funding Agency', 'Grant Id', 'Start Date', 'End Date', 'Type of Grant', 'Role', 'List of PIs and CoPIs'];
    let text = headers.join(',') + '\n';
    body.forEach(row => {
      text += row.join(',') + '\n';
    });

    let blob = new Blob([text], { type: 'text/csv;charset=utf-8;' });
    let url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', 'grants.csv');
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    if( window.gtag ) gtag('event', 'grant_download', {});
    this.logger.info('all grants downloaded for expert', { expertId : this.expertId, csv : body });
  }

  /**
   * @method _seeAllGrants
   * @description load page to list all grants
   */
  _seeAllGrants(e) {
    e.preventDefault();

    this.AppStateModel.setLocation('/'+this.expertId+'/grants');
  }

  /**
   * @method _seeAllWorks
   * @description load page to list all works
   */
  _seeAllWorks(e) {
    e.preventDefault();
    this.AppStateModel.setLocation('/'+this.expertId+'/works');
  }

  /**
   * @method _onSave
   * @description modal save, only used when hiding expert
   */
  async _onSave(e) {
    this.showModal = false;

    if( this.isAdmin && this.modalAction === 'hide-expert' ) {
      this.dispatchEvent(new CustomEvent("loading", {}));
      try {
        let res = await this.DagsterModel.updateExpertVisibility(this.expertId, false);
        utils.pollAdminUpdateJobs(res, runId => this.DagsterModel.getLastRunForId(runId), {
          label: 'expert visibility (hide)',
          onComplete: async (status, stepStats) => {
            await utils.trackFailedUpdate(this.expertId, { type: 'expert', name: '', action: 'hide-expert', stepStats });
            this.dispatchEvent(new CustomEvent("loaded", {}));
            if( utils.hasCdlStepFailed(stepStats) ) {
              this._showUpdateError('Expert visibility could not be updated.', '', 'Expert visibility could not be updated.');
              return;
            }
            this.isVisible = false;

            if( window.gtag ) {
              gtag('event', 'expert_is_visible', {
                'description': 'expert ' + this.expertId + ' hidden',
                'expertId': this.expertId,
                'fatal': false
              });
            }
            this.logger.info('expert hidden', { expertId : this.expertId });
          }
        });
      } catch (error) {
        this.dispatchEvent(new CustomEvent("loaded", {}));
        this._showUpdateError('Expert visibility could not be updated.', '', 'Expert visibility could not be updated.');

        if( window.gtag ) {
          gtag('event', 'expert_is_visible', {
            'description': 'attempted to hide expert ' + this.expertId + ' but failed',
            'expertId': this.expertId,
            'fatal': false
          });
        }
        this.logger.error('failed to hide expert', { expertId : this.expertId });
      }
    } else if( this.modalAction === 'delete-expert' ) {
      this.dispatchEvent(new CustomEvent("loading", {}));
      try {
        let res = await this.DagsterModel.deleteExpert(this.expertId);
        utils.pollAdminUpdateJobs(res, runId => this.DagsterModel.getLastRunForId(runId), {
          label: 'expert delete',
          onComplete: async (status, stepStats) => {
            await utils.trackFailedUpdate(this.expertId, { type: 'expert', name: '', action: 'delete-expert', stepStats });
            this.dispatchEvent(new CustomEvent("loaded", {}));
            if( utils.hasCdlStepFailed(stepStats) ) {
              this._showUpdateError('Expert profile could not be updated.', '', 'Remove my profile from Aggie Experts', {
                run: () => this.DagsterModel.forceDeleteExpert(this.expertId),
                onSuccess: () => {
                  utils.markFailedUpdateForced(this.expertId, { type: 'expert', name: '' });
                  // returned URL is only navigated to once the user dismisses the modal's
                  // success screen (see app-request-change-modal.js's _onCancel)
                  return '/auth/logout';
                }
              });
              return;
            }

            if( window.gtag ) {
              gtag('event', 'expert_delete', {
                'description': 'expert ' + this.expertId + ' deleted',
                'expertId': this.expertId,
                'fatal': false
              });
            }
            this.logger.info('expert deleted', { expertId : this.expertId });

            // logout/redirect to home page after deleting expert
            window.location.replace('/auth/logout');
          }
        });
      } catch (error) {
        this.dispatchEvent(new CustomEvent("loaded", {}));
        this._showUpdateError('Expert profile could not be updated.', '', 'Remove my profile from Aggie Experts');

        if( window.gtag ) {
          gtag('event', 'expert_delete', {
            'description': 'attempted to delete expert ' + this.expertId + ' but failed',
            'expertId': this.expertId,
            'fatal': false
          });
        }
        this.logger.error('failed to delete expert', { expertId : this.expertId });
      }

    } else if( this.modalAction === 'edit-websites' || this.modalAction === 'edit-about-me' ) {
      let elementsEditMode = APP_CONFIG.user.expertId === this.expertId ? '&em=true' : '';
      window.open(`https://oapolicy.universityofcalifornia.edu${this.elementsUserId.length > 0 ? '/userprofile.html?uid=' + this.elementsUserId + elementsEditMode : ''}`, '_blank');
    } else if( this.modalAction === 'edit-roles' ) {
      window.open('https://org.ucdavis.edu/odr/', '_blank');
    } else if( this.modalAction === 'edit-availability' ) {
      // save availability to cdl
      this.dispatchEvent(new CustomEvent("loading", {}));
      try {
        let collabProjects = e.currentTarget?.shadowRoot?.querySelector('#collab-projects')?.checked || false;
        let commPartner = e.currentTarget?.shadowRoot?.querySelector('#comm-partner')?.checked || false;
        let industProjects = e.currentTarget?.shadowRoot?.querySelector('#indust-projects')?.checked || false;
        let mediaInterviews = e.currentTarget?.shadowRoot?.querySelector('#media-interviews')?.checked || false;

        let openTo = {
          collabProjects,
          commPartner,
          industProjects,
          mediaInterviews
        };
        let prevOpenTo = {
          collabProjects : this.collabProjects,
          commPartner : this.commPartner,
          industProjects : this.industProjects,
          mediaInterviews : this.mediaInterviews
        };
        let labels = utils.buildAvailabilityPayload(openTo, prevOpenTo);

        let selectedAvailabilityLabels = [];
        if( collabProjects ) selectedAvailabilityLabels.push('Collaborative Projects');
        if( commPartner ) selectedAvailabilityLabels.push('Community Partnerships');
        if( industProjects ) selectedAvailabilityLabels.push('Industry Projects');
        if( mediaInterviews ) selectedAvailabilityLabels.push('Media Interviews');
        let availabilityName = selectedAvailabilityLabels.join(', ') || 'Availability';

        let res = await this.DagsterModel.updateExpertAvailability(this.expertId, labels);
        utils.pollAdminUpdateJobs(res, runId => this.DagsterModel.getLastRunForId(runId), {
          label: 'expert availability',
          onComplete: async (status, stepStats) => {
            await utils.trackFailedUpdate(this.expertId, { type: 'availability', name: availabilityName, action: 'update-availability', stepStats });
            this.failedUpdates = await utils.getFailedUpdates(this.expertId);
            if( utils.hasCdlStepFailed(stepStats) ) {
              this.dispatchEvent(new CustomEvent("loaded", {}));
              this._showUpdateError('Availability settings could not be updated.', availabilityName, 'Availability settings could not be updated.');
              return;
            }
            this.collabProjects = collabProjects;
            this.commPartner = commPartner;
            this.industProjects = industProjects;
            this.mediaInterviews = mediaInterviews;
            this.hideAvailability = (!this.collabProjects && !this.commPartner && !this.industProjects && !this.mediaInterviews && !this.canEdit);
            this.dispatchEvent(new CustomEvent("loaded", {}));
          }
        });

        if( window.gtag ) {
          gtag('event', 'expert_availability_change', {
            'description': 'expert ' + this.expertId + ' availablity label change',
            'expertId': this.expertId,
            'fatal': false
          });
        }

      } catch (error) {
        this.dispatchEvent(new CustomEvent("loaded", {}));

        this._showUpdateError('Availability settings could not be updated.', '', 'Availability settings could not be updated.');

        if( window.gtag ) {
          gtag('event', 'expert_availability_change', {
            'description': 'attempted to change availability labels for expert ' + this.expertId + ' but failed',
            'expertId': this.expertId,
            'fatal': false
          });
        }
      }
    }

    this.modalAction = '';
  }

  /**
   * @method _showUpdateError
   * @description show an error modal. Only includes a contact-us link (and captures a
   * forceAction to replay) when forceAction is provided; otherwise the update simply
   * cannot be completed while CDL is down, with no bypass offered.
   * Stores citation context for the request-change modal.
   *
   * @param {String} errorMessage - sentence displayed in the modal body, e.g. "Availability settings could not be updated."
   * @param {String} citationText - text stored for the request-change form (not shown in this modal)
   * @param {String} changeType - pre-selected value for the request-change dropdown
   * @param {Object} [forceAction] - action to replay via the CDL-bypass force job if the user clicks "contact us"
   * @param {Function} forceAction.run - launches the force job, returns the launchRun response
   * @param {Function} forceAction.onSuccess - applies local state once the force job succeeds
   */
  _showUpdateError(errorMessage, citationText, changeType, forceAction=null) {
    this.requestChangeCitation = citationText;
    this.requestChangeType = changeType;
    this._pendingForceAction = forceAction;

    this.modalTitle = 'Update Failed';
    this.modalSaveText = '';
    this.modalContent = `
      <p>${errorMessage} Please try again later.</p>
      ${forceAction ? '<p>For urgent changes, <a href="#" class="contact-link">contact us</a>.</p>' : ''}
    `;
    this.showModal = true;
    this.hideCancel = true;
    this.hideSave = true;
    this.hideOK = false;
    this.hideOaPolicyLink = true;
    this.errorMode = true;
  }

  /**
   * @method _onRequestChange
   * @description handle request-change event from the error modal: close the error modal
   * and open the request-change form, which holds the captured force action (if any) and
   * only replays it when the user actually submits the form.
   */
  _onRequestChange() {
    this.showModal = false;
    this.showRequestChangeModal = true;
  }

  /**
   * @method _dismissFailedUpdate
   * @description dismiss a failed-update banner entry for this expert and refresh the list.
   *
   * @param {Object} entry - the failed update entry to dismiss (must have type, name, action)
   */
  async _dismissFailedUpdate(entry) {
    utils.dismissFailedUpdate(this.expertId, { type: entry.type, name: entry.name, id: entry.id, action: entry.action });
    this.failedUpdates = await utils.getFailedUpdates(this.expertId);
  }

  /**
   * @method _addNewWorkClicked
   * @description show modal with link to add work
   */
  _addNewWorkClicked(e) {
    e.preventDefault();
    this.modalTitle = 'Add New Work';
    this.modalContent = `<p>New works are added, claimed or rejected via the <strong>UC Publication Management System.</strong></p><p>You will be redirected to this system.</p>`;
    this.showModal = true;
    this.hideCancel = false;
    this.hideSave = true;
    this.hideOK = true;
    this.hideOaPolicyLink = false;
    this.errorMode = false;
  }

  /**
   * @method _showExpert
   * @description update expert visibility to true
   */
  async _showExpert(e) {
    if( this.isAdmin ) {
      this.dispatchEvent(new CustomEvent("loading", {}));
      try {
        let res = await this.DagsterModel.updateExpertVisibility(this.expertId, true);
        utils.pollAdminUpdateJobs(res, runId => this.DagsterModel.getLastRunForId(runId), {
          label: 'expert visibility (show)',
          onComplete: async (status, stepStats) => {
            await utils.trackFailedUpdate(this.expertId, { type: 'expert', name: '', action: 'show-expert', stepStats });
            this.dispatchEvent(new CustomEvent("loaded", {}));
            if( utils.hasCdlStepFailed(stepStats) ) {
              this._showUpdateError('Expert visibility could not be updated.', '', 'Expert visibility could not be updated.');
              return;
            }
            this.isVisible = true;

            if( window.gtag ) {
              gtag('event', 'expert_is_visible', {
                'description': 'expert ' + this.expertId + ' shown',
                'expertId': this.expertId,
                'fatal': false
              });
            }
            this.logger.info('expert visibility set to true', { expertId : this.expertId });
          }
        });
      } catch (error) {
        this.dispatchEvent(new CustomEvent("loaded", {}));
        this._showUpdateError('Expert visibility could not be updated.', '', 'Expert visibility could not be updated.');

        if( window.gtag ) {
          gtag('event', 'expert_is_visible', {
            'description': 'attempted to show expert ' + this.expertId + ' but failed',
            'expertId': this.expertId,
            'fatal': false
          });
        }
        this.logger.error('failed to set expert visibility to true', { expertId : this.expertId });
      }
    }
  }

  /**
   * @method _hideExpert
   * @description show modal confirming expert should be hidden
   */
  _hideExpert(e) {
    this.modalAction = 'hide-expert';
    this.modalTitle = 'Hide Expert';
    this.modalSaveText = '';
    this.modalContent = `<p>The expert will be hidden from Aggie Experts, but this change will not appear in Elements. This is a safeguard available only to admins, in case "Delete Expert" does not work because Elements is not reachable. It is the admin's responsibility to manually change visibility in Elements. Are you sure you would like to continue?</p>`;
    this.showModal = true;
    this.hideCancel = true;
    this.hideSave = false;
    this.hideOK = true;
    this.hideOaPolicyLink = true;
    this.errorMode = false;
  }

  /**
   * @method _deleteExpert
   * @description show modal confirming expert should be deleted from Aggie Experts and CDL
   */
  _deleteExpert(e) {
    this.modalAction = 'delete-expert';
    this.modalTitle = 'Delete Expert';
    this.modalSaveText = '';
    this.modalContent = `<p>The expert will be removed from Aggie Experts. In the <a href="https://oapolicy.universityofcalifornia.edu">UC Publication Management System</a> their privacy will be set to internal. To show the expert again in Aggie Experts, you would need to update the privacy setting to public in the UC Publication Management System. Are you sure you would like to continue?</p>`;
    this.showModal = true;
    this.hideCancel = true;
    this.hideSave = false;
    this.hideOK = true;
    this.hideOaPolicyLink = true;
    this.errorMode = false;
  }

  /**
   * @method _editAvailability
   * @description show modal confirming expert availibility changes to cdl
   */
  _editAvailability(e) {
    this.modalAction = 'edit-availability';
    this.modalTitle = 'Edit Availability';
    this.modalSaveText = 'Save Changes';
    this.modalContent = `
      <p>I am open to:</p>
      <label style="display: flex; align-items: center; line-height: 1.92125rem;"><input style="margin-right: .4rem;" type="checkbox" id="collab-projects" name="collab-projects" value="collab-projects" ${this.collabProjects ? 'checked' : ''}> Collaborative Projects </label>
      <label style="display: flex; align-items: center; line-height: 1.92125rem;"><input style="margin-right: .4rem;" type="checkbox" id="comm-partner" name="comm-partner" value="comm-partner" ${this.commPartner ? 'checked' : ''}> Community Partnerships </label>
      <label style="display: flex; align-items: center; line-height: 1.92125rem;"><input style="margin-right: .4rem;" type="checkbox" id="indust-projects" name="indust-projects" value="indust-projects" ${this.industProjects ? 'checked' : ''}> Industry Projects </label>
      <label style="display: flex; align-items: center; line-height: 1.92125rem;"><input style="margin-right: .4rem;" type="checkbox" id="media-interviews" name="media-interviews" value="media-interviews" ${this.mediaInterviews ? 'checked' : ''}> Media Interviews </label>
    `;
    this.showModal = true;
    this.hideCancel = false;
    this.hideSave = false;
    this.hideOK = true;
    this.hideOaPolicyLink = true;
    this.errorMode = false;
  }

  /**
   * @method _editRoles
   * @description show modal with link to edit roles
   */
  _editRoles(e) {
    this.modalAction = 'edit-roles';
    this.modalTitle = 'Edit Roles';
    this.modalSaveText = '';
    this.modalContent = `<p>Academic roles and titles are managed via the <strong>UC Davis Online Directory.</strong></p><p>You will be redirected to this system in a new tab.</p>`;
    this.showModal = true;
    this.hideCancel = false;
    this.hideSave = false;
    this.hideOK = true;
    this.hideOaPolicyLink = true;
    this.errorMode = false;
  }

  /**
   * @method _editWebsites
   * @description show modal with link to edit websites
   */
  _editWebsites(e) {
    this.modalAction = 'edit-websites';
    this.modalTitle = 'Edit Links';
    this.modalSaveText = '';
    this.modalContent = `<p>Links are managed via your <strong>UC Publication Management System</strong> profile's "Web addresses and social media" section.</p><p>You will be redirected to this system in a new tab.</p>`;
    this.showModal = true;
    this.hideCancel = false;
    this.hideSave = false;
    this.hideOK = true;
    this.hideOaPolicyLink = true;
    this.errorMode = false;
  }

  /**
   * @method _editAboutMe
   * @description show modal with link to edit intro/research interests
   */
  _editAboutMe(e) {
    this.modalAction = 'edit-about-me';
    this.modalTitle = 'Edit Introduction';
    this.modalSaveText = '';
    this.modalContent = `<p>Your profile introduction is managed view your <strong>UC Publication Management System</strong> profile's "About" section.</p><p>You will be redirected to this system in a new tab.</p>`;
    this.showModal = true;
    this.hideCancel = false;
    this.hideSave = false;
    this.hideOK = true;
    this.hideOaPolicyLink = true;
    this.errorMode = false;
  }

  /**
   * @method _editGrants
   * @description load page to list all grants in edit mode
   */
  _editGrants(e) {
    e.preventDefault();

    this.AppStateModel.setLocation('/'+this.expertId+'/grants-edit');
  }

  /**
   * @method _editWorks
   * @description load page to list all works in edit mode
   */
  _editWorks(e) {
    e.preventDefault();

    this.AppStateModel.setLocation('/'+this.expertId+'/works-edit');
  }

  /**
   * @method _editExpertClick
   * @description edit expert
   */
  _editExpertClick(e) {
    e.preventDefault();

    let user = APP_CONFIG.user;
    if( !user || !(user.roles || []).filter(r => r === 'admin')[0] ) return;

    this.hideEdit = true;
    this.expertEditing = this.expertId;


    // dispatch event to fin-app
    this.dispatchEvent(
      new CustomEvent("cancel-edit-expert", {
        detail : {
          expertId : this.expertId,
          expertName : this.expertName
        }
      })
    );

    this.canEdit = true;
  }

  /**
   * @method cancelEditExpert
   * @description cancel editing an expert
   */
  cancelEditExpert() {
    this.expertEditing = '';

    this.hideEdit = APP_CONFIG.user?.expertId === this.expertId;

    if( APP_CONFIG.user?.expertId !== this.expertId ) this.canEdit = false;
  }

  /**
   * @method _checkDagsterHealthLoop
   * @description loop to check health of dagster, disable admin controls if dagster is not healthy
   */
  async _checkDagsterHealthLoop() {
    if( this._dagsterHealthIntervalId ) {
      clearInterval(this._dagsterHealthIntervalId);
    }

    await this._checkDagsterHealth();

    this._dagsterHealthIntervalId = setInterval(async () => {
      await this._checkDagsterHealth();
    }, 10000);
  }

  async _checkDagsterHealth() {
    if( APP_CONFIG.dagsterServiceDown || APP_CONFIG.cdlServiceDown ) {
      this.dagsterHealthy = false;
      this.dispatchEvent(new CustomEvent('dagster-health-issue', {
        detail: {
          healthIssue: true,
          dagsterDown: APP_CONFIG.dagsterServiceDown,
          cdlDown: APP_CONFIG.cdlServiceDown
        }
      }));
      return;
    }

    try {
      let res = await this.DagsterModel.getHealth();

      let status = res?.body?.status || '';
      if( status !== 'healthy' ) {
        this.dagsterHealthy = false;
        this.dispatchEvent(
          new CustomEvent('dagster-health-issue', {
            detail : {
              healthIssue : true,
              dagsterDown: true,
              cdlDown: APP_CONFIG.cdlServiceDown
            }
          })
        );
        this.logger.info('Dagster is not healthy, todo disable controls and show banner in fin-app', this.dagsterHealthy);
        this.requestUpdate();
      } else {
        this.dagsterHealthy = true;
        this.dispatchEvent(
          new CustomEvent('dagster-health-issue', {
            detail : {
              healthIssue : false,
              dagsterDown: false,
              cdlDown: false
            }
          })
        );
        this.logger.info('Dagster is healthy');
      }
    } catch (err) {
      this.logger.warn('Error checking dagster health', err);
    }
  }

  /**
   * @method _refreshProfile
   * @description update expert profile from elements
   */
  async _refreshProfile(e) {
    e.preventDefault();

    let partitionName = APP_CONFIG.user.email;

    if( !partitionName ) return;

    this.refreshingProfileData = true;
    let res = await this.DagsterModel.runJobPartition(APP_CONFIG.dagster?.jobs?.etlUsersJob, partitionName, { priority: 2 });
    
    // loop to check status of run
    let runId = res.body?.data?.launchRun?.run?.runId || '';
    if( runId ) {
      this.lastLastUpdated = this.lastUpdated;
      this._startProfileSyncInterval(runId);
    }
  }

  _startProfileSyncInterval(runId) {
    if( this._profileSyncIntervalId ) {
      clearInterval(this._profileSyncIntervalId);
    }

    this.refreshingProfileData = true;
    this._profileSyncIntervalId = setInterval(async () => {
      try {
        let res = await this.DagsterModel.getLastRunForId(runId);
        let status = res.body?.data?.runOrError?.status;

        if (status === 'FAILURE' || status === 'SUCCESS') {
          clearInterval(this._profileSyncIntervalId);
          this._profileSyncIntervalId = null;
          this.refreshingProfileData = false;

          if( status === 'SUCCESS' ) {
            this._updateProfileLastUpdated();
            this.refreshingProfileData = false;

            // refresh ui
            this.ExpertModel.store.data.byId.purge();
            window.location.reload();
          } else {
            this.lastUpdated = this.lastLastUpdated || '';
            this.logger.warn('Profile update dagster job run failed', { runId });
            this.refreshingProfileData = false;
            this._showUpdateError('Your profile could not be refreshed.', '', 'Profile could not be refreshed.');
          }
        }
      } catch (err) {
        this.logger.warn('Error checking profile status in dagster job run', err);
      }

    }, 5000);
  }

  async _updateProfileLastUpdated() {
    let partitionName = APP_CONFIG.user.email;
    let res = await this.DagsterModel.getLastRunForPartition(APP_CONFIG.dagster?.jobs?.etlUsersJob, partitionName, { statuses: ['SUCCESS'] });

    // statuses filter is applied server-side, so a successful run isn't pushed out of the
    // result window by more recent failures (e.g. repeated refresh attempts during an outage)
    let mostRecentSuccessfulRun = (res.body?.data?.runsOrError?.results || [])
        .sort((a, b) => new Date(b.endTime) - new Date(a.endTime))[0]?.endTime;

    if( mostRecentSuccessfulRun ) this.lastUpdated = utils.formatDagsterTime(mostRecentSuccessfulRun);
    else this.lastUpdated = '';
  }

  _hideEditExpertControls() {
    return (!this.isAdmin || !this.hideEdit || this.expertEditing !== this.expertId) && APP_CONFIG.user?.expertId !== this.expertId;
  }

  _cdlErrorModal(e) {
    e.preventDefault();
    this._showUpdateError('This item could not be updated.', '', 'Work visibility could not be updated.');
  }

}

customElements.define('app-expert', AppExpert);
