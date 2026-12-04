/**
 * @file sql.ts
 * @brief Ad-hoc query helper. Run with `npm run sql` after a build.
 */
import getPool, { initDB } from ".";

/**
 * @brief Used for running any SQL Query
 */
async function forRunningSQLCommands() {
  await initDB();
  const pool = getPool();

  try {
    // Run ad-hoc queries here.
  } catch (error) {
    console.error("Error executing SQL command:", error);
  } finally {
    await pool.end();
  }
}

forRunningSQLCommands();
