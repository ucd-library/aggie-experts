const {BaseService} = require('@ucd-lib/cork-app-utils');
const PageSeoStore = require('../stores/PageSeoStore');
const payloadUtils = require('../payload.js').default;

/**
 * @class PageSeoService
 * @description Loads page SEO data from the spa server's /page-seo endpoint.
 */
class PageSeoService extends BaseService {

  constructor() {
    super();
    this.store = PageSeoStore;

    this.baseUrl = '/page-seo';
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
    let ido = {pagePath};
    let id = payloadUtils.getKey(ido);

    await this.request({
      url : this.baseUrl,
      qs : {path : pagePath},
      checkCached : () => this.store.data.byPath.get(id),
      onUpdate : resp => this.store.set(
        payloadUtils.generate(ido, resp),
        this.store.data.byPath
      )
    });

    return this.store.data.byPath.get(id);
  }

}

module.exports = new PageSeoService();
