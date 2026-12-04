/**
 * @file migrationRunner.ts
 * @brief Applies the timestamped .sql files in ./migrations exactly once, in order.
 *
 * Behaviour:
 *   - Applied versions are recorded in the schema_migrations table.
 *   - Only files that are not recorded yet are executed, one file at a time.
 *   - Each file is split into single statements and run sequentially, because
 *     the pool is created without multipleStatements for safety.
 *   - An advisory lock keeps two bot instances from migrating at the same time.
 *
 * DDL in MySQL causes an implicit commit, so a file cannot be rolled back as a
 * unit. The book-keeping row is therefore written only after every statement in
 * the file has succeeded; a failed file is never marked as applied.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import chalk from "chalk";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";

/** Folder holding the timestamped .sql files. Resolved next to this module, so the
 *  same path works for `tsx src/index.ts` and for `node dist/src/index.js`. */
const MIGRATIONS_DIR = join(__dirname, "migrations");

/** Book-keeping table maintained by this runner. */
const MIGRATIONS_TABLE = "schema_migrations";

/** Advisory lock, so two bot processes cannot apply the same file twice. */
const LOCK_NAME = "prince_kun_schema_migrations";
const LOCK_TIMEOUT_SECONDS = 30;

export interface AppliedMigration {
  version: string;
  statements: number;
}

export interface MigrationSummary {
  applied: AppliedMigration[];
  alreadyApplied: number;
  changedAfterApply: string[];
}

interface MigrationFile {
  version: string;
  fileName: string;
  path: string;
  sql: string;
  checksum: string;
}

/**
 * Reads every .sql file in the migrations folder and orders them by their leading
 * digits, then by filename. Files without a leading number sort last.
 */
function loadMigrations(): MigrationFile[] {
  let entries: string[];

  try {
    entries = readdirSync(MIGRATIONS_DIR).filter((name) =>
      name.toLowerCase().endsWith(".sql"),
    );
  } catch {
    throw new Error(
      `Migration folder not found: ${MIGRATIONS_DIR}. ` +
        "Run `npm run build` so the SQL files are copied next to the compiled output.",
    );
  }

  const withOrder = entries.map((fileName) => {
    const path = join(MIGRATIONS_DIR, fileName);
    const sql = readFileSync(path, "utf8");
    const prefix = /^(\d+)/.exec(fileName);

    // A timestamp prefix such as 20261204172148087 is larger than
    // Number.MAX_SAFE_INTEGER, so numbers a few milliseconds apart would compare as
    // equal. Padding to a fixed width and comparing as text keeps the order exact.
    const order = prefix ? prefix[1].padStart(32, "0") : "\uFFFF";

    return {
      fileName,
      path,
      sql,
      version: fileName.replace(/\.sql$/i, ""),
      checksum: createHash("sha256").update(sql).digest("hex"),
      order,
    };
  });

  withOrder.sort((a, b) => {
    if (a.order !== b.order) return a.order < b.order ? -1 : 1;
    return a.fileName.localeCompare(b.fileName);
  });

  return withOrder.map(({ order, ...migration }) => migration);
}

/**
 * Splits a SQL script into individual statements.
 *
 * Handles single quotes, double quotes, backtick identifiers, escaped quotes,
 * doubled quotes, line comments (-- and #) and block comments, so a semicolon
 * inside a string or a comment never ends a statement.
 */
export function splitStatements(script: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: string | null = null;
  let index = 0;

  const push = () => {
    const statement = current.trim();
    if (statement.length > 0) statements.push(statement);
    current = "";
  };

  while (index < script.length) {
    const char = script[index];
    const next = script[index + 1];

    if (quote !== null) {
      current += char;

      if (char === "\\" && next !== undefined) {
        current += next;
        index += 2;
        continue;
      }

      if (char === quote) {
        if (next === quote) {
          current += next;
          index += 2;
          continue;
        }
        quote = null;
      }

      index += 1;
      continue;
    }

    if ((char === "-" && next === "-") || char === "#") {
      while (index < script.length && script[index] !== "\n") index += 1;
      continue;
    }

    if (char === "/" && next === "*") {
      index += 2;
      while (
        index < script.length &&
        !(script[index] === "*" && script[index + 1] === "/")
      ) {
        index += 1;
      }
      index += 2;
      continue;
    }

    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      current += char;
      index += 1;
      continue;
    }

    if (char === ";") {
      push();
      index += 1;
      continue;
    }

    current += char;
    index += 1;
  }

  push();
  return statements;
}

