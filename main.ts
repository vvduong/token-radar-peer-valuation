import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTokenRadar, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const REPO_ROOT = dirname(fileURLToPath(import.meta.url));

function parseCliArgs(argv: string[]) {
  let inputArg = '';
  let outputArg = '';
  let allowNoScreenshots = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === '--input' || a === '-i') && i + 1 < argv.length) {
      inputArg = argv[++i];
    } else if ((a === '--output' || a === '-o') && i + 1 < argv.length) {
      outputArg = argv[++i];
    } else if (a === '--allow-no-screenshots') {
      allowNoScreenshots = true;
    }
  }
  const inputPath = inputArg
    ? resolveInput(inputArg)
    : existsSync('/input/snapshot.json')
      ? '/input/snapshot.json'
      : resolve(REPO_ROOT, 'input/snapshot.json');
  const outDir = outputArg
    ? resolve(outputArg)
    : process.env.MAKEFUN_OUTPUT_DIR
      ? resolve(process.env.MAKEFUN_OUTPUT_DIR)
      : '/output';
  return { inputPath, outDir, allowNoScreenshots };
}

function resolveInput(p: string): string {
  const r = resolve(p);
  if (existsSync(r) && statSync(r).isDirectory()) {
    return join(r, 'snapshot.json');
  }
  return r;
}

function copyTreeDeterministic(src: string, dst: string) {
  rmSync(dst, { recursive: true, force: true });
  mkdirSync(dst, { recursive: true });
  cpSync(src, dst, { recursive: true });
}

function main() {
  const { inputPath, outDir, allowNoScreenshots } = parseCliArgs(process.argv.slice(2));
  if (!existsSync(inputPath)) {
    throw new Error(`Input snapshot not found at ${inputPath}`);
  }
  const raw = JSON.parse(readFileSync(inputPath, 'utf8'));
  const snapshot = parseSnapshot(raw);
  const { board, dashboard } = buildTokenRadar(snapshot);

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'board.json'), JSON.stringify(board), 'utf8');
  writeFileSync(
    join(outDir, 'data.js'),
    `window.TOKEN_RADAR_PAYLOAD = ${JSON.stringify(dashboard)};\n`,
    'utf8'
  );

  const srcDash = join(REPO_ROOT, 'dashboard');
  if (existsSync(srcDash)) {
    copyTreeDeterministic(srcDash, join(outDir, 'dashboard'));
  }

  const srcShots = join(REPO_ROOT, 'screenshots');
  const dstShots = join(outDir, 'screenshots');
  const hasShots = existsSync(srcShots);
  if (hasShots) {
    copyTreeDeterministic(srcShots, dstShots);
  }

  if (existsSync(dstShots)) {
    const dossierJson = buildDossier(outDir, {
      text_max_bytes: 65536,
      screenshots: { max: 4, max_bytes: 524288 },
      dashboard: { max_files: 400, max_bytes: 4194304 },
    });
    writeFileSync(join(outDir, 'dossier.json'), dossierJson, 'utf8');
  } else if (!allowNoScreenshots) {
    throw new Error(`Missing screenshots directory at ${srcShots}; required to build dossier.json.`);
  }

  const vAll = dashboard.validation.all_peers;
  const vNonCex = dashboard.validation.non_cex_peers;
  const vDefi = dashboard.validation.core_defi_peers;
  const vOdds = dashboard.validation.odds_cv;
  console.log(
    `token-radar-quant | as_of=${dashboard.as_of} | total=${dashboard.total_protocols} | board=${dashboard.board_count} (watchlist=${dashboard.watchlist_count})`
  );
  console.log(
    `CV All(${vAll.n}): geom=x${vAll.cv_geom_ratio} med=x${vAll.cv_med_ratio} vs starter=x${vAll.starter_geom_ratio} (win=${vAll.win_rate_pct}%, WF=x${vAll.wf_geom_ratio} vs x${vAll.wf_starter_ratio}, neg=x${vAll.neg_ctrl_ratio})`
  );
  console.log(
    `CV NonCEX(${vNonCex.n}): geom=x${vNonCex.cv_geom_ratio} med=x${vNonCex.cv_med_ratio} (WF=x${vNonCex.wf_geom_ratio} vs x${vNonCex.wf_starter_ratio}) | CoreDeFi(${vDefi.n}): geom=x${vDefi.cv_geom_ratio} WF=x${vDefi.wf_geom_ratio}`
  );
  console.log(
    `CV Odds(${vOdds.universe_n}): AUC=${vOdds.auc} LogLoss=${vOdds.logloss} (null=${vOdds.null_logloss}) Brier=${vOdds.brier} (null=${vOdds.null_brier})`
  );
}

main();
