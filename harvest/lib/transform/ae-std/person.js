import jsonpath from 'jsonpath';
import fs from 'fs';
import md5 from 'md5';
import cache from '../../cache.js';
import { config, logger } from '@ucd-lib/experts-commons';
import path from 'path';

import {getNodeByType, sortJsonArrayByIdAndKeys, SHORT_TYPES, asArray} from '../utils.js';

// ---- helpers ----
const uniq = arr => Array.from(new Set((arr || []).filter((v) => v != null)));

function uniqById(nodes = []) {
  const seen = new Set();
  const out = [];
  for (const n of nodes) {
    const id = n && n['@id'];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(n);
  }
  return out;
}

function pushUniqueById(resultArr, node) {
  const id = node && node['@id'];
  if (!id) { resultArr.push(node); return; }
  const i = resultArr.findIndex(x => x && x['@id'] === id);
  if (i === -1) resultArr.push(node);
  else resultArr[i] = node; // replace with latest version
}

function joinNonEmpty(parts, sep = ', ') {
  return (parts || []).filter(v => v != null && String(v).trim() !== '').join(sep);
}

/**
 * @description Check if an ODR listing field is marked private.
 * IAM uses 'N' on the *WwwFlag fields to hide a value from the web.
 * @param {Object} listing ODR directory listing
 * @param {String} field field prefix, ie 'email', 'dept', 'title'
 * @returns {Boolean}
 */
function isOdrFieldPrivate(listing, field) {
  return listing?.[`${field}WwwFlag`] === 'N';
}

/**
 * @description Record ODR email/dept/title flags as privacy attributes.
 * Adds one entry per flag present on each listing.
 * @param {Array} listings ODR directory listings
 * @param {Array} privacyAttributes array to push entries onto
 * @returns {Array} privacyAttributes
 */
function recordOdrPrivacy(listings = [], privacyAttributes = []) {
  for (const l of listings) {
    for (const field of ['email', 'dept', 'title']) {
      const flag = l?.[`${field}WwwFlag`];
      if (!flag) continue;
      privacyAttributes.push({
        name: `odr-${field}-privacy`,
        level: flag === 'N' ? 'private' : 'public',
        value: flag,
        listingOrder: l.listingOrder
      });
    }
  }
  return privacyAttributes;
}

function buildOdrDisplayName(lastName, firstName, listing) {
  const left = `${lastName}, ${firstName}`;
  const right = joinNonEmpty([
    isOdrFieldPrivate(listing, 'title') ? null : listing?.title,
    isOdrFieldPrivate(listing, 'dept') ? null : listing?.deptName
  ], ', ');
  return joinNonEmpty([left, right], ' § ');
}

// Approximate SPARQL’s ODR “public/usable” gates by WWW flags
function hasUsableOdr(listing) {
  if (!listing) return false;
  // A title only counts when not marked private
  const hasTitle = Boolean(listing.title && String(listing.title).trim() !== '' && !isOdrFieldPrivate(listing, 'title'));
  // Website still requires explicit WWW flag 'Y' to be considered usable
  const hasWeb   = listing.website && listing.websiteWwwFlag === 'Y';
  // Dept alone no longer triggers an ODR vcard; must have title or website.
  const usable = Boolean(hasTitle || hasWeb);
  // Debug: log non-usable listings to aid investigation of edge cases.
  try {
    if (!usable && logger && typeof logger.debug === 'function') {
      logger.debug(`hasUsableOdr: listing filtered out => ${JSON.stringify(listing)}`);
    }
  } catch (e) {
    // swallow logging errors
  }
  return usable;
}

/**
 * @description Derive PPS email/dept/title visibility from ODR listing flags.
 * If any listing marks a field private ('N'), the PPS value is hidden too.
 * @param {Array} listings ODR directory listings
 * @returns {Object} {emailVisible, deptVisible, titleVisible}
 */
function derivePpsVisibility(listings = []) {
  return {
    emailVisible: !listings.some(l => isOdrFieldPrivate(l, 'email')),
    deptVisible:  !listings.some(l => isOdrFieldPrivate(l, 'dept')),
    titleVisible: !listings.some(l => isOdrFieldPrivate(l, 'title'))
  };
}

