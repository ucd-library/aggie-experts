/**
 * MIV postgres projection: grants + roles.
 *
 * Source: ae-std/rel/{relationshipUri}.jsonld for each grant the user has a
 * role on, plus ae-std/person.jsonld for the user identity.
 *
 * Target tables (all in the `api` schema):
 *   - "user"             (identity columns only — managed via ApiUser)
 *   - "grant"            (grant master data)
 *   - grant_type         (lookup, seeded by schema.sql, auto-grown if needed)
 *   - role_type          (lookup, shared with works)
 *   - expert_grant_role  (junction)
 *
 * Usage:
 *   const miv = new MivApi();
 *   await miv.load({ user, metadata, files });
 */

import { logger, getYearWeek } from '@ucd-lib/experts-commons';
import PgClient from '../pg-client.js';
import PgJsonld from '../pg-jsonld.js';
import ApiUser from './user.js';
import { withTxnRetry, seedLookupUris, sortedUnique, byKey } from './txn.js';

const NAME_SUFFIX_RE = /^(jr|sr|ii|iii|iv)$/;
/**
 * Normalize a display name into one or more comparable forms.
 * Expects "Lastname, Firstname [Middle] [Suffix]" format.
 * Returns lowercase alpha-only variants like ["bishop,matthew"].
 * For compound surnames also returns a core-token variant.
 * @param {string} raw
 * @returns {string[]}
 */
function normalizeNameVariants(raw) {
  if (!raw) return [];
  let n = String(raw).replace(/^[^:]+:\s*/, '');
  n = n.replace(/\(.*?\)/g, '');
  const parts = n.split(',');
  if (parts.length >= 2) {
    const lastRaw = parts[0].trim();
    const givenRaw = parts[1].trim();
    const last = lastRaw.toLowerCase().replace(/[^a-z]/g, '');
    const given = (givenRaw.split(/\s+/)[0] || '').toLowerCase().replace(/[^a-z]/g, '');
    if (!last && !given) return [];
    const variants = [`${last},${given}`];
    const lastTokens = lastRaw.split(/\s+/).filter(Boolean);
    if (lastTokens.length > 1) {
      let coreLast = '';
      for (let i = lastTokens.length - 1; i >= 0; i--) {
        const t = lastTokens[i].toLowerCase().replace(/[^a-z]/g, '');
        if (!t || NAME_SUFFIX_RE.test(t)) continue;
        coreLast = t;
        break;
      }
      if (coreLast && coreLast !== last) variants.push(`${coreLast},${given}`);
    }
    return variants;
  }
  const fallback = n.toLowerCase().replace(/[^a-z,]/g, '');
  return fallback ? [fallback] : [];
}

class MivApi {
  /**
   * @param {Object} [opts]
   * @param {string} [opts.schema='api']
   */
  constructor({ schema = PgJsonld.SCHEMA_NAME } = {}) {
    PgJsonld.assertSchemaName(schema);
    this.schema = schema;
    this.user = new ApiUser({ schema });
  }

  // --------------------------------------------------------------------------
  // Grant builders (read a compacted/webapp-shape grant doc)
  // --------------------------------------------------------------------------

  _getGrantNode(grantDoc={}) {
    return PgJsonld.asArray(grantDoc['@graph'])
      .find(node => PgJsonld.hasType(node, 'Grant')) || null;
  }

  buildGrantRecord(grantDoc={}) {
    const grantNode = this._getGrantNode(grantDoc);
    if (!grantNode?.['@id']) return null;

    return {
      grant_id: grantNode['@id'],
      title: PgJsonld.trimGrantTitle(grantNode.name) || grantNode.name || grantNode.title || null,
      sponsor_id: grantNode.sponsorAwardId || null,
      sponsor_name: grantNode?.assignedBy?.name || null,
      total_award_amount: PgJsonld.toNumberOrNull(grantNode.totalAwardAmount),
      start_date: PgJsonld.toDateOrNull(grantNode?.dateTimeInterval?.start?.dateTime),
      end_date: PgJsonld.toDateOrNull(grantNode?.dateTimeInterval?.end?.dateTime),
      status: grantNode.status || null,
      raw_payload: grantNode,
      grant_type_uris: PgJsonld.asArray(grantNode['@type']).filter(t => typeof t === 'string')
    };
  }

