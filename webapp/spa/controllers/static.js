const path = require('path');
const fs = require('fs');
const express = require('express');
const spaMiddleware = require('@ucd-lib/spa-router-middleware');
const config = require('../config');
const esClient = require('../../lib/es-client.js');
const { config : commonsConfig, logger, ORG_LOOKUP } = require('@ucd-lib/experts-commons');
const crypto = require('crypto');

const pageSeo = require('../models/page-seo.js');

let jsBundleHash = '';

module.exports = async (app) => {

  // path to your spa assets dir
  let assetsDir = path.join(__dirname, '..', 'client', config.client.assets);
  let staticAssetsDir = path.join(__dirname, '..', 'client', 'static-assets');
  logger.info('SPA assets directory', assetsDir);
  logger.info('SPA static assets directory', staticAssetsDir);

  app.use('/static-assets', express.static(staticAssetsDir));

  loadJsBundleHash(assetsDir);

  /**
   * Setup SPA app routes
   */
  spaMiddleware({
    // pass the express app
    app,

    // pass the file you want to use
    htmlFile : path.join(assetsDir, 'index.html'),

    // are we serving from host root (/)?
    isRoot : true,

    // array of root paths.  ie appRoutes = ['foo', 'bar'] to server /foo/* /bar/*
    appRoutes : config.client.appRoutes,

    // options for express.static(dir, opts)
    static : {
      dir : assetsDir,
      // opts : {}  // additional opts for express.static
    },

    // do you want to manually handle 404 for requests to unknown resources
    // this lets you render your own 404 page using the index.html
    enable404 : true,

    getConfig : async (req, res, next) => {
      let user = req.user;

      if( user ) {
        if( !user.roles ) user.roles = [];
        if( user.roles.includes('admin') ) user.admin = true;
        user.loggedIn = true;
        if( user.attributes?.expertId ) user.expertId = 'expert/'+ user.attributes.expertId;

        try {
          const esResult = await esClient.get(
            {
              ...{
                index: 'experts-'+commonsConfig.elasticsearch.aliases.current,
                id: user.expertId,
                _source: false
              }
            }
          )
          user.hasProfile = esResult.found;

        } catch (e) {
          user.hasProfile = false;
        }

      } else {
        user = {loggedIn: false};
      }

      next({
        user,
        appRoutes : config.client.appRoutes,
        faqUseGcs : config.client.faqUseGcs,
        faqMarkdownUrl : config.client.faqMarkdownUrl,
        dagster : config.client.dagster,
        cdlServiceDown : config.client.cdlServiceDown,
        dagsterServiceDown : config.client.dagsterServiceDown,
        env : config.client.env,
        enableGA4Stats : config.client.enableGA4Stats,
        gaId : config.client.gaId,
        logger : config.client.logger,
        esAliases : commonsConfig.elasticsearch.aliases,
        buildInfo : commonsConfig.buildInfo,
        orgLookup : ORG_LOOKUP,
        jsBundleHash,
      });
    },

    template : async (req, res, next) => {
      const seo = await pageSeo.get(req.originalUrl);

      return next({
        title: escapeTemplateValue(escapeHtml(seo.title)),
        description: escapeTemplateValue(escapeHtml(seo.description)),
        canonical: seo.canonical ? escapeTemplateValue(`<link rel="canonical" href="${escapeHtml(seo.canonical)}">`) : '',
        gaId: config.client.gaId,
        jsonld: escapeTemplateValue(seo.jsonld),
        jsBundleHash
      });
    }
  });

  /**
   * @description Escape text for use in html content or attributes.
   * @param {String} value - text to escape
   * @returns {String}
   */
  function escapeHtml(value='') {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * @description Escape $ so String.replace in spa-router-middleware inserts text literally.
   * Otherwise patterns like $& or $' corrupt the html.
   * @param {String} value - template value
   * @returns {String}
   */
  function escapeTemplateValue(value='') {
    return String(value).replace(/\$/g, '$$$$');
  }

  function loadJsBundleHash(assetsDir) {
    let env = config.client.env.CLIENT_ENV;
    let hashFile = path.join(assetsDir, 'js', 'bundle.js');
    let fileExists = fs.existsSync(hashFile);

    if( env === 'production' && !fileExists ) {
      logger.error('JS bundle file not found for production environment. Expected at: '+hashFile);
    } else if( fileExists ) {
      const fileBuffer = fs.readFileSync(hashFile);      
      jsBundleHash = crypto.createHash('sha256')
        .update(fileBuffer)
        .digest('hex')
        .toString().substring(0, 8);
      logger.info('Loaded js bundle hash: '+jsBundleHash);

    } else {
      logger.warn('JS bundle file not found. Will retry in 5 seconds. Expected at: '+hashFile);
      setTimeout(() => {
        loadJsBundleHash(assetsDir);
      }, 5000);
    }
  }

}
