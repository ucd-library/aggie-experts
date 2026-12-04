var {BaseStore, LruStore} = require('@ucd-lib/cork-app-utils');

/**
 * @class PageSeoStore
 * @description Caches page SEO head data and JSON-LD by page path.
 */
class PageSeoStore extends BaseStore {

  constructor() {
    super();

    this.data = {
      byPath : new LruStore({name: 'page-seo'})
    }

    this.events = {
      PAGE_SEO_UPDATE : 'page-seo-update'
    }
  }

}

module.exports = new PageSeoStore();