  buildGrantRoles(grantDoc={}) {
    const grantNode = this._getGrantNode(grantDoc);
    if (!grantNode) return [];

    return PgJsonld.asArray(grantNode.relatedBy)
      .map(role => {
        const roleId = role?.['@id'];
        if (!roleId) return null;

        return {
          role_id: roleId,
          grant_id: grantNode['@id'],
          expert_id: PgJsonld.normalizeExpertId(PgJsonld.getExpertIdFromRole(role)),
          role_type_uri: PgJsonld.pickRoleType(role),
          is_visible: role?.['is-visible'] === true,
          _name: role.name || null
        };
      })
      .filter(Boolean)
      .filter(role => role.grant_id && role.role_type_uri);
  }

  /**
   * Build a map of normalized name variant → expert_id from the user table.
   * Called once per load() invocation so name lookups are O(1) per role.
   * @param {Object} client - pg client
   * @returns {Promise<Map<string, string>>}
   */
  async buildUserNameMap(client) {
    const result = await client.query(
      `SELECT expert_id, expert_raw_payload FROM ${this.schema}."user"
       WHERE expert_raw_payload IS NOT NULL AND expert_id IS NOT NULL`
    );
    const map = new Map();
    for (const row of result.rows) {
      const nameMatches = row.expert_raw_payload?.['http://schema.library.ucdavis.edu/schema#name_match'] || [];
      for (const nm of nameMatches) {
        const val = nm?.['@value'];
        if (val && !map.has(val)) map.set(val, row.expert_id);
      }
    }
    return map;
  }

