const {BaseModel} = require('@ucd-lib/cork-app-utils');
const PageSeoStore = require('../stores/PageSeoStore');
const PageSeoService = require('../services/PageSeoService');

/**
 * @class PageSeoModel
 * @description Page SEO data (title, description, canonical, JSON-LD) for spa navigation.
 * The server renders this on full page load; the spa refreshes it on route change.
 */
class PageSeoModel extends BaseModel {

  constructor() {
    super();
    this.store = PageSeoStore;
    this.service = PageSeoService;

    this.register('PageSeoModel');
  }

  /**
   * @method get
   * @description load SEO data for a page path
   *
   * @param {String} pagePath url path, ie /expert/abc
   *
   * @returns {Promise<Object>} store payload
   */
  async get(pagePath) {
    return this.service.get(pagePath);
  }

  /**
   * @method updateHead
   * @description load SEO data for a page path and write it to the document head.
   * Updates JSON-LD, meta description, and canonical link; pages own document.title.
   *
   * @param {String} pagePath url path, ie /expert/abc
   *
   * @returns {Promise<Boolean>} true if the head was updated
   */
  async updateHead(pagePath) {
    let res;
    try {
      res = await this.get(pagePath);
    } catch(e) {
      return false;
    }
    if( res?.state !== 'loaded' ) return false;

    // user navigated away while loading
    if( window.location.pathname !== pagePath ) return false;

    const seo = res.payload || {};

    let script = document.getElementById('seo-jsonld');
    if( !script ) {
      script = document.createElement('script');
      script.id = 'seo-jsonld';
      script.type = 'application/ld+json';
      document.body.appendChild(script);
    }
    script.textContent = seo.jsonld || '';

    let description = document.querySelector('meta[name="description"]');
    if( description && seo.description ) description.setAttribute('content', seo.description);

    let canonical = document.querySelector('link[rel="canonical"]');
    if( seo.canonical ) {
      if( !canonical ) {
        canonical = document.createElement('link');
        canonical.rel = 'canonical';
        document.head.appendChild(canonical);
      }
      canonical.href = seo.canonical;
    } else if( canonical ) {
      canonical.remove();
    }

    return true;
  }

}

module.exports = new PageSeoModel();
