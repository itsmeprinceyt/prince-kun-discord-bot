import { copySync, existsSync, removeSync } from "fs-extra";
import { resolve } from "path";

/**
 * @file copyAssets.ts
 * @brief Copies the folders that tsc does not emit, such as images and .sql files,
 *        into the build output. Runs as part of `npm run build`.
 */

interface AssetFolder {
  from: string;
  to: string;
  label: string;
}

const assets: AssetFolder[] = [
  { from: "src/public", to: "dist/src/public", label: "Public folder" },
  {
    from: "src/services/database/migrations",
    to: "dist/src/services/database/migrations",
    label: "Database migrations",
  },
];

let hasFailed = false;

for (const asset of assets) {
  const srcPath = resolve(asset.from);
  const destPath = resolve(asset.to);

  if (!existsSync(srcPath)) {
    console.error(`[ ERROR ] Source folder does not exist: ${asset.from}`);
    hasFailed = true;
    continue;
  }

  try {
    // Clearing the destination first keeps the build output in step with the source.
    // A copied folder can never keep files that were deleted or renamed upstream,
    // which matters for migrations: a stale .sql file would still be applied.
    removeSync(destPath);
    copySync(srcPath, destPath);
    console.log(`[ SUCCESS ] ${asset.label} copied successfully.`);
  } catch (error) {
    console.error(`[ ERROR ] Failed to copy ${asset.label}:`, error);
    hasFailed = true;
  }
}

if (hasFailed) {
  process.exit(1);
}
