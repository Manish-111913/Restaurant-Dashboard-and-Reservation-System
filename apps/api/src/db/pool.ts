import pg from 'pg';

/**
 * pg converts DATE (OID 1082) to a JS Date at *machine-local* midnight, which shifts
 * calendar dates when the machine timezone differs (D8 hint 10). Return the raw string.
 * NUMERIC (1700) stays a string (default) so money never becomes a float (D8 rule 13).
 * BIGINT (20) ids fit safely in JS numbers for this application's scale.
 */
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(20, (v) => Number(v));

export type Db = pg.Pool;
export type DbClient = pg.PoolClient;
export type Queryable = pg.Pool | pg.PoolClient;

export function createPool(databaseUrl: string, max = 10): pg.Pool {
  return new pg.Pool({
    connectionString: databaseUrl,
    max,
    // Explicit UTC session timezone: never depend on the server default (D8 rule 1).
    options: '-c TimeZone=UTC',
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000,
  });
}
