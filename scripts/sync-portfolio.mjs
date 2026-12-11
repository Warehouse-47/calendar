import { readFile, writeFile, rename } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPortfolioOutput, diffSummaries } from '../src/lib/portfolio-core.js';

const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUTPUT_PATH = resolve(PROJECT_ROOT, 'src/data/portfolio.generated.json');

// Helpers to read .env and parse arguments
function parseArgs(argv) {
  const args = { url: '', envFile: '.env' };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--url' && argv[index + 1]) {
      args.url = argv[index + 1];
      index += 1;
    }
    if (value === '--env-file' && argv[index + 1]) {
      args.envFile = argv[index + 1];
      index += 1;
    }
  }
  return args;
}

async function readEnvFile(filePath) {
  try {
    const content = await readFile(resolve(PROJECT_ROOT, filePath), 'utf-8');
    const values = {};
    for (const rawLine of content.split(/\r?\n/)) { 
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const separatorIndex = line.indexOf('=');
      if (separatorIndex <= 0) continue;
      const key = line.slice(0, separatorIndex).trim();
      const rawValue = line.slice(separatorIndex + 1).trim();
      values[key] = rawValue.replace(/^"|"$/g, '');
    }
    return values;
  } catch {
    return {};
  }
}

async function resolveSheetUrl() {
  const args = parseArgs(process.argv.slice(2));
  const envFromFile = await readEnvFile(args.envFile);

  const sourceUrl =
    args.url ||
    process.env.PUBLIC_PORTFOLIO_SHEET_URL ||
    envFromFile.PUBLIC_PORTFOLIO_SHEET_URL ||
    '';

  return sourceUrl;
}

async function sync() {
  const baseSheetUrl = await resolveSheetUrl();
  if (!baseSheetUrl) {
    throw new Error('Missing Portfolio Google Sheet URL.');
  }

  const { output, warnings } = await buildPortfolioOutput(baseSheetUrl);

  for (const warning of warnings) {
    console.warn(warning);
  }

  const nextJson = `${JSON.stringify(output, null, 2)}\n`;

  // Report a useful diff BEFORE replacing published data.
  try {
    const previous = JSON.parse(await readFile(OUTPUT_PATH, 'utf-8'));
    const diff = diffSummaries(previous.Activation || [], output.Activation || [], 'rowId');
    if (diff.length > 0) {
      console.log(`Portfolio diff (Activation, by rowId): ${diff.length} change(s)`);
      diff.slice(0, 25).forEach((line) => console.log(`  ${line}`));
      if (diff.length > 25) console.log(`  … and ${diff.length - 25} more`);
    } else {
      console.log('Portfolio diff: no changes.');
    }
  } catch {
    console.log('Portfolio diff: previous snapshot missing, treating as fresh publish.');
  }

  // Whole import validated above → atomic replace (tmp file + rename), never
  // a partial write.
  const tempPath = `${OUTPUT_PATH}.tmp`;
  await writeFile(tempPath, nextJson, 'utf-8');
  await rename(tempPath, OUTPUT_PATH);

  console.log(
    `Synced portfolio: ${output.Category?.length ?? 0} categories, ${output.Activation?.length ?? 0} activations → src/data/portfolio.generated.json`,
  );
}

sync().catch((error) => {
  console.error('Portfolio Sync Error:', error instanceof Error ? error.message : error);
  process.exit(1);
});