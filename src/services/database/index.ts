/**
 * @file index.ts
 * @brief MySQL connection layer: creates the schema if needed, opens the pool
 *        and brings the schema up to date by running pending migrations.
 */
import mysql, { Pool } from "mysql2/promise";
import dotenv from "dotenv";
import chalk from "chalk";
import { runMigrations } from "./migrationRunner";

dotenv.config();

const useProd: boolean = process.env.USE_PRODUCTION_DB === "true";

const dbConfig = {
  host: useProd ? process.env.PRODUCTION_DB_HOST : process.env.LOCAL_DB_HOST,
  port: useProd ? process.env.PRODUCTION_DB_PORT : process.env.LOCAL_DB_PORT,
  user: useProd ? process.env.PRODUCTION_DB_USER : process.env.LOCAL_DB_USER,
  password: useProd
    ? process.env.PRODUCTION_DB_PASS
    : process.env.LOCAL_DB_PASS,
  database: useProd
    ? process.env.PRODUCTION_DB_NAME
    : process.env.LOCAL_DB_NAME,
};

/**
 * @brief SSL configuration for TiDB Cloud production connections.
 * Local MySQL connections do not require SSL.
 */
const dbSsl = useProd
  ? {
      minVersion: "TLSv1.2" as const,
    }
  : undefined;

const initialConfig = {
  host: dbConfig.host,
  port: Number(dbConfig.port),
  user: dbConfig.user,
  password: dbConfig.password,
  ssl: dbSsl,
};

let pool: Pool;

/**
 * @brief Creates the database if it is missing, opens the pool, then runs any
 *        pending migration from src/services/database/migrations.
 */
export async function initDB(): Promise<void> {
  try {
    const initialConnection = await mysql.createConnection(initialConfig);

    try {
      const [rows] = await initialConnection.execute(
        `SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?`,
        [dbConfig.database ?? ""],
      );

      const databaseExists = Array.isArray(rows) && rows.length > 0;

      if (!databaseExists) {
        console.log(
          chalk.yellow(
            `[ DATABASE ] Database '${dbConfig.database}' not found. Creating...`,
          ),
        );
        await initialConnection.execute(
          `CREATE DATABASE \`${dbConfig.database}\``,
        );
        console.log(
          chalk.green(
            `[ DATABASE ] Database '${dbConfig.database}' created successfully!`,
          ),
        );
      } else {
        console.log(
          chalk.blue(
            `[ DATABASE ] Database '${dbConfig.database}' already exists.`,
          ),
        );
      }
    } finally {
      await initialConnection.end();
    }

    pool = mysql.createPool({
      ...dbConfig,
      port: Number(dbConfig.port),
      ssl: dbSsl,
      // Every DATETIME column stores UTC. Telling the driver that keeps a value
      // written as "2026-12-04 17:21:48" and a value read back as the same instant,
      // whatever timezone the machine running the bot happens to use.
      timezone: "Z",
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
    });

    const testConnection = await pool.getConnection();
    testConnection.release();

    console.log(
      chalk.green(
        `[ DATABASE ] Production: ${useProd}\n[ DATABASE ] Database connected successfully!`,
      ),
    );

    const summary = await runMigrations(pool);

    for (const changed of summary.changedAfterApply) {
      console.warn(
        chalk.yellow(
          `[ MIGRATION ] ${changed} was modified after it was applied. ` +
            "Add a new migration instead of editing an applied one.",
        ),
      );
    }
  } catch (error) {
    console.error("Database connection failed:", error);
    process.exit(1);
  }
}

export function getPool(): Pool {
  if (!pool) {
    throw new Error("Database pool not initialized. Call initDB() first.");
  }
  return pool;
}

export default getPool;