function run(expertId, profile, cdl, ucopVocab) {
  const result = [];
  const expertUri = `http://experts.ucdavis.edu/expert/${expertId}`;
  const privacyAttributes = [];

  // --- Basic profile pulls
  const iamId        = jsonpath.value(profile, '$["@graph"][0].iamId');
  const iamUserId    = jsonpath.value(profile, '$["@graph"][0].userId') ||
                       jsonpath.value(profile, '$["@graph"][0].userID') ||
                       jsonpath.value(profile, '$["@graph"][0].iamUserId');
  const email        = jsonpath.value(profile, '$["@graph"][0].email');
  const firstName    = jsonpath.value(profile, '$["@graph"][0].dFirstName');
  const middleName   = jsonpath.value(profile, '$["@graph"][0].dMiddleName');
  const lastName     = jsonpath.value(profile, '$["@graph"][0].dLastName');
  // Prefer the directory preferred last name when present (mirror old SPARQL behavior)
  const preferredLname = jsonpath.value(profile, '$["@graph"][0].directory.displayName.preferredLname');
  const lastNameCandidate = preferredLname || lastName;
  // Prefer the directory preferred middle name when present to match legacy behavior
  const preferredMname = jsonpath.value(profile, '$["@graph"][0].directory.displayName.preferredMname');
  // Use preferred middle name if present; otherwise treat as absent for vcard emission
  const middleNameUsed = preferredMname || null;
  // Normalize ALL-CAPS first/middle/last (>=2 chars) to Capitalized (e.g. WILLIAM -> William)
  const normalizeAllCaps = s =>
    (typeof s === 'string' && /^[A-Z][A-Z\-']+$/.test(s))
      ? (s.charAt(0) + s.slice(1).toLowerCase())
      : s;
  const formattedFirstName = normalizeAllCaps(firstName);
  const formattedMiddleName = normalizeAllCaps(middleNameUsed);
  const formattedLastName = normalizeAllCaps(lastNameCandidate);
  const isFaculty    = jsonpath.value(profile, '$["@graph"][0].isFaculty') || false;
  const isHSEmployee = jsonpath.value(profile, '$["@graph"][0].isHSEmployee') || false;
  const pronouns     = jsonpath.value(profile, '$["@graph"][0].directory.displayName.preferredPronouns');

  const directoryListings = jsonpath.value(profile, '$["@graph"][0].directory.listings') || [];
  recordOdrPrivacy(directoryListings, privacyAttributes);

  const ppsAssociations   = jsonpath.value(profile, '$["@graph"][0].ppsAssociations') || [];
  // SPARQL construct requires a matching iam:ppsAssociations blank node providing assocRank, titleOfficialName, titleCode, deptCode, deptOfficialName.
  // Mirror by gating: if none present with all required fields, emit empty result.
  const viablePpsAssociations = (Array.isArray(ppsAssociations) ? ppsAssociations : [ppsAssociations]).filter(a => a &&
    a.assocRank != null &&
    a.titleOfficialName &&
    a.titleCode &&
    a.deptCode &&
    (a.deptDisplayName || a.deptOfficialName)
  );
  if (!viablePpsAssociations.length) {
    logger.warn(`No viable PPS associations found for user ${expertId} (found ${ppsAssociations.length} total, ${viablePpsAssociations.length} with required fields)`);
    return {
      result: [], 
      isPublic: false,
      noPPSAssociations: true, // flag to indicate this specific gating reason
      odrPrivacy: null, 
      cdlPrivacy: null,
      privacyAttributes
    }; // gate to empty result if no viable PPS associations
  }

  // ODR visibility gate (SPARQL sets ?odr_is_visible via nameWwwFlag=N ⇒ false)
  const odrNameWwwFlag = jsonpath.value(profile, '$["@graph"][0].directory.displayName.nameWwwFlag');
  const odrIsVisible   = odrNameWwwFlag === 'N' ? false : true;
  const odrPrivacy = {
    nameWwwFlag: odrNameWwwFlag,
    value: odrIsVisible
  }

  // --- SPARQL bind.rq template join gating ---
  // Need: IAM userID present; CDL user graph with category "user" & is-public "true" & is-login-allowed "true"; nameWwwFlag === 'Y'
  // const cdlUserGraphs = (cdl['@graph'] || []).filter(g => {
  //   const obj = g && g['api:object'];
  //   if (!obj) return false;
  //   const cat = obj['api:category'] || obj['category'];
  //   return cat === 'user' && obj['api:is-public'] === 'true' && obj['api:is-login-allowed'] === 'true';
  // });
  const cdlUserGraphs = asArray(cdl['@graph']);
  const cdlUserGraph = cdlUserGraphs[0];

  // v5.5 jsonatom-to-jsonld: each @graph entry is the api:object
  // v6.13 jsonatom-to-jsonld: each @graph entry is the api:object (users/publications)
  // but older cached data and some paths may still wrap as { api:object: {...} }.
  const cdlObj = (cdlUserGraph && (cdlUserGraph['api:object'] || cdlUserGraph)) || {};

  const cdlUsername = cdlObj && (cdlObj['api:username'] || cdlObj['username']);
  const joinedUserId = cdlUsername && /@ucdavis\.edu$/i.test(cdlUsername)
    ? cdlUsername.replace(/@ucdavis\.edu$/i, '')
    : null;

  // Keeping old gating logic around for now.  Just sending a good old WARN
  if (!iamUserId || !joinedUserId || iamUserId !== joinedUserId || odrNameWwwFlag !== 'Y') {
    logger.warn(`Gating failed for user ${expertId}: iamUserId=${iamUserId}, joinedUserId=${joinedUserId}, odrNameWwwFlag=${odrNameWwwFlag}`);
  //   return {
  //     result: [],
  //     isPublic: false, 
  //     odrPrivacy,
  //     cdlPrivacy: null,
  //     privacyAttributes
  //   };
  }

  // CDL user object fields sourced from gated user graph only
  // (normalised to direct object above)
  // Elements v6.13 removed api:is-public; derive public-ness from privacy-level.
  // Keep a legacy fallback when api:is-public exists (v5.5).
  const cdlPrivacyLevel = cdlObj['api:privacy-level'] || cdlObj['privacy-level'];
  const legacyIsPublic = cdlObj['api:is-public'];
  const cdlIsPublic = (legacyIsPublic !== undefined)
    ? (legacyIsPublic === 'true' || legacyIsPublic === true)
    : (cdlPrivacyLevel === 'Public');
  const cdlIsLoginAllowed = cdlObj['api:is-login-allowed'] === 'true' || cdlObj['api:is-login-allowed'] === true;
  const cdlCategory = cdlObj['category'];
  const cdlUserFirstName = cdlObj['api:first-name'] || cdlObj['first-name'];
  const cdlUserLastName  = cdlObj['api:last-name']  || cdlObj['last-name'];
  const cdlDepartment    = cdlObj['api:department'] || cdlObj['department'];
  const cdlPosition      = cdlObj['api:position']   || cdlObj['position'];
  // The oapolicy/user identifier association ark (keep existing logic using id if present)
  const cdlUserId        = cdlObj.id; // retained for legacy identifier list

  const cdlPrivacy = {
    'is-public': cdlIsPublic,
    'privacy-level': cdlPrivacyLevel,
    'is-login-allowed': cdlIsLoginAllowed,
    category: cdlCategory || null,
    value : (cdlIsPublic && cdlPrivacyLevel === 'Public' && cdlIsLoginAllowed && cdlCategory === 'user')
  }

  // Overview / research-interests / teaching-summary only from this gated user graph
  // (native fields under records/record/native/field with privacy public already pre-filtered upstream)
  // NOTE: v6.13 normalization makes each @graph entry the direct api:object, so query against cdlObj.
  const nativeFields = jsonpath.query(cdlObj, '$["api:records"]["api:record"]["api:native"]["api:field"]') || [];
  const flattenNative = Array.isArray(nativeFields) ? nativeFields.flatMap(f => Array.isArray(f) ? f : [f]) : [];
  function extractFieldText(name) {
    const node = flattenNative.find(f => f && f.name === name);
    const textNode = node && node['api:text'];
    if( !textNode ) return null;
    privacyAttributes.push({name, level: textNode['privacy']});
    if( textNode['privacy'] !== 'public' ) return null; 
    return textNode['$t'] || null;
  }
  const cdlOverview          = extractFieldText('overview');
  const cdlResearchInterests = extractFieldText('research-interests');
  const cdlTeachingSummary   = extractFieldText('teaching-summary');

  // Extract websites ONLY from gated user graph
  const websiteFields = flattenNative.filter(f => f && f.name === 'personal-websites');
  const cdlWebsites = websiteFields
    .flatMap(field => asArray(field['api:web-addresses']?.['api:web-address']))
    .filter(w => {
      if( w && w['privacy'] ) {
        privacyAttributes.push({name: 'personal-websites', level: w['privacy'], value: w['api:url']});
      }
      return (w && w['privacy'] === 'public')
    })

  // Identifier associations inside gated user graph
  const assocNodes = jsonpath.query(cdlObj, '$["api:user-identifier-associations"]["api:user-identifier-association"]') || [];
  const assocArray = Array.isArray(assocNodes) ? assocNodes.flatMap(a => Array.isArray(a) ? a : [a]) : [];
  function findAssoc(scheme) {
    const node = assocArray.find(a => a && a.scheme === scheme);
    return node && node['$t'];
  }
  const orcidId      = findAssoc('orcid');
  const scopusIds    = assocArray.filter(a => a && a.scheme === 'scopus-author-id').map(a => a['$t']).filter(Boolean);
  const researcherId = findAssoc('researcherid');

  // --- Name variations (canonical ordering incl full middle name)
  // Use the same last-name candidate for matching (preferredLname if present, otherwise IAM last)
  const rawLast = (lastNameCandidate || '').toLowerCase();
  const cleanLast = rawLast.replace(/[^a-z]/g,'');
  const cleanFirst = (firstName || '').toLowerCase().replace(/[^a-z]/g,'');
  const cleanMiddle = (middleNameUsed || '').toLowerCase().replace(/[^a-z]/g,'');
  const nameVariants = [
    `${cleanLast}_${cleanFirst.charAt(0)}`,
    ...(cleanMiddle ? [`${cleanLast}_${cleanFirst.charAt(0)}${cleanMiddle.charAt(0)}`] : []),
    `${cleanLast}_${cleanFirst}`,
    ...(cleanMiddle ? [`${cleanLast}_${cleanFirst}${cleanMiddle.charAt(0)}`] : []),
    ...(cleanMiddle ? [`${cleanLast}_${cleanFirst}${cleanMiddle}`] : [])
  ];
  const nameMatches = uniq(nameVariants.filter(v => v));

  // --- Expert node
  const expertType = (isFaculty ? "http://vivoweb.org/ontology/core#FacultyMember" : "http://vivoweb.org/ontology/core#NonAcademic");
  const isPublic = odrIsVisible && cdlPrivacy.value; 

  const expert = {
    "@id": expertUri,
    "@type": [
      "http://schema.library.ucdavis.edu/schema#Expert",
      "http://schema.org/Person",
      expertType
    ],
    "http://www.w3.org/2000/01/rdf-schema#label": [{ "@value": `${formattedLastName}, ${formattedFirstName}` }],
    // TODO: JM this is only controlled by ODR?  What about CDL visibility rules?
    "http://schema.library.ucdavis.edu/schema#is-visible": [
      { "@type": "http://www.w3.org/2001/XMLSchema#boolean", "@value": String(isPublic) }
    ],
    "http://schema.library.ucdavis.edu/schema#isHSEmployee": [
      { "@type": "http://www.w3.org/2001/XMLSchema#boolean", "@value": String(isHSEmployee) }
    ],
    "http://schema.library.ucdavis.edu/schema#name_match": nameMatches.map(v => ({ "@value": v })),
    "http://www.w3.org/2006/vcard/ns#hasName": [{ "@id": `ark:/87287/d7c08j/user/${iamId}#name` }]
  };

  if (orcidId)  expert["http://vivoweb.org/ontology/core#orcidId"]     = [{ "@value": orcidId }];
  if (scopusIds && scopusIds.length) expert["http://vivoweb.org/ontology/core#scopusId"] = scopusIds.map(v => ({ "@value": v }));
  if (researcherId) expert["http://vivoweb.org/ontology/core#researcherId"] = [{ "@value": researcherId }];
  if (cdlOverview) expert["http://vivoweb.org/ontology/core#overview"] = [{ "@value": cdlOverview }];
  if (cdlResearchInterests) expert["http://schema.library.ucdavis.edu/schema#researchInterests"] = [{ "@value": cdlResearchInterests }];
  if (cdlTeachingSummary)  expert["http://schema.library.ucdavis.edu/schema#teachingSummary"]   = [{ "@value": cdlTeachingSummary }];

  // --- schema:identifier (mailto hidden when ODR email private)
  const { emailVisible: ppsEmailVisible, deptVisible: ppsDeptVisible, titleVisible } = derivePpsVisibility(directoryListings);
  const identifiers = [
    { "@id": expertUri },
    { "@id": `ark:/87287/d7c08j/user/${iamId}` },
    ...(cdlUserId ? [{ "@id": `ark:/87287/d7mh2m/user/${cdlUserId}` }] : []),
    ...(ppsEmailVisible && !isHSEmployee && email ? [{ "@id": `mailto:${email}` }] : []),
    ...(orcidId ? [{ "@id": `http://orcid.org/${orcidId}` }] : []),
    ...(scopusIds && scopusIds.length ? scopusIds.map(id => ({ "@id": `https://www.scopus.com/authid/detail.uri?authorId=${id}` })) : []),
    ...(researcherId ? [{ "@id": `https://www.webofscience.com/wos/author/record/${researcherId}` }] : [])
  ];
  expert["http://schema.org/identifier"] = uniqById(identifiers);

  // --- Name record
  const nameRecord = {
    "@id": `ark:/87287/d7c08j/user/${iamId}#name`,
    "@type": ["http://www.w3.org/2006/vcard/ns#Name"],
    "http://www.w3.org/2006/vcard/ns#familyName": [{ "@value": formattedLastName }],
    "http://www.w3.org/2006/vcard/ns#givenName": [{ "@value": formattedFirstName }]
  };
  // Emit middleName only when the directory preferred middle name exists (formattedMiddleName set)
  if (formattedMiddleName) {
    nameRecord["http://www.w3.org/2006/vcard/ns#middleName"] = [{ "@value": formattedMiddleName }];
  }
  if (pronouns)   nameRecord["http://www.w3.org/2006/vcard/ns#pronouns"]   = [{ "@value": pronouns }];
  pushUniqueById(result, nameRecord);

  // --- ODR listings: keep only usable/public ones
  const odrListings = (directoryListings || []).filter(hasUsableOdr);
  const hasOdr = odrListings.length > 0;
  const ppsPreferred = !hasOdr;
  const odrPreferred = hasOdr;

  // --- PPS contacts
  // Visibility for PPS contacts is derived earlier via derivePpsVisibility(directoryListings)

  for (const pps of (viablePpsAssociations || [])) {
    const ucopVocabArray = Array.isArray(ucopVocab) ? ucopVocab : [];
    let ucopPrefLabel = ucopVocabArray.find(code => code['@id'] === pps.titleCode);
    if (ucopPrefLabel) ucopPrefLabel = ucopPrefLabel.prefLabel;
    const trimmedOfficialTitle = (pps.titleOfficialName || '').replace(/\s-.*$/, '');
    // only include title/dept in name when public
    const ppsNameSuffix = joinNonEmpty([
      titleVisible ? (ucopPrefLabel || pps.titleDisplayName) : null,
      ppsDeptVisible ? pps.deptDisplayName : null
    ], ', ');

    const ppsContact = {
      "@id": `ark:/87287/d7c08j/user/${iamId}#pps-${pps.assocRank + 10}`,
      "@type": ["http://www.w3.org/2006/vcard/ns#Individual"],
      "http://schema.org/name": [
        { "@value": joinNonEmpty([`${formattedLastName}, ${formattedFirstName}`, ppsNameSuffix], ' § ') }
      ],
      "http://schema.library.ucdavis.edu/schema#isPreferred": [
        { "@type": "http://www.w3.org/2001/XMLSchema#boolean", "@value": String(ppsPreferred) }
      ],
      "http://www.w3.org/2006/vcard/ns#hasName":  [{ "@id": `ark:/87287/d7c08j/user/${iamId}#name` }],
      "http://vivoweb.org/ontology/core#rank": [
        { "@type": "http://www.w3.org/2001/XMLSchema#integer", "@value": String(pps.assocRank + 10) }
      ]
    };

    if (ppsEmailVisible && !isHSEmployee && email) {
      ppsContact["http://www.w3.org/2006/vcard/ns#hasEmail"] = [{ "@id": `mailto:${email}` }];
    }
    if (ppsDeptVisible && pps.deptCode && pps.deptDisplayName) {
      ppsContact["http://www.w3.org/2006/vcard/ns#hasOrganizationalUnit"] = [
        { "@id": `ark:/87287/d7c08j/dept/${pps.deptCode}` }
      ];
      pushUniqueById(result, {
        "@id": `ark:/87287/d7c08j/dept/${pps.deptCode}`,
        "@type": ["http://www.w3.org/2006/vcard/ns#Organization"],
        "http://www.w3.org/2006/vcard/ns#title": [{ "@value": pps.deptDisplayName }]
      });
    }
    if (titleVisible && pps.titleCode && trimmedOfficialTitle) {
      ppsContact["http://www.w3.org/2006/vcard/ns#hasTitle"] = [
        { "@id": `ark:/87287/d7c08j/position/${pps.titleCode}` }
      ];
      const titleNode = {
        "@id": `ark:/87287/d7c08j/position/${pps.titleCode}`,
        "@type": ["http://www.w3.org/2006/vcard/ns#Title"],
        "http://www.w3.org/2006/vcard/ns#title": [{ "@value": trimmedOfficialTitle }]
      };
      if (ucopPrefLabel) {
        titleNode["http://www.w3.org/2004/02/skos/core#prefLabel"] = [{ "@value": ucopPrefLabel }];
      }
      pushUniqueById(result, titleNode);
    }
    pushUniqueById(result, ppsContact);
  }

  // --- ODR contacts
  if (hasOdr) {
    for (const listing of odrListings) {
      const base = `ark:/87287/d7c08j/user/${iamId}#odr-${listing.listingOrder}`;
      const odrContact = {
        "@id": base,
        "@type": ["http://www.w3.org/2006/vcard/ns#Individual"],
        "http://schema.org/name": [{ "@value": buildOdrDisplayName(formattedLastName, formattedFirstName, listing) }],
        "http://schema.library.ucdavis.edu/schema#isPreferred": [
          { "@type": "http://www.w3.org/2001/XMLSchema#boolean", "@value": String(odrPreferred) }
        ],
        "http://www.w3.org/2006/vcard/ns#hasName": [{ "@id": `ark:/87287/d7c08j/user/${iamId}#name` }],
        "http://vivoweb.org/ontology/core#rank": [
          { "@type": "http://www.w3.org/2001/XMLSchema#integer", "@value": String(listing.listingOrder) }
        ]
      };
      // Removed unconditional email emission; gate by emailWwwFlag==='Y' and not HSEmployee
      // SPARQL-aligned ODR email: when listing.emailWwwFlag === 'Y' and user not HSEmployee,
      // use listing.email if present, otherwise fall back to default profile email.
      if (listing.emailWwwFlag === 'Y' && !isHSEmployee) {
        const odrEmail = listing.email || email;
        if (odrEmail) {
          odrContact["http://www.w3.org/2006/vcard/ns#hasEmail"] = [{ "@id": `mailto:${odrEmail}` }];
        }
      }
      if (listing.deptCode && listing.deptName && !isOdrFieldPrivate(listing, 'dept')) {
        odrContact["http://www.w3.org/2006/vcard/ns#hasOrganizationalUnit"] = [
          { "@id": `ark:/87287/d7c08j/dept/odr/${listing.deptCode}` }
        ];
        pushUniqueById(result, {
          "@id": `ark:/87287/d7c08j/dept/odr/${listing.deptCode}`,
          "@type": ["http://www.w3.org/2006/vcard/ns#Organization"],
          "http://www.w3.org/2006/vcard/ns#title": [{ "@value": listing.deptName }]
        });
      }
      if (listing.title && !isOdrFieldPrivate(listing, 'title')) {
        const tid = `ark:/87287/d7c08j/position/odr/${md5(listing.title)}`;
        odrContact["http://www.w3.org/2006/vcard/ns#hasTitle"] = [{ "@id": tid }];
        pushUniqueById(result, {
          "@id": tid,
          "@type": ["http://www.w3.org/2006/vcard/ns#Title"],
          "http://www.w3.org/2006/vcard/ns#title": [{ "@value": listing.title }]
        });
      }
      // Reintroduce websiteWwwFlag gate: only emit URL when flag is 'Y'
      if (listing.websiteWwwFlag === 'Y' && listing.website) {
        const urlId = `${base}-url`;
        odrContact["http://www.w3.org/2006/vcard/ns#hasURL"] = [{ "@id": urlId }];
        pushUniqueById(result, {
          "@id": urlId,
          "@type": ["http://www.w3.org/2006/vcard/ns#URL"],
          "http://www.w3.org/2006/vcard/ns#url": [{ "@value": listing.website }]
        });
      }
      pushUniqueById(result, odrContact);
    }
  }

  // --- OAP (CDL) vcard
  const oapVcard = {
    "@id": `${expertUri}#vcard-oap-1`,
    "@type": ["http://www.w3.org/2006/vcard/ns#Individual"],
    "http://schema.library.ucdavis.edu/schema#isPreferred": [
      { "@type": "http://www.w3.org/2001/XMLSchema#boolean", "@value": "false" }
    ],
    "http://schema.org/name": [
      // CDL position/dept follow the ODR privacy flags
      { "@value": `${cdlUserLastName || formattedLastName}, ${cdlUserFirstName || formattedFirstName} § ${(titleVisible && cdlPosition) || ""}, ${(ppsDeptVisible && cdlDepartment) || ""}` }
    ],
    "http://vivoweb.org/ontology/core#rank": [
      { "@type": "http://www.w3.org/2001/XMLSchema#integer", "@value": "20" }
    ],
    "http://www.w3.org/2006/vcard/ns#hasName": [{ "@id": `${expertUri}#vcard-oap-1-name` }]
  };

  const websitesRaw = (cdlWebsites || []);
  const websitesDeDuped = [];
  const seenUrls = new Set();
  for (const w of websitesRaw) {
    const url = w?.["api:url"];
    if (!url || seenUrls.has(url)) continue;
    seenUrls.add(url);
    websitesDeDuped.push(w);
  }
  if (websitesDeDuped.length) {
    oapVcard["http://www.w3.org/2006/vcard/ns#hasURL"] = [];
    websitesDeDuped.forEach((w, index) => {
      const url = w["api:url"];
      const urlId = `${expertUri}#vcard-oap-1-web-${index}`;
      oapVcard["http://www.w3.org/2006/vcard/ns#hasURL"].push({ "@id": urlId });
      const node = {
        "@id": urlId,
        "@type": ["http://www.w3.org/2006/vcard/ns#URL"],
        "http://www.w3.org/2006/vcard/ns#url": [{ "@value": url }],
        "http://vivoweb.org/ontology/core#rank": [
          { "@type": "http://www.w3.org/2001/XMLSchema#integer", "@value": String(index) }
        ]
      };
      const apiType = w["api:type"];
      if (apiType) {
        node["@type"].push(`http://schema.library.ucdavis.edu/schema#URL_${apiType}`);
      }
      if (w["api:label"]) node["http://www.w3.org/2006/vcard/ns#title"] = [{ "@value": w["api:label"] }];
      pushUniqueById(result, node);
    });
  }
  pushUniqueById(result, oapVcard);

  // OA vcard name: prefer CDL-provided family/given when available (matches SPARQL behavior)
  const oapFamilyName = cdlUserLastName || formattedLastName;
  const oapGivenName = cdlUserFirstName || formattedFirstName;
  pushUniqueById(result, {
    "@id": `${expertUri}#vcard-oap-1-name`,
    "@type": ["http://www.w3.org/2006/vcard/ns#Name"],
    "http://www.w3.org/2006/vcard/ns#familyName": [{ "@value": oapFamilyName }],
    "http://www.w3.org/2006/vcard/ns#givenName": [{ "@value": oapGivenName }]
  });

  // --- SPARQL-aligned FoR & Availability logic (no publication threshold)
  // Collect ONLY user-category graph entries (to mirror ?cdl_id oap:category "user")
  const userGraphsForKeywords = cdlUserGraphs; // already gated
  function extractAllLabelsKeywords(userGraphObj) {
    const out = [];
    // v5.5 cached shape: {"api:object": {...}}
    // v6.13 shape: the graph entry IS the object
    const obj = userGraphObj && (userGraphObj['api:object'] || userGraphObj);
    if (!obj) return out;
    const allLabels = obj['api:all-labels'];
    if (!allLabels) return out;
    const keywordsContainer = allLabels['api:keywords'];
    if (!keywordsContainer) return out;
    const kw = keywordsContainer['api:keyword'];
    if (!kw) return out;
    if (Array.isArray(kw)) {
      for (const k of kw) if (k && typeof k['$t'] === 'string' && typeof k.scheme === 'string') out.push(k);
    } else if (typeof kw === 'object') {
      if (kw && typeof kw['$t'] === 'string' && typeof kw.scheme === 'string') out.push(kw);
    }
    return out;
  }
  const userAllLabelKeywords = userGraphsForKeywords.flatMap(g => extractAllLabelsKeywords(g));
  const userForKeywords = userAllLabelKeywords.filter(k => k.scheme === 'for' && typeof k['$t'] === 'string');
  const userAvailKeywords = userAllLabelKeywords.filter(k => k.scheme === 'c-ucd-avail' && typeof k['$t'] === 'string');

  // Build FoR concepts exactly like SPARQL: id uses numeric code portion; prefLabel is text after code
  const forConcepts = [];
  const seenForCodes = new Set();
  for (const k of userForKeywords) {
    const raw = k['$t'];
    const spaceIdx = raw.indexOf(' ');
    const code = spaceIdx > 0 ? raw.substring(0, spaceIdx) : raw; // numeric code
    const label = spaceIdx > 0 ? raw.substring(spaceIdx + 1) : raw; // label after code
    if (seenForCodes.has(code)) continue; // de-dup
    seenForCodes.add(code);
    const conceptId = `ark:/87287/d7mh2m/keyword/for/${code}`;
    forConcepts.push({ '@id': conceptId });
    pushUniqueById(result, {
      '@id': conceptId,
      '@type': ['http://www.w3.org/2004/02/skos/core#Concept'],
      'http://www.w3.org/2004/02/skos/core#inScheme': [{ '@id': 'ark:/87287/d7mh2m/keyword/for/' }],
      'http://www.w3.org/2004/02/skos/core#prefLabel': [{ '@value': label }],
      'http://vivoweb.org/ontology/core#researchAreaOf': [{ '@id': expertUri }]
    });
  }
  if (forConcepts.length) {
    expert['http://vivoweb.org/ontology/core#hasResearchArea'] = uniqById(forConcepts);
  }

  // Availability concepts from all-labels only
  const availConcepts = [];
  const seenAvail = new Set();
  for (const k of userAvailKeywords) {
    const rawLabel = k['$t'];
    if (!rawLabel || seenAvail.has(rawLabel)) continue;
    seenAvail.add(rawLabel);
    const conceptId = `ark:/87287/d7mh2m/keyword/c-ucd-avail/${encodeURIComponent(rawLabel)}`;
    availConcepts.push({ '@id': conceptId });
    pushUniqueById(result, {
      '@id': conceptId,
      '@type': ['http://www.w3.org/2004/02/skos/core#Concept'],
      'http://www.w3.org/2004/02/skos/core#inScheme': [{ '@id': 'ark:/87287/d7mh2m/keyword/c-ucd-avail/' }],
      'http://www.w3.org/2004/02/skos/core#prefLabel': [{ '@value': rawLabel }],
      'http://schema.library.ucdavis.edu/schema#availabilityOf': [{ '@id': expertUri }]
    });
  }
  if (availConcepts.length) {
    expert['http://schema.library.ucdavis.edu/schema#hasAvailability'] = uniqById(availConcepts);
  }
  // (Removed publication-based qualification logic to match provided CONSTRUCT query which emits all user-level keywords.)

  // --- ARG_2000028 links (vcard group)
  const argLinks = [
    ...(hasOdr ? odrListings.map(l => ({ "@id": `ark:/87287/d7c08j/user/${iamId}#odr-${l.listingOrder}` })) : []),
    ...viablePpsAssociations.map(a => ({ "@id": `ark:/87287/d7c08j/user/${iamId}#pps-${a.assocRank + 10}` })),
    { "@id": `${expertUri}#vcard-oap-1` }
  ];
  expert["http://purl.obolibrary.org/obo/ARG_2000028"] = uniqById(argLinks);

  // --- Push expert
  pushUniqueById(result, expert);
  return {
    result, 
    isPublic,
    odrPrivacy,
    cdlPrivacy,
    noPPSAssociations: false, // explicit false to distinguish from gating skip
    privacyAttributes
  };
}

async function jsonLdToPerson(userCacheName, expertId, odrFile, cdlFiles, ucopVocabFile) {
  logger.info(`Running AE std person transformation for user: ${userCacheName}`);
  const profile = JSON.parse(await cache.read(odrFile));
  let cdlData = { '@graph': [] };
  for ( let cdlFilePath of cdlFiles ) {
    logger.info(`Processing person file: ${cdlFilePath}`);
    const cdl = JSON.parse(await cache.read(cdlFilePath));
    let graph = cdl['@graph'] || [];
    if (!Array.isArray(graph)) graph = [graph];
    cdlData['@graph'].push(...graph);
  }

  // TODO: add this to caskfs
  let ucopVocab = JSON.parse(fs.readFileSync(ucopVocabFile, 'utf8'));
  if (ucopVocab['@graph'] && ucopVocab['@graph'].length > 0) ucopVocab = ucopVocab['@graph'][0];
  if (!profile['@graph'][0].expertId) profile['@graph'][0].expertId = userCacheName.replace(/@.*/g, '');
  
  let {result, isPublic, odrPrivacy, cdlPrivacy, privacyAttributes, noPPSAssociations} = run(expertId, profile, cdlData, ucopVocab);
  result = sortJsonArrayByIdAndKeys(result);

  await cache.writeUserAsset(
    userCacheName,
    path.join(config.cache.aeStdFormatDir, 'person.jsonld'),
    result
  );

  if( !isPublic ) {
    logger.info(`Result for user ${userCacheName} is not public. Privacy details: ODR privacy=${JSON.stringify(odrPrivacy)}, CDL privacy=${JSON.stringify(cdlPrivacy)}`);
  }

  return {isPublic, odrPrivacy, cdlPrivacy, privacyAttributes, noPPSAssociations};
}

export { run, jsonLdToPerson };