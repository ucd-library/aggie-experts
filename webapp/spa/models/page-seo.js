const experts = require('../../models/expert/index.js');
const works = require('../../models/work/index.js');
const grants = require('../../models/grant/index.js');
const getFaqJsonLd = require('./faq-jsonld.js');
const getFooterJsonLd = require('./footer-jsonld.js');

const SITE_URL = 'https://experts.ucdavis.edu';
const DEFAULT_TITLE = 'Aggie Experts';
const DEFAULT_DESCRIPTION = 'Aggie Experts facilitates expert collaboration and research discovery across all disciplines at UC Davis.';

/**
 * @class PageSeoModel
 * @description Builds the SEO head data and JSON-LD for a page path.
 * Used by the static html template and the /page-seo endpoint for spa navigation.
 */
class PageSeoModel {

  /**
   * @method middleware
   * @description wireup GET /page-seo?path=/expert/abc for spa navigation
   *
   * @param {Object} app express app instance
   */
  middleware(app) {
    app.get('/page-seo', async (req, res) => {
      const pagePath = req.query.path;
      if( typeof pagePath !== 'string' || !pagePath.startsWith('/') ) {
        res.status(400).json({error: 'path query param required'});
        return;
      }
      res.json(await this.get(pagePath));
    });
  }

  /**
   * @method get
   * @description get title, description, canonical url, and JSON-LD for a page.
   * Falls back to site defaults when the page has no SEO entity.
   *
   * @param {String} pagePath url path, ie /expert/abc
   *
   * @returns {Promise<Object>} {title, description, canonical, jsonld}
   */
  async get(pagePath='') {
    pagePath = pagePath.split('?')[0];
    const urlParts = pagePath.split('/').filter(p => p ? true : false);

    const workRegex = /^\/work\/.+\/publication\/[a-zA-Z0-9-]+(?!\.[a-zA-Z]+)$/;
    const grantRegex = /^\/grant\/.+\/grant\/[a-zA-Z0-9-]+(?!\.[a-zA-Z]+)$/;
    const expertRegex = /^\/expert\/[^.]+$/;
    const faqRegex = /^\/faq(?!\.[a-zA-Z]+)$/;

    let pageJsonLd = '';
    let canonicalPath = null;

    try {
      if( pagePath.match(workRegex) ) {
        const workId = urlParts.slice(1).join('/');
        pageJsonLd = await works.model.seo(workId);
        canonicalPath = '/work/' + workId;
      } else if( pagePath.match(grantRegex) ) {
        const grantId = urlParts.slice(1).join('/');
        pageJsonLd = await grants.model.seo(grantId);
        canonicalPath = '/grant/' + grantId;
      } else if( pagePath.match(expertRegex) ) {
        const expertId = 'expert/' + urlParts[1];
        pageJsonLd = await experts.model.seo(expertId);
        canonicalPath = '/' + expertId;
      } else if( pagePath.match(faqRegex) ) {
        pageJsonLd = await getFaqJsonLd();
        canonicalPath = '/faq';
      }
    } catch(e) {
      // ignore and let client handle 404 if needed
      pageJsonLd = '';
      canonicalPath = null;
    }

    return {
      ...this.getHead(pageJsonLd, canonicalPath),
      jsonld: this.mergeJsonLd([getFooterJsonLd(), pageJsonLd])
    };
  }

  /**
   * @method getHead
   * @description Build page title, description, and canonical url from page JSON-LD.
   *
   * @param {String|Object} pageJsonLd JSON-LD for the page
   * @param {String} canonicalPath path to use for the canonical url
   *
   * @returns {Object} {title, description, canonical}
   */
  getHead(pageJsonLd, canonicalPath) {
    const head = {
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      canonical: canonicalPath ? SITE_URL + canonicalPath : ''
    };

    const nodes = this.getJsonLdNodes(pageJsonLd);
    const types = n => Array.isArray(n['@type']) ? n['@type'] : [n['@type']];
    // expert pages also list works/grants
    const node = nodes.find(n => types(n).includes('Person')) || nodes.find(n => n.name);
    if( !node?.name ) return head;

    // grant names carry status/pi after ' § '
    let name = Array.isArray(node.name) ? node.name[0] : node.name;
    name = String(name).split(' § ')[0].trim();
    // match client title: 'Last, First' to 'First Last'
    if( types(node).includes('Person') ) name = name.replace(/^([^,]+),\s*(.+)$/, '$2 $1');
    head.title = name.includes(DEFAULT_TITLE) ? name : `${name} | ${DEFAULT_TITLE}`;

    let description = node.description || node.abstract;
    if( !description && types(node).includes('Person') ) {
      const parts = [name];
      const jobTitles = [...new Set([].concat(node.jobTitle || []))];
      const orgs = [...new Set([].concat(node.affiliation || []).map(a => a?.name).filter(Boolean))];
      if( jobTitles.length ) parts.push(jobTitles.join(', '));
      if( orgs.length ) parts.push(orgs.join(', '));
      parts.push('UC Davis');
      description = parts.join(' - ');
    }
    if( description ) head.description = this.truncate(String(description), 300);

    return head;
  }

  /**
   * @method truncate
   * @description Truncate text on a word boundary.
   *
   * @param {String} text text to truncate
   * @param {Number} max max length
   *
   * @returns {String}
   */
  truncate(text, max) {
    text = text.replace(/\s+/g, ' ').trim();
    if( text.length <= max ) return text;
    return text.substring(0, text.lastIndexOf(' ', max)) + '...';
  }

  /**
   * @method mergeJsonLd
   * @description Merge JSON-LD sources into one deduped @graph.
   * Output is safe to place in a script tag.
   *
   * @param {Array} jsonLdSources JSON-LD strings or objects
   *
   * @returns {String} JSON string, or empty string if no nodes
   */
  mergeJsonLd(jsonLdSources=[]) {
    const graph = [];
    const dedupeSet = new Set();

    jsonLdSources
      .filter(Boolean)
      .forEach(source => {
        this.getJsonLdNodes(source).forEach(node => {
          const dedupeKey = this.getJsonLdNodeKey(node);
          if( dedupeSet.has(dedupeKey) ) return;

          dedupeSet.add(dedupeKey);
          graph.push(node);
        });
      });

    if( !graph.length ) return '';

    return JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': graph
    }).replace(/</g, '\\u003c');
  }

  /**
   * @method getJsonLdNodes
   * @description Get the list of nodes from a JSON-LD source.
   *
   * @param {String|Object} source JSON-LD string or object
   *
   * @returns {Array}
   */
  getJsonLdNodes(source) {
    try {
      const value = typeof source === 'string' ? JSON.parse(source) : source;
      if( !value || typeof value !== 'object' ) return [];

      if( Array.isArray(value['@graph']) ) return value['@graph'];
      if( value['@type'] ) return [value];

      return [];
    } catch (e) {
      return [];
    }
  }

  /**
   * @method getJsonLdNodeKey
   * @description Get a dedupe key for a JSON-LD node.
   *
   * @param {Object} node JSON-LD node
   *
   * @returns {String}
   */
  getJsonLdNodeKey(node) {
    if( node?.['@id'] ) return `id:${node['@id']}`;
    if( node?.['@type'] ) return `type:${node['@type']}:${JSON.stringify(node)}`;

    return `node:${JSON.stringify(node)}`;
  }
}

module.exports = new PageSeoModel();
