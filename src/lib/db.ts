import "./env";
import { Pool, type PoolClient, type QueryResultRow } from "pg";

const globalDb = globalThis as unknown as { onelinkPool?: Pool };
export const pool = globalDb.onelinkPool ?? new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 15,
  connectionTimeoutMillis: 8_000,
  idleTimeoutMillis: 30_000,
  statement_timeout: 15_000,
  query_timeout: 20_000
});
globalDb.onelinkPool = pool;
pool.on("error", error => console.error("Database connection interrupted:", error.message));

export type DB = Pick<PoolClient, "query">;
export async function query<T extends QueryResultRow = QueryResultRow>(sql: string, values: unknown[] = [], db: DB = pool) {
  return (await db.query<T>(sql, values)).rows;
}
export async function transaction<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let releaseError: Error | undefined;
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}
