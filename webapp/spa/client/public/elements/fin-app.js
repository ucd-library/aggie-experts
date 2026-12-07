import { LitElement } from 'lit';
import {render} from "./fin-app.tpl.js";

import '../elements/components/site/ucdlib-site-footer.js';
import '../elements/components/site/ucdlib-site-footer-column.js';

// sets globals Mixin and EventInterface
import {Mixin, LitCorkUtils} from "@ucd-lib/cork-app-utils";

import '@ucd-lib/theme-elements/brand/ucd-theme-header/ucd-theme-header.js';
import '@ucd-lib/theme-elements/brand/ucd-theme-primary-nav/ucd-theme-primary-nav.js';
import '@ucd-lib/theme-elements/brand/ucd-theme-search-popup/ucd-theme-search-popup.js';
import '@ucd-lib/theme-elements/brand/ucd-theme-search-form/ucd-theme-search-form.js';
import '@ucd-lib/theme-elements/brand/ucd-theme-quick-links/ucd-theme-quick-links.js';
import '@ucd-lib/theme-elements/ucdlib/ucdlib-pages/ucdlib-pages.js';

import "@ucd-lib/theme-elements/ucdlib/ucdlib-icon/ucdlib-icon";
import './utils/app-icons.js';

import './pages/404/app-404.js';

import utils from '../lib/utils';
import indexedDb from '../lib/utils/indexedDb.js';