  /**
   * For roles with a null expert_id, attempt to resolve via name matching
   * against the user table map built by buildUserNameMap().
   * Extracts the fragment from #roleof_* role IDs (e.g. "bishop_matthewa")
   * and matches it against the pre-computed name_match values in expert_raw_payload.
   * @param {Object[]} roles
   * @param {Map<string, string>} userNameMap
   * @returns {Object[]}
   */
  resolveRoleExpertIds(roles, userNameMap) {
    if (!userNameMap?.size) return roles;
    return roles.map(role => {
      if (role.expert_id) return role;
      const match = String(role.role_id || '').match(/#roleof_(.+)$/i);
      const fragment = match?.[1];
      if (fragment) {
        const expertId = userNameMap.get(fragment);
        if (expertId) return { ...role, expert_id: expertId };
      }
      return role;
    });
  }

  // --------------------------------------------------------------------------
  // ae-std → webapp-shape grant doc normalizer
  // --------------------------------------------------------------------------

  /**
   * Convert an ae-std expanded JSON-LD array (from ae-std/rel/*.jsonld) into
   * the compacted `{ '@graph': [grantNode] }` shape that buildGrantRecord /
   * buildGrantRoles expect, resolving all internal @id references along the way.
   *
   * If the input is already an object (e.g. a webapp-format grant doc from a
   * regenerated disassociated work), it is returned unchanged so the caller
   * can handle both formats.
   */
  normalizeAeStdGrantDoc(aeStdData) {
    if (!Array.isArray(aeStdData)) return aeStdData;

    const nodeMap = {};
    for (const node of aeStdData) {
      if (node?.['@id']) nodeMap[node['@id']] = node;
    }

    const grantNode = aeStdData.find(n =>
      PgJsonld.asArray(n['@type']).includes(PgJsonld.URI.GRANT_TYPE)
    );
    if (!grantNode) return null;

    // assignedBy (funder node)
    const assignedById = PgJsonld.asArray(grantNode[PgJsonld.URI.ASSIGNED_BY])[0]?.['@id'];
    const assignedByNode = assignedById ? nodeMap[assignedById] : null;
    const assignedBy = assignedByNode
      ? {
          '@id': assignedByNode['@id'],
          '@type': PgJsonld.toShortType(PgJsonld.asArray(assignedByNode['@type'])[0]),
          name: PgJsonld.firstValue(assignedByNode, PgJsonld.URI.SCHEMA_NAME)
        }
      : undefined;

    // dateTimeInterval -> start / end date nodes
    const intervalId = PgJsonld.asArray(grantNode[PgJsonld.URI.DATE_TIME_INTERVAL])[0]?.['@id'];
    const intervalNode = intervalId ? nodeMap[intervalId] : null;
    let dateTimeInterval;
    if (intervalNode) {
      const startId = PgJsonld.asArray(intervalNode[PgJsonld.URI.DATE_TIME_START])[0]?.['@id'];
      const endId   = PgJsonld.asArray(intervalNode[PgJsonld.URI.DATE_TIME_END])[0]?.['@id'];
      const startNode = startId ? nodeMap[startId] : null;
      const endNode   = endId   ? nodeMap[endId]   : null;
      dateTimeInterval = {
        '@id': intervalNode['@id'],
        start: startNode ? {
          '@id': startNode['@id'],
          dateTime: PgJsonld.firstValue(startNode, PgJsonld.URI.DATE_TIME),
          dateTimePrecision: PgJsonld.toShortPrecision(PgJsonld.firstValue(startNode, PgJsonld.URI.DATE_TIME_PRECISION))
        } : undefined,
        end: endNode ? {
          '@id': endNode['@id'],
          dateTime: PgJsonld.firstValue(endNode, PgJsonld.URI.DATE_TIME),
          dateTimePrecision: PgJsonld.toShortPrecision(PgJsonld.firstValue(endNode, PgJsonld.URI.DATE_TIME_PRECISION))
        } : undefined
      };
    }

    // relatedBy role refs (some may be inline objects, some just { @id } refs)
    const relatedBy = PgJsonld.asArray(grantNode[PgJsonld.URI.RELATED_BY]).map(ref => {
      const roleNode = (Object.keys(ref).length > 1) ? ref : nodeMap[ref['@id']];
      if (!roleNode) return { '@id': ref['@id'] };

      const roleName = PgJsonld.firstValue(roleNode, PgJsonld.URI.SCHEMA_NAME);
      const inheresInId = PgJsonld.asArray(roleNode[PgJsonld.URI.RO_INHERES_IN])[0]?.['@id'];
      const inheresIn = inheresInId ? PgJsonld.stripAeBase(inheresInId) : undefined;

      const relates = PgJsonld.asArray(roleNode[PgJsonld.URI.RELATES])
        .map(r => PgJsonld.stripAeBase(r['@id'] || r))
        .filter(Boolean);

      return {
        '@id': roleNode['@id'],
        '@type': PgJsonld.asArray(roleNode['@type']).map(PgJsonld.toShortType),
        name: roleName,
        inheres_in: inheresIn,
        relates,
        'is-visible': PgJsonld.bool(roleNode, PgJsonld.URI.IS_VISIBLE, false)
      };
    });

    const rawIdentifiers = PgJsonld.asArray(grantNode[PgJsonld.URI.SCHEMA_IDENTIFIER]);
    const identifier = Array.from(new Set(rawIdentifiers
      .map(item => item?.['@id'] ?? item?.['@value'] ?? item)
      .filter(value => typeof value === 'string' && value.trim())
      .map(value => value.trim())));

    const rawTypes = PgJsonld.asArray(grantNode['@type']);
    const shortTypes = rawTypes.map(PgJsonld.toShortType);
    // Sort "Grant" to the end so the specific subtype (Grant_Research, …) wins
    const normalizedTypes = Array.from(new Set(shortTypes.filter(Boolean))).sort((a, b) => {
      if (a === 'Grant') return 1;
      if (b === 'Grant') return -1;
      return 0;
    });

    return {
      '@graph': [{
        '@id':            grantNode['@id'],
        '@type':          normalizedTypes,
        identifier,
        name:             PgJsonld.firstValue(grantNode, PgJsonld.URI.SCHEMA_NAME),
        sponsorAwardId:   PgJsonld.firstValue(grantNode, PgJsonld.URI.SPONSOR_AWARD_ID),
        totalAwardAmount: PgJsonld.firstValue(grantNode, PgJsonld.URI.TOTAL_AWARD_AMOUNT),
        status:           PgJsonld.firstValue(grantNode, PgJsonld.URI.CSL_STATUS),
        assignedBy,
        dateTimeInterval,
        relatedBy
      }]
    };
  }

  // --------------------------------------------------------------------------
  // Upserts
  // --------------------------------------------------------------------------

  /**
   * @description Upsert a single grant row. Any new grant_type uris must
   * already be seeded (see seedLookupUris in load()) so the grant_type_ids
   * lookup resolves them.
   *
   * @param {Object} client pg client
   * @param {Object} row grant record from buildGrantRecord()
   * @param {String} yearWeek current year_week string
   * @returns {Promise}
   */
  async upsertGrant(client, row, yearWeek) {
    await client.query(
      `INSERT INTO ${this.schema}."grant"
        (grant_id, title, sponsor_id, sponsor_name, total_award_amount,
         start_date, end_date, status, raw_payload, grant_type_ids, year_week)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
         ARRAY(SELECT grant_type_id FROM ${this.schema}.grant_type WHERE uri = ANY($10::text[])),
         $11)
       ON CONFLICT (grant_id)
       DO UPDATE SET
        title              = EXCLUDED.title,
        sponsor_id         = EXCLUDED.sponsor_id,
        sponsor_name       = EXCLUDED.sponsor_name,
        total_award_amount = EXCLUDED.total_award_amount,
        start_date         = EXCLUDED.start_date,
        end_date           = EXCLUDED.end_date,
        status             = EXCLUDED.status,
        raw_payload        = EXCLUDED.raw_payload,
        grant_type_ids     = EXCLUDED.grant_type_ids,
        year_week          = EXCLUDED.year_week`,
      [
        row.grant_id,
        row.title,
        row.sponsor_id,
        row.sponsor_name,
        row.total_award_amount,
        row.start_date,
        row.end_date,
        row.status,
        row.raw_payload,
        row.grant_type_uris,
        yearWeek
      ]
    );
  }

  /**
   * @description Replace this expert's expert_grant_role rows for a grant.
   * Must be called after upsertGrant() for the same grant in the same
   * transaction: the grant row lock serializes concurrent replacements. Any
   * new role_type uris must already be seeded (see seedLookupUris in load()).
   * Roles are written in role_id order for consistent locking.
   *
   * @param {Object} client pg client
   * @param {String} grantId grant id
   * @param {Object[]} roles role records from resolveRoleExpertIds()
   * @param {String} expertId expert id of the user being loaded
   * @returns {Promise}
   */
  async replaceGrantRoles(client, grantId, roles, expertId) {
    // Delete this expert's roles and any orphaned rows with no expert linkage
    // (NULL expert_id), which come from old-style harvests before proper
    // inheres_in mapping.
    await client.query(
      `DELETE FROM ${this.schema}.expert_grant_role
       WHERE grant_id = $1 AND (expert_id = $2 OR expert_id IS NULL)`,
      [grantId, expertId]
    );

    for (const role of [...roles].sort(byKey('role_id'))) {
      await client.query(
        `INSERT INTO ${this.schema}.expert_grant_role
          (role_id, grant_id, expert_id, role_type_id, is_visible)
         VALUES ($1, $2, $3,
           (SELECT role_type_id FROM ${this.schema}.role_type WHERE uri = $4),
           $5)
         ON CONFLICT (role_id)
         DO UPDATE SET
          grant_id     = EXCLUDED.grant_id,
          expert_id    = EXCLUDED.expert_id,
          role_type_id = EXCLUDED.role_type_id,
          is_visible   = EXCLUDED.is_visible`,
        [
          role.role_id,
          role.grant_id,
          role.expert_id,
          role.role_type_uri,
          role.is_visible
        ]
      );
    }
  }

  // --------------------------------------------------------------------------
  // Public entry points
  // --------------------------------------------------------------------------

  /**
   * @description Read and normalize the grant files for a user into
   * { grantRecord, roles } entries, de-duplicated by grant_id and sorted by
   * grant_id. Concurrent loads for co-investigators share grant rows, so every
   * load must lock them in the same order to avoid deadlocks. Role expert ids
   * are resolved later, inside the transaction, against the user name map.
   *
   * @param {Object[]} grantFiles file entries with a `path` to an ae-std rel file
   * @returns {Promise<Object[]>} sorted array of { grantRecord, roles }
   */
  async buildGrantEntries(grantFiles=[]) {
    const byId = new Map();

    for (const file of grantFiles) {
      let grantDoc = await PgJsonld.readJson(file.path);
      if (!grantDoc) continue;

      // ae-std rel files are JSON arrays; normalize first.
      if (Array.isArray(grantDoc)) {
        grantDoc = this.normalizeAeStdGrantDoc(grantDoc);
        if (!grantDoc) continue;
      }

      const grantRecord = this.buildGrantRecord(grantDoc);
      if (!grantRecord?.grant_id) continue;

      byId.set(grantRecord.grant_id, {
        grantRecord,
        roles: this.buildGrantRoles(grantDoc)
      });
    }

    return [...byId.values()].sort((a, b) => byKey('grant_id')(a.grantRecord, b.grantRecord));
  }

  /**
   * @description Load the MIV projection (user identity + grants + roles)
   * into postgres for a single user.
   *
   * All file reads happen before the transaction opens. Inside the
   * transaction, lookup uris are seeded first (sorted), then grants are
   * upserted in grant_id order. The transaction is retried on deadlock.
   *
   * @param {Object} opts
   * @param {String} opts.user user email
   * @param {Object} [opts.metadata={}] parsed metadata.json for the user
   * @param {Object[]} [opts.files=[]] personAeStd + grant file entries
   * @returns {Promise}
   */
  async load({ user, metadata={}, files=[] }) {
    const pgClient = new PgClient();
    const personFile = files.find(file => file.type === 'personAeStd');
    const grantFiles = files.filter(file => file.type === 'grant');

    const personDoc = await PgJsonld.readJson(personFile?.path);
    const userRecord = this.user.buildUserRecord({ user, metadata, aeStdPersonDoc: personDoc });

    if (!userRecord?.expert_id || !userRecord?.email) {
      logger.warn({ user }, 'MIV postgres load skipped - missing user/expert identity');
      await pgClient.end();
      return;
    }

    const yearWeek = getYearWeek({allValues: true, asString: true}).yearWeek;

    try {
      const entries = await this.buildGrantEntries(grantFiles);
      const grantTypeUris = sortedUnique(entries.flatMap(e => e.grantRecord.grant_type_uris));
      const roleTypeUris  = sortedUnique(entries.flatMap(e => e.roles.map(r => r.role_type_uri)));

      await withTxnRetry(pgClient, async client => {
        await seedLookupUris(client, `${this.schema}.grant_type`, grantTypeUris);
        await seedLookupUris(client, `${this.schema}.role_type`, roleTypeUris);

        await this.user.upsertUser(client, userRecord, yearWeek);

        const userNameMap = await this.buildUserNameMap(client);

        for (const { grantRecord, roles } of entries) {
          const resolvedRoles = this.resolveRoleExpertIds(roles, userNameMap);
          await this.upsertGrant(client, grantRecord, yearWeek);
          await this.replaceGrantRoles(client, grantRecord.grant_id, resolvedRoles, userRecord.expert_id);
        }
      }, { logContext: { user, projection: 'miv' } });

      logger.info({ user, grantCount: entries.length }, 'MIV postgres load completed');
    } finally {
      await pgClient.end();
    }
  }

}

export default MivApi;