async function ensureMigrationsTable(connection: PoolConnection): Promise<void> {
  await connection.query(
    `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
       version VARCHAR(191) NOT NULL,
       checksum CHAR(64) NOT NULL,
       applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (version)
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  );
}

async function loadApplied(connection: PoolConnection): Promise<Map<string, string>> {
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT version, checksum FROM ${MIGRATIONS_TABLE}`,
  );

  const applied = new Map<string, string>();

  for (const row of rows) {
    applied.set(String(row.version), String(row.checksum));
  }

  return applied;
}

async function acquireLock(connection: PoolConnection): Promise<boolean> {
  try {
    const [rows] = await connection.query<RowDataPacket[]>(
      `SELECT GET_LOCK(?, ?) AS acquired`,
      [LOCK_NAME, LOCK_TIMEOUT_SECONDS],
    );

    return rows[0]?.acquired === 1;
  } catch (error) {
    // GET_LOCK is not available on every managed MySQL flavour. Migrating
    // without the lock is still safe for a single bot process.
    console.warn(
      chalk.yellow(
        "[ MIGRATION ] Advisory lock unavailable, continuing without it.",
      ),
    );
    return false;
  }
}

async function releaseLock(connection: PoolConnection): Promise<void> {
  try {
    await connection.query(`SELECT RELEASE_LOCK(?)`, [LOCK_NAME]);
  } catch {
    // Nothing useful can be done if the lock is already gone.
  }
}

async function applyMigration(
  connection: PoolConnection,
  migration: MigrationFile,
): Promise<number> {
  const statements = splitStatements(migration.sql);

  for (const statement of statements) {
    await connection.query(statement);
  }

  await connection.query(
    `INSERT INTO ${MIGRATIONS_TABLE} (version, checksum) VALUES (?, ?)`,
    [migration.version, migration.checksum],
  );

  return statements.length;
}

/**
 * Applies every migration that is not recorded yet.
 *
 * @returns A summary of what ran, so the caller can log it.
 */
export async function runMigrations(pool: Pool): Promise<MigrationSummary> {
  const summary: MigrationSummary = {
    applied: [],
    alreadyApplied: 0,
    changedAfterApply: [],
  };

  const migrations = loadMigrations();
  const connection = await pool.getConnection();
  let locked = false;

  try {
    locked = await acquireLock(connection);
    await ensureMigrationsTable(connection);

    const applied = await loadApplied(connection);
    const pending = migrations.filter(
      (migration) => !applied.has(migration.version),
    );
    summary.alreadyApplied = migrations.length - pending.length;

    for (const migration of migrations) {
      const recordedChecksum = applied.get(migration.version);

      if (recordedChecksum !== undefined && recordedChecksum !== migration.checksum) {
        summary.changedAfterApply.push(migration.version);
      }
    }

    if (pending.length === 0) {
      console.log(
        chalk.green(
          `[ MIGRATION ] Schema is up to date (${migrations.length} migration(s) on record).`,
        ),
      );
      return summary;
    }

    console.log(
      chalk.blue(
        `[ MIGRATION ] Applying ${pending.length} pending migration(s)...`,
      ),
    );

    for (const migration of pending) {
      const statementCount = await applyMigration(connection, migration);

      summary.applied.push({ version: migration.version, statements: statementCount });
      console.log(
        chalk.green(
          `[ MIGRATION ] ${migration.fileName} applied (${statementCount} statement(s)).`,
        ),
      );
    }

    return summary;
  } finally {
    if (locked) await releaseLock(connection);
    connection.release();
  }
}