export default class FinApp extends Mixin(LitElement)
  .with(LitCorkUtils) {

  static get properties() {
    return {
      page : { type : String },
      loadedPages : { type : Object },
      imageSrc : { type : String },
      imageAltText : { type : String },
      pathInfo : { type : String },
      expertId : { type : String },
      expertNameEditing : { type : String },
      hideEdit : { type : Boolean },
      loading : { type : Boolean },
      searchTerm : { type : String },
      quickLinksTitle: { type : String },
      quickLinks : { type : Array },
      currentElasticIndex : { type : String },
      hideEsIndexPreviewing : { type : Boolean },
      hideDagsterHealth : { type : Boolean },
      showDagsterDownModal : { type : Boolean },
      hideCdlHealth : { type : Boolean },
      showCdlDownModal : { type : Boolean },
      pageExpertId : { type : String },
    }
  }

  constructor() {
    super();
    this.appRoutes = APP_CONFIG.appRoutes;
    this._injectModel('AppStateModel', 'ExpertModel', 'PageSeoModel');

    window.addEventListener("resize", this._onResize.bind(this));

    this.page = 'loading';
    this.loadedPages = {};
    this.imageSrc = '';
    this.imageAltText = '';
    this.pathInfo = '';
    this.expertId = utils.getCookie('editingExpertId');
    this.expertNameEditing = utils.getCookie('editingExpertName');
    this.hideEdit = !utils.getCookie('editingExpertId');
    this.loading = false;
    this.searchTerm = '';
    this.lastRouteTops = {};
    this.currentRouteKey = '';
    this.allLinks = [
      { type: 'profile', text: 'Profile', href: '/'+this.expertId },
      { type: 'faq', text: 'Help', href: '/faq' },
      { type: 'admin', text: 'Admin', href: '/admin' },
      { type: 'login', text: 'Log In', href: '/auth/login' },
      { type: 'logout', text: 'Log Out', href: '/auth/logout' },
      { type: 'odr', text: 'UC Davis Online Directory Listing', href: 'https://org.ucdavis.edu/odr/' },
      { type: 'oa', text: 'UC Publication Management', href: 'https://oapolicy.universityofcalifornia.edu/' },
    ];
    this.quickLinksTitle = 'Sign In';
    this.quickLinks = [];
    this.currentElasticIndex = '';
    this.hideEsIndexPreviewing = true;
    this.hideDagsterHealth = true;
    this.showDagsterDownModal = false;
    this.hideCdlHealth = !(APP_CONFIG.cdlServiceDown && !APP_CONFIG.dagsterServiceDown);
    this.showCdlDownModal = false;
    this.pageExpertId = '';

    this.render = render.bind(this);
    this._init404();

    this.addEventListener('click', this.pageClick.bind(this));

    window.addEventListener('popstate', this._onPopState.bind(this));
  }

  pageClick(e) {
    // hack, make sure header popups are collapsed
    let header = this.shadowRoot.querySelector('ucd-theme-header');
    if( header ) {
      let searchPopup = header.querySelector('ucd-theme-search-popup');
      let quickLinks = header.querySelector('ucd-theme-quick-links');

      let searchClicked = e.composedPath().some(el => el.tagName === 'UCD-THEME-SEARCH-POPUP');
      let quickLinksClicked = e.composedPath().some(el => el.tagName === 'UCD-THEME-QUICK-LINKS');

      if( !searchClicked && searchPopup?.opened ) searchPopup.close();
      if( !quickLinksClicked && quickLinks?.opened ) quickLinks.close();
    }
  }

  _closeHeader() {
    // hack, make sure header popups are collapsed
    let header = this.shadowRoot.querySelector('ucd-theme-header');
    if( header && header.opened ) header.close();

    let quickLinks = header?.querySelector('ucd-theme-quick-links');
    if( quickLinks?.opened ) quickLinks.close();

    let searchPopup = header?.querySelector('ucd-theme-search-popup');
    if( searchPopup?.opened ) searchPopup.close();
  }

  /**
   * @method _init404
   * @description event handler for 404 event
   */
  async _init404() {
    window.addEventListener('404', async () => {
      this.AppStateModel.show404Page();
    });
  }

  _onResize(e) {
    let searchPopup = this.shadowRoot.querySelector('ucd-theme-header ucd-theme-search-popup');
    if( searchPopup && searchPopup ) {
      searchPopup.style.setProperty('--safari-repaint-fix', `${Math.random()}px`);
    }
  }

  /**
   * @method updated
   * @description lit lifecycle, resets document.title on page change.
   * Expert, work, and grant pages set their own title once loaded.
   *
   * @param {Map} props changed properties
   */
  updated(props) {
    if( !props.has('page') ) return;
    if( ['loading', 'expert', 'work', 'grant'].includes(this.page) ) return;
    utils.setPageTitle(this.page === 'faq' ? 'Aggie Experts FAQ' : '');
  }

  async firstUpdated() {
    this._onAppStateUpdate(await this.AppStateModel.get());

    // hack for styles in header to patch safari bug, for some reason seems to only affect ae
    let searchPopup = this.shadowRoot.querySelector('ucd-theme-header ucd-theme-search-popup');
    if( searchPopup && searchPopup.shadowRoot ) {
      let searchPopupStyles = document.createElement('style');
      searchPopupStyles.textContent = `
        .search-popup__open::before,
        .search-popup__open::after {
          transform: scale(1);
          --safari-repaint-fix: 0px;
        }
      `;
      searchPopup.shadowRoot.appendChild(searchPopupStyles);
    }
  }

  /**
   * @method _onAppStateUpdate
   * @description bound to AppStateModel app-state-update event
   *
   * @param {Object} e
   */
   async _onAppStateUpdate(e) {
    if ( e.location.query && e.location.query.s !== undefined ) {
      this.isSearch = true;
      this.textQuery = e.location.query.s;
    }
    else {
      this.textQuery = "";
      this.isSearch = false;
    }

    this._validateLoggedInUser();

    if( e.location.path[0] === 'expert' ) {
      const subpages = new Set(['works', 'works-edit', 'grants', 'grants-edit']);
      const raw = e.location.pathname.substr(1);
      const last = e.location.path[e.location.path.length - 1];
      this.pageExpertId = subpages.has(last)
        ? raw.substring(0, raw.lastIndexOf('/'))
        : raw;
    }

    let page = e.location.page;
    let route = e.location.path[0] === 'expert' ? 'expert' : (e.location.page || 'home');
    if( !APP_CONFIG.appRoutes.includes(route) ) page = '404';

    const nextRouteKey = this._getRouteKey(e.location);

    if( this.page === page && this.currentRouteKey === nextRouteKey ) return;

    if( this.currentRouteKey ) {
      this.lastRouteTops[this.currentRouteKey] = window.scrollY;
    }

    if ( !this.loadedPages[page] ) {
      this.page = 'loading';
      this.loadedPages[page] = this.loadPage(page);
    }
    await this.loadedPages[page];

    this.page = page;

    // this.page = page;
    this.pathInfo = e.location.pathname.split('/media')[0];

    await this._updateScrollPosition(page, nextRouteKey);

    // server rendered seo head on first load
    if( this.currentRouteKey ) this.PageSeoModel.updateHead(window.location.pathname);

    this.currentRouteKey = nextRouteKey;

    this.firstAppStateUpdate = false;
    this.backButtonPressed = false;

    this._closeHeader();

    this._checkPreviewingEsIndex();
  }

  _getRouteKey(location={}) {
    // Key the search page by its search term only. Applying/adjusting filters flips the URL
    // between /search/<term> (no filters) and /search?q=<term>&... (with filters), which changes
    // the pathname — without this, that first filter would read as a route change and scroll the
    // page back to the top. A genuinely new search term still yields a new key (and resets scroll).
    const isSearch = location.page === 'search' || (location.pathname || '').startsWith('/search');
    if( isSearch ) {
      const decode = (s) => { try { return decodeURIComponent(s); } catch(e) { return s; } };
      const term = location.query?.q || location.path?.[1] || '';
      return 'search:' + decode(term);
    }
    return location.pathname || '/';
  }

  async _waitForBrowseResultsRendered(selectedPage) {
    if( !selectedPage ) return;

    await new Promise(resolve => {
      const timeout = setTimeout(resolve, 1000);
      const onRendered = () => {
        clearTimeout(timeout);
        selectedPage.removeEventListener('browse-results-rendered', onRendered);
        resolve();
      };

      selectedPage.addEventListener('browse-results-rendered', onRendered, { once: true });
    });
  }

  async _updateScrollPosition(page=this.page, routeKey=this.currentRouteKey) {
    let selectedPage = this.shadowRoot.querySelector('ucdlib-pages')?.querySelector('#'+page);
    if( page === 'browse' ) selectedPage = selectedPage.querySelector('app-browse-by');

    // wait for content and child components to render
    await selectedPage?.updateComplete;
    let childComponents = selectedPage.shadowRoot?.querySelectorAll('*');
    if( childComponents ) {
      await Promise.all(Array.from(childComponents).map(async (child) => {
        if( child.updateComplete ) {
          await child.updateComplete;
        }
      }));
    }

    if( page === 'browse' && this.backButtonPressed ) {
      const browsePage = this.shadowRoot.querySelector('ucdlib-pages')?.querySelector('#browse');
      await this._waitForBrowseResultsRendered(browsePage);
    }

    const restoreTop = this.backButtonPressed ? (this.lastRouteTops[routeKey] || 0) : 0;
    window.scrollTo(0, restoreTop);
  }

  /**
   * @method _onPopState
   * @description handle browser back button pressed
   */
  _onPopState(e) {
    this.backButtonPressed = true;
  }

  /**
   * @method _resetScroll
   * @description reset scroll to top of page and reset the saved page top for selected page
   */
  _resetScroll(e) {
    const routeKey = this.currentRouteKey || this._getRouteKey(this.AppStateModel.location || {});
    if( routeKey ) this.lastRouteTops[routeKey] = 0;
    window.scrollTo(0, 0);
  }

  _onNavClick(e) {
    // remove focus from the clicked anchor tag, to avoid active styles
    e.target.blur();
  }

  /**
   * @method loadPage
   * @description code splitting done here. dynamic import a page based on route
   *
   * @param {String} page page to load
   *
   * @returns {Promise}
   */
  loadPage(page) {
    if( page === 'home' ) {
      return import(/* webpackChunkName: "page-home" */ "./pages/home/app-home");
    } else if( page === 'browse' ) {
      return import(/* webpackChunkName: "page-browse" */ "./pages/browse/app-browse");
    } else if( page === 'faq' ) {
      return import(/* webpackChunkName: "page-faq" */ "./pages/faq/app-faq");
    } else if( page === '404' ) {
      return import(/* webpackChunkName: "page-404" */ "./pages/404/app-404");
    } else if( page === 'search' ) {
      return import(/* webpackChunkName: "page-search" */ "./pages/search/app-search");
    } else if( page === 'search-tips' ) {
      return import(/* webpackChunkName: "page-search-tips" */ "./pages/search-tips/app-search-tips");
    } else if( page === 'termsofuse' ) {
      return import(/* webpackChunkName: "page-tou" */ "./pages/termsofuse/app-tou");
    } else if( page === 'expert' ) {
      return import(/* webpackChunkName: "page-expert" */ "./pages/expert/app-expert");
    } else if( page === 'work' ) {
      return import(/* webpackChunkName: "page-work" */ "./pages/work/app-work");
    } else if( page === 'works' ) {
      return import(/* webpackChunkName: "page-works" */ "./pages/expert/app-expert-works-list");
    } else if( page === 'works-edit' ) {
      return import(/* webpackChunkName: "page-works-edit" */ "./pages/expert/app-expert-works-list-edit");
    } else if( page === 'grant' ) {
      return import(/* webpackChunkName: "page-grant" */ "./pages/grant/app-grant");
    } else if( page === 'grants' ) {
      return import(/* webpackChunkName: "page-grants" */ "./pages/expert/app-expert-grants-list");
    } else if( page === 'grants-edit' ) {
      return import(/* webpackChunkName: "page-grants-edit" */ "./pages/expert/app-expert-grants-list-edit");
    } else if( page === 'admin' ) {
      return import(/* webpackChunkName: "page-admin" */ "./pages/admin/app-admin");
    }
    this.logger.warn('No code chunk loaded for this page');
    return false;
  }

  /**
   * @method _validateLoggedInUser
   * @description validate logged in user, hide profile link if expert not fount
   * for logged in user
   */
  async _validateLoggedInUser() {
    this.expertId = APP_CONFIG.user?.expertId || '';

    // remove profile link for users without a profile
    if( APP_CONFIG.user?.hasProfile ) {
      this.allLinks.find(link => link.type === 'profile').href = '/'+this.expertId;
    } else {
      this.allLinks = this.allLinks.filter(link => link.type !== 'profile');
    }

    // remove admin link for non admin users
    if( !(APP_CONFIG.user?.roles || []).includes('admin') ) {
      this.allLinks = this.allLinks.filter(link => link.type !== 'admin');
    }

    // update logged in status
    if( APP_CONFIG.user.loggedIn ) {
      this.quickLinks = this.allLinks.filter(link => link.type !== 'login');
      this.quickLinksTitle = 'My Account';
    } else {
      this.quickLinks = [];
      this.quickLinksTitle = 'Sign In';
    }

    if( this.page === 'expert' ) {
      let appExpert = this.shadowRoot.querySelector('app-expert');
      if( appExpert ) appExpert.toggleAdminUi();
    }

    this._styleEditExpertButton();
  }

  _onQuickLinksClick(e) {
    if( !APP_CONFIG.user.loggedIn ) {
      e.preventDefault();
      window.location.href = '/auth/login';
    }
  }

  /**
   * @method _styleEditExpertButton
   * @description style edit button based on screen width to ensure edit button doesn't overlap header
   */
  _styleEditExpertButton() {
    requestAnimationFrame(() => {
      let editExpertBtn = this.shadowRoot.querySelector('.edit-expert-btn');
      let editExpertContainer = this.shadowRoot.querySelector('.edit-expert-container');
      let headerLogoContainer = this.shadowRoot.querySelector('ucd-theme-header')?.shadowRoot.querySelector('.site-branding');
      let mainContent = this.shadowRoot.querySelector('.main-content');
      let minSpace = parseFloat(getComputedStyle(document.documentElement).fontSize);
      let headerLogoMin = 300; // hack sometimes this runs before the header component renders the logo, this works well as fallback

      if( !editExpertBtn || !headerLogoContainer ) return;

      const editExpertContainerDisplay = this.hideEdit ? 'none' : 'flex' ;
      editExpertContainer.style.display = editExpertContainerDisplay;

      if (editExpertContainerDisplay === 'none') editExpertContainer.style.display = 'flex';

      let editExpertBtnRect = editExpertBtn.getBoundingClientRect();
      let headerLogoContainerRect = headerLogoContainer.getBoundingClientRect();

      if (editExpertContainerDisplay === 'none') editExpertContainer.style.display = editExpertContainerDisplay;

      let collapse = !((headerLogoContainerRect.right < editExpertBtnRect.left - minSpace &&
        headerLogoMin < editExpertBtnRect.left - minSpace) ||
        headerLogoContainerRect.left > editExpertBtnRect.right + minSpace ||
        headerLogoContainerRect.bottom < editExpertBtnRect.top - minSpace ||
        headerLogoContainerRect.top > editExpertBtnRect.bottom + minSpace);

      if( collapse && !this.hideEdit ) {
        mainContent.classList.add('collapse');
        mainContent.classList.add('editing');
        editExpertContainer.classList.add('collapse');
      } else {
        mainContent.classList.remove('collapse');
        mainContent.classList.remove('editing');
        editExpertContainer.classList.remove('collapse');
      }
    });
  }

  /**
   * @method _onSearch
   * @description called from the search box button is clicked or
   * the enter key is hit. search
   * @param {Object} e
   */
  _onSearch(e) {
    this.searchTerm = e.detail.searchTerm?.trim();
    if( this.searchTerm ) {
      this.AppStateModel.setLocation('/search/'+encodeURIComponent(this.searchTerm));
      this.AppStateModel.set({ resetSearch: true });
      this.searchTerm = '';
    }

    this._closeHeader();
  }

  /**
   * @method _editExpertClick
   * @description edit expert
   *
   * @param {Object} e
   */
  _editExpertClick(e) {
    e.preventDefault();

    if( !(APP_CONFIG.user?.roles || []).includes('admin') ) return;

    // show button showing who we're editing
    this.hideEdit = false;

    document.cookie = 'editingExpertId='+e.detail.expertId+'; path=/';
    document.cookie = 'editingExpertName='+e.detail.expertName+'; path=/';

    this.expertNameEditing = e.detail.expertName;
    this._styleEditExpertButton();
  }

  /**
   * @method _cancelEditExpertClick
   * @description cancel editing an expert
   *
   * @param {Object} e
   */
  _cancelEditExpertClick(e) {
    e.preventDefault();

    this.hideEdit = true;

    document.cookie = "editingExpertId=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/";
    document.cookie = "editingExpertName=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/";

    this.expertNameEditing = '';

    let appExpert = this.shadowRoot.querySelector('app-expert');
    if( appExpert ) appExpert.cancelEditExpert();
    this._styleEditExpertButton();
  }

  /**
   * @method _previewEsIndexClick
   * @description handle preview es index click from admin page
   * @param {Object} e 
   */
  async _previewEsIndexClick(e) {
    e.preventDefault();

    if( !(APP_CONFIG.user?.roles || []).includes('admin') ) return;
  
    let esIndexes = await indexedDb.getElasticsearchIndexes();
    this.currentElasticIndex = esIndexes.filter(i => i.previewEsIndex)?.[0]?.indexDisplayName || '';
    this.hideEsIndexPreviewing = !this.currentElasticIndex;
  }

  /**
   * @method _cancelEsIndexPreviewClick
   * @description cancel previewing an ES index
   *
   * @param {Object} e
   */
  async _cancelEsIndexPreviewClick(e) {
    e.preventDefault();
    
    await indexedDb.deleteElasticsearchIndexes();
    this.hideEsIndexPreviewing = true;
    this.currentElasticIndex = '';

    window.location.reload(); // is there a better way to refresh? this.AppStateModel.setLocation('/x') updates the uul but doesn't refresh the page
  }

  async _checkPreviewingEsIndex() {
    let esIndexes = await indexedDb.getElasticsearchIndexes();
    if( esIndexes && (APP_CONFIG.user?.roles || []).includes('admin')) {
      this.currentElasticIndex = esIndexes.filter(i => i.previewEsIndex)?.[0]?.indexDisplayName || '';
      this.hideEsIndexPreviewing = !this.currentElasticIndex;
    } else {
      this.currentElasticIndex = '';
      this.hideEsIndexPreviewing = true;
    }
  }

  _onDagsterHealthIssue(e) {
    const { healthIssue, dagsterDown, cdlDown } = e.detail || {};
    // Yellow when dagster is down (or both); blue only when CDL is down but dagster is not
    this.hideDagsterHealth = !(healthIssue && (dagsterDown || !cdlDown));
    this.hideCdlHealth = !(healthIssue && cdlDown && !dagsterDown);
  }

  /**
   * @method _readExpertState
   * @description read the canonical expertId from the app-expert element
   */
  _readExpertState() {
    const appExpert = this.shadowRoot?.querySelector('app-expert');
    // Use the canonical expertId from app-expert (resolved from fetched data, not the URL)
    // to ensure dagster receives the ark ID regardless of what the URL contains
    if( appExpert?.expertId ) {
      this.pageExpertId = appExpert.expertId;
    }
  }

  /**
   * @method _onDagsterDownContactUs
   * @description open the dagster-down request-change modal when "contact us" is clicked
   *
   * @param {Event} e
   */
  _onDagsterDownContactUs(e) {
    e.preventDefault();
    this._readExpertState();
    this.showDagsterDownModal = true;
  }

  /**
   * @method _onCdlDownContactUs
   * @description open the CDL-down request-change modal when "contact us" is clicked
   *
   * @param {Event} e
   */
  _onCdlDownContactUs(e) {
    e.preventDefault();
    this._readExpertState();
    this.showCdlDownModal = true;
  }

}

customElements.define('fin-app', FinApp);
