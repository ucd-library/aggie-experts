const router = require('express').Router();
const BaseModel = require('../base/model.js');
const ExpertModel = require('../expert/model.js');
const GrantModel = require('../grant/model.js');
const WorkModel = require('../work/model.js');
// const utils = require('../utils.js')
const {Elasticsearch, expandDeptParam} = require('@ucd-lib/experts-commons');
const base = new BaseModel();
const experts = new ExpertModel();
const grants = new GrantModel();
const works = new WorkModel();

const { public_or_is_user } = require('../middleware/index.js')

router.get(
  '/',
  public_or_is_user,
  async (req, res) => {
    const params = {
      "@type" : ['expert', 'grant', 'work'],
      "q" : "",
      "size" : 10,
      "page" : 1,
      index : []
    };

    ["p","inner_hits_size","size","page","q"].forEach((key) => {
      if (req.query[key]) { params[key] = req.query[key]; }
    });

    // if the user is not logged in, we need to set the default
    if (params.size > 100) {
      return res.status(400).json({ error: 'Size exceeds limit' });
    }

    if (req?.query.availability) {
      params.availability = req.query.availability.split(',');
    }
    if (req?.query.dept || req?.query.deptCodesIncluded || req?.query.deptCodesExcluded) {
      params.dept = expandDeptParam(req.query.dept || '', req.query.deptCodesIncluded || '', req.query.deptCodesExcluded || '');
    }
    if (req?.query.expert) {
      params.expert = req.query.expert.split(',');
    }
    if (req?.query.status) {
      params.status = req.query.status.split(',');
    }
    if (req?.query["@type"]) {
      params["@type"] = req.query["@type"].split(',');
    }
    if (req?.query.type) {
      params.type = req.query.type.split(',');
    }
    if (req?.query.dateFrom) {
      if (/^\d{4}$/.test(req.query.dateFrom)) {
        params.dateFrom = `${req.query.dateFrom}-01-01`;
      } else {
        return res.status(400).json({ error: 'Invalid dateFrom year format. Must be a 4-digit year.' });
      }
    }
    if (req?.query.dateTo) {
      if (/^\d{4}$/.test(req.query.dateTo)) {
        params.dateTo = `${req.query.dateTo}-12-31`;
      } else {
        return res.status(400).json({ error: 'Invalid dateTo year format. Must be a 4-digit year.' });
      }
    }
    params.hasDate = !!(params.dateFrom || params.dateTo);
    if ( ! params.q ) {
      return res.status(400).json({ error: 'Missing required query parameter "q"' });
    }

    let typeToIndex = {
      expert: req.query['previewEsIndexExperts'] || experts.readIndexAlias,
      grant: req.query['previewEsIndexGrants'] || grants.readIndexAlias,
      work: req.query['previewEsIndexWorks'] || works.readIndexAlias,
    };
    // Validate @type values but always search all indices (post_filter will handle @type filtering)
    if (params["@type"]) {
      for (const t of params["@type"]) {
        if (!typeToIndex[t]) {
          return res.status(400).json({ error: 'Invalid type' });
        }
      }
    }
    // Always include all indices so aggregations see all document types
    params.index.push(typeToIndex.expert);
    params.index.push(typeToIndex.grant);
    params.index.push(typeToIndex.work);
    // Remove duplicates
    params.index = [...new Set(params.index)];

    let searchTemplate = Elasticsearch.searchTemplates['complete'];
    let opts = {
      id: searchTemplate.id,
      params
    };

    try {
      await experts.verify_template(searchTemplate);
      const find = await base.search(opts);

      // Capture type/status filters before deletion
      const filteredType = req?.query.type ? req.query.type.split(',') : null;
      const filteredStatus = req?.query.status ? req.query.status.split(',') : null;

      // Department (affiliation) facet: the affiliation list should only show units that have
      // results in the CURRENT view — i.e. reflecting the active @type / status / type / date
      // filters, but NOT the dept filter itself (so selecting a dept doesn't hide the others).
      // When no such filters are active, the keyword-scoped global dept aggregation is enough.
      const hasViewFilters = !!(req?.query['@type'] || req?.query.status || req?.query.type || req?.query.dateFrom || req?.query.dateTo);
      // capture the full filter set (incl. @type/status/type/date) BEFORE the deletions below;
      // remove only dept so the facet is not self-filtered
      const deptFacetParams = hasViewFilters ? { ...opts.params } : null;
      if (deptFacetParams) delete deptFacetParams.dept;

      // Now remove type/dept filters and date filters for global aggregations
      delete params["@type"];
      delete params.status;
      delete params.type;
      delete params.dept;
      delete params.dateFrom;
      delete params.dateTo;
      delete params.hasDate;

      const global = await base.search(
        { id: searchTemplate.id,
          params: {
            ...opts.params,
            size: 0,
            index: Object.values(typeToIndex)
          }
        });
      find.global_aggregations = global.aggregations;

      // Resolve the department facet (see note above)
      if (hasViewFilters) {
        const deptFacet = await base.search(
          { id: searchTemplate.id,
            params: {
              ...deptFacetParams,
              size: 0,
              index: Object.values(typeToIndex)
            }
          });
        find.dept_facet = deptFacet.aggregations?.dept_facet || {};
      } else {
        find.dept_facet = find.global_aggregations?.dept || {};
      }

      // If type or status filters were applied, get year-by-year breakdown for that subfilter
      if (filteredType || filteredStatus) {
        const filteredParams = { ...opts.params };
        delete filteredParams.dateFrom;
        delete filteredParams.dateTo;
        delete filteredParams.hasDate;
        if (filteredType) filteredParams.type = filteredType;
        if (filteredStatus) filteredParams.status = filteredStatus;

        const filtered = await base.search({
          id: searchTemplate.id,
          params: {
            ...filteredParams,
            size: 0,
            index: [typeToIndex.expert,
                    typeToIndex.grant,
                    typeToIndex.work]
          }
        });

        // Add filtered year aggregations with descriptive keys,
        // zero-filling to the full global combined year range so min/max match full histogram
        const globalCombined = global?.aggregations?.issued_years_combined || {};
        const globalYearKeys = Object.keys(globalCombined);

        const filteredCombined = filtered?.aggregations?.issued_years_combined || {};
        const zeroFilled = (sourceMap) => {
          if (!globalYearKeys.length) return sourceMap; // fallback if global is empty
          const filled = {};
          for (const y of globalYearKeys) {
            const v = sourceMap?.[y];
            filled[y] = (typeof v === 'number') ? v : 0;
          }
          return filled;
        };

        if (filteredType && filteredCombined) {
          find.global_aggregations[`issued_years_type_${filteredType.join('_')}`] = zeroFilled(filteredCombined);
        }
        if (filteredStatus && filteredCombined) {
          find.global_aggregations[`issued_years_status_${filteredStatus.join('_')}`] = zeroFilled(filteredCombined);
        }
      }

      // hide data the public UI never shows
      if( !req.user?.roles?.includes('admin') ) {
        (find.hits || []).forEach(hit => ExpertModel.stripNonPublic(hit));
      }

      res.send(find);
    } catch (err) {
      res.status(400).send('Invalid request');
    }
  });

module.exports = router;
