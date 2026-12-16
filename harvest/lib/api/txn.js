/**
 * Shared transaction helpers for the postgres API projections (MIV, Sitefarm).
 *
 * Multiple harvest load workers run concurrently and touch shared rows
 * (works/grants with multiple co-authors, lookup tables). Callers are expected
 * to acquire row locks in a consistent order (sorted keys) to avoid deadlocks;
 * withTxnRetry is a safety net for anything that still slips through.
 */

import { logger } from '@ucd-lib/experts-commons';

// 40P01 = deadlock_detected, 40001 = serialization_failure
const RETRYABLE_CODES = new Set(['40P01', '40001']);

/**
 * @description Run fn inside BEGIN/COMMIT on the given client. On a deadlock or
 * serialization failure the transaction is rolled back and fn is re-run, up to
 * opts.retries additional times, with a short jittered backoff. Any other error
 * is rolled back and rethrown immediately.
 *
 * @param {Object} client pg client (PgClient or pg.Client) exposing query()
 * @param {Function} fn async function receiving the client; the transaction body
 * @param {Object} [opts]
 * @param {Number} [opts.retries=3] max retry attempts after the first failure
 * @param {Number} [opts.baseDelayMs=100] base backoff delay, scaled by attempt number
 * @param {Object} [opts.logContext={}] extra fields to include in retry log messages
 * @returns {Promise<*>} resolved value of fn
 */
async function withTxnRetry(client, fn, opts={}) {
  const retries = opts.retries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 100;
  const logContext = opts.logContext || {};

  for (let attempt = 0; ; attempt++) {
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        logger.warn({ ...logContext, error: rollbackError.message }, 'Postgres ROLLBACK failed');
      }

      if (!RETRYABLE_CODES.has(error.code) || attempt >= retries) {
        throw error;
      }

      const delay = baseDelayMs * (attempt + 1) + Math.floor(Math.random() * baseDelayMs);
      logger.warn(
        { ...logContext, code: error.code, attempt: attempt + 1, retries, delay },
        'Postgres transaction conflict, retrying'
      );
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

/**
 * @description Insert lookup-table URIs (uri, label=uri) if missing. URIs are
 * de-duplicated and sorted so concurrent transactions lock index entries in
 * the same order.
 *
 * @param {Object} client pg client exposing query()
 * @param {String} table fully qualified table name, e.g. api.work_type
 * @param {String[]} uris uris to seed; falsy values are ignored
 * @returns {Promise}
 */
async function seedLookupUris(client, table, uris=[]) {
  const sorted = sortedUnique(uris);
  if (!sorted.length) return;

  await client.query(
    `INSERT INTO ${table} (uri, label)
     SELECT u, u FROM unnest($1::text[]) WITH ORDINALITY AS t(u, ord)
     ORDER BY ord
     ON CONFLICT (uri) DO NOTHING`,
    [sorted]
  );
}

/**
 * @description Return the truthy string values of an array, de-duplicated and
 * sorted.
 *
 * @param {Array} values input values
 * @returns {String[]}
 */
function sortedUnique(values=[]) {
  return Array.from(new Set((Array.isArray(values) ? values : [values]).filter(v => typeof v === 'string' && v)))
    .sort();
}

/**
 * @description Comparator for sorting by a string key with a plain code-unit
 * comparison (stable across processes, independent of locale).
 *
 * @param {String} key property name to compare on
 * @returns {Function} comparator (a, b) => number
 */
function byKey(key) {
  return (a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);
}

export { withTxnRetry, seedLookupUris, sortedUnique, byKey };
