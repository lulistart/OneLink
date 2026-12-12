import "./env";
import { Pool, type PoolClient, type QueryResultRow } from "pg";

const globalDb = globalThis as unknown as { onelinkPool?: Pool };
export const pool = globalDb.onelinkPool ?? new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 15,
  connectionTimeoutMillis: 8_000,
  idleTimeoutMillis: 30_000
});
globalDb.onelinkPool = pool;
pool.on("error", () => console.error("Database connection interrupted"));

export type DB = Pick<PoolClient, "query">;
export async function query<T extends QueryResultRow = QueryResultRow>(sql: string, values: unknown[] = [], db: DB = pool) {
  return (await db.query<T>(sql, values)).rows;
}
export async function transaction<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
