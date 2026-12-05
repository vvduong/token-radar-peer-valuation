// Peer-implied token market cap, token-presence scoring, and farm scenarios.
// Uses only the input snapshot and Node built-ins.
import { hasToken, isStructuralExcluded, calcAgeDays, starterBaselineUsd, fitValuationModel, fitOddsModel, pickPrimaryChain, computeCostAndSteps, partitionSnapshot } from '../dashboard/radar-model.mjs';
import { createHash } from 'node:crypto';
import { checkPeerRanking } from '../dashboard/peer-check.mjs';

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  gecko_id: string | null;
  symbol: string | null;
  listed_at: string | null;
}

export interface Snapshot {
  as_of: string;
  floor_usd: number;
  watchlist: string[];
  protocols: SnapshotProtocol[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface BoardPayload {
  rows: BoardRow[];
}

export interface PeerComp {
  slug: string;
  name: string;
  category: string;
  tvl_usd: number;
  mcap_usd: number;
  ratio: number;
  same_cat: boolean;
}

export interface CostBreakdown {
  base_capital_usd: number;
  pool_share_bps: number;
  gross_ev_usd: number;
  gas_cost_usd: number;
  opp_slip_usd: number;
  net_ev_usd: number;
  hours: number;
  net_per_hour_usd: number;
  lockup_days: number;
  tx_count: number;
  chain_profile: string;
  strategy_tag: string;
}

export interface ValuationDecomposition {
  base_50m_usd: number;
  tvl_mult: number;
  chain_mult: number;
  category_mult: number;
  context_mult: number;
  low_usd: number;
  high_usd: number;
}

export interface RadarEntry {
  rank: number;
  slug: string;
  name: string;
  category: string;
  chains: string[];
  primary_chain: string;
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  in_watchlist: boolean;
  tier: 'watchlist' | 'sub_floor';
  implied_value_usd: number;
  starter_value_usd: number;
  implied_tvl_ratio: number;
  launch_prob: number;
  expected_value_usd: number;
  decomp: ValuationDecomposition;
  cost: CostBreakdown;
  peers: PeerComp[];
  farm_action: string;
  farm_steps: string[];
  risk_note: string;
}

export interface PeerRow {
  slug: string;
  name: string;
  category: string;
  tvl_usd: number;
  mcap_usd: number;
  pred_usd: number;
  starter_usd: number;
  ratio: number;
  age_days: number | null;
  chains: number;
}

export interface LedgerBucket {
  key: string;
  label: string;
  count: number;
  included_in_board: boolean;
  role: string;
}

export interface ValidationCohort {
  label: string;
  n: number;
  cv_geom_ratio: number;
  cv_med_ratio: number;
  starter_geom_ratio: number;
  starter_med_ratio: number;
  win_rate_pct: number;
  within_2x_pct: number;
  wf_geom_ratio: number;
  wf_starter_ratio: number;
  neg_ctrl_ratio: number;
}

export interface CategorySummary {
  category: string;
  total: number;
  tokenized: number;
  mcap_peers: number;
  launch_rate: number;
  med_mcap_tvl: number | null;
  eb_mult: number;
  eb_odds_shift: number;
}

export interface DashboardPayload {
  as_of: string;
  floor_usd: number;
  generated_mode: 'deterministic-empirical-v1';
  total_protocols: number;
  watchlist_count: number;
  board_count: number;
  ledger: LedgerBucket[];
  validation: {
    peer_ranking: ReturnType<typeof checkPeerRanking>;
    all_peers: ValidationCohort;
    non_cex_peers: ValidationCohort;
    core_defi_peers: ValidationCohort;
    odds_cv: {
      universe_n: number;
      positive_n: number;
      auc: number;
      logloss: number;
      null_logloss: number;
      brier: number;
      null_brier: number;
    };
    val_weights: {
      intercept: number;
      log_tvl: number;
      log_chains: number;
    };
    caveats: string[];
  };
  categories: CategorySummary[];
  peers: PeerRow[];
  rows: RadarEntry[];
}

export function parseSnapshot(raw: unknown): Snapshot {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Snapshot JSON must be an object.');
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(obj.as_of)) {
    throw new Error('Snapshot missing valid YYYY-MM-DD as_of.');
  }
  if (typeof obj.floor_usd !== 'number' || !Number.isFinite(obj.floor_usd)) {
    throw new Error('Snapshot missing valid floor_usd.');
  }
  if (!Array.isArray(obj.watchlist) || !Array.isArray(obj.protocols)) {
    throw new Error('Snapshot missing watchlist or protocols array.');
  }
  const protocols: SnapshotProtocol[] = obj.protocols.map((item, idx) => {
    const p = item as Record<string, unknown>;
    if (typeof p.slug !== 'string' || !p.slug || typeof p.name !== 'string' || !p.name) {
      throw new Error(`Invalid protocol record at index ${idx}.`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' && p.category.trim() ? p.category.trim() : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: typeof p.tvl_usd === 'number' && Number.isFinite(p.tvl_usd) ? Math.max(0, p.tvl_usd) : 0,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      gecko_id: typeof p.gecko_id === 'string' && p.gecko_id.trim() ? p.gecko_id.trim() : null,
      symbol: typeof p.symbol === 'string' && p.symbol.trim() ? p.symbol.trim() : null,
      listed_at: typeof p.listed_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.listed_at) ? p.listed_at : null,
    };
  });
  return {
    as_of: obj.as_of,
    floor_usd: obj.floor_usd,
    watchlist: obj.watchlist.filter((s): s is string => typeof s === 'string'),
    protocols,
  };
}

// Token-presence validation uses five slug folds.
function fnv1a32(text: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function medianNum(vals: number[]): number {
  if (!vals.length) return 0;
  const s = vals.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function splitValuationPeers(peers: SnapshotProtocol[], floorUsd: number, seed: number): [SnapshotProtocol[], SnapshotProtocol[]] {
  const strata = new Map<string, SnapshotProtocol[]>();
  for (const p of peers) {
    const key = `${p.category || 'Other'}|${p.tvl_usd >= floorUsd}`;
    const group = strata.get(key) || [];
    group.push(p);
    strata.set(key, group);
  }

  const folds: [SnapshotProtocol[], SnapshotProtocol[]] = [[], []];
  for (const [key, group] of strata) {
    const offset = Number.parseInt(sha256(`${seed}:${key}`).slice(0, 2), 16) % 2;
    const ranked = group.map((p) => ({ p, order: sha256(`${seed}:${p.gecko_id ?? p.slug}`) }));
    ranked.sort((a, b) => a.order.localeCompare(b.order) || a.p.slug.localeCompare(b.p.slug));
    ranked.forEach(({ p }, index) => folds[(offset + index) % 2].push(p));
  }
  return folds;
}

function evalValuationCohort(
  asOf: string,
  floorUsd: number,
  subset: SnapshotProtocol[],
  label: string,
  lam = 15.0,
  catSmooth = 4.5,
  huberDelta = 1.45
): ValidationCohort {
  // Repeated two-fold validation on category- and TVL-tier-stratified partitions.
  const cvErrs: number[] = [];
  const stErrs: number[] = [];
  const negErrs: number[] = [];
  let wins = 0;
  let within2x = 0;

  for (let seed = 0; seed < 5; seed++) {
    const folds = splitValuationPeers(subset, floorUsd, seed);
    for (const [trainIndex, tr] of folds.entries()) {
      const te = folds[1 - trainIndex];
      if (!tr.length || !te.length) continue;
      const model = fitValuationModel(tr, asOf, lam, catSmooth, huberDelta);

      // The control preserves the training market-cap distribution without borrowing test labels.
      const shuffled = tr.map((p) => ({ p, order: sha256(`neg:${seed}:${trainIndex}:${p.slug}`) }));
      shuffled.sort((a, b) => a.order.localeCompare(b.order));
      const controlRows = tr.map((p, index) => ({ ...p, mcap_usd: shuffled[index].p.mcap_usd }));
      const controlModel = fitValuationModel(controlRows, asOf, lam, catSmooth, huberDelta);
      for (const p of te) {
        const yTrue = Math.log(Math.max(1, p.mcap_usd || 1));
        const yPred = model.predictLog(p).logPred;
        const yStart = Math.log(starterBaselineUsd(asOf, p));
        const eM = Math.abs(yPred - yTrue);
        const eS = Math.abs(yStart - yTrue);
        cvErrs.push(eM);
        stErrs.push(eS);
        negErrs.push(Math.abs(controlModel.predictLog(p).logPred - yTrue));
        if (eM < eS) wins++;
        if (eM <= Math.log(2)) within2x++;
      }
    }
  }

  // Date-ordered holdout of protocols. Features and labels all come from the current snapshot.
  const dated = subset
    .filter((p) => p.listed_at !== null)
    .slice()
    .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : a.slug.localeCompare(b.slug)));
  const wfErrs: number[] = [];
  const wfStErrs: number[] = [];
  const startK = Math.max(24, Math.floor(dated.length / 2));
  for (let k = startK; k < dated.length; k += 6) {
    const tr = dated.slice(0, k);
    const te = dated.slice(k, Math.min(dated.length, k + 6));
    if (!te.length) continue;
    const model = fitValuationModel(tr, asOf, lam, catSmooth, huberDelta);
    for (const p of te) {
      const yTrue = Math.log(Math.max(1, p.mcap_usd || 1));
      wfErrs.push(Math.abs(model.predictLog(p).logPred - yTrue));
      wfStErrs.push(Math.abs(Math.log(starterBaselineUsd(asOf, p)) - yTrue));
    }
  }

  const geom = (arr: number[]) => Math.exp(arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length));
  return {
    label,
    n: subset.length,
    cv_geom_ratio: Number(geom(cvErrs).toFixed(3)),
    cv_med_ratio: Number(Math.exp(medianNum(cvErrs)).toFixed(3)),
    starter_geom_ratio: Number(geom(stErrs).toFixed(3)),
    starter_med_ratio: Number(Math.exp(medianNum(stErrs)).toFixed(3)),
    win_rate_pct: Number(((100 * wins) / Math.max(1, cvErrs.length)).toFixed(1)),
    within_2x_pct: Number(((100 * within2x) / Math.max(1, cvErrs.length)).toFixed(1)),
    wf_geom_ratio: Number(geom(wfErrs).toFixed(3)),
    wf_starter_ratio: Number(geom(wfStErrs).toFixed(3)),
    neg_ctrl_ratio: Number(geom(negErrs).toFixed(3)),
  };
}

function evalOddsCV(asOf: string, univ: SnapshotProtocol[]) {
  const folds: SnapshotProtocol[][] = [[], [], [], [], []];
  for (const p of univ) {
    folds[fnv1a32(p.slug) % 5].push(p);
  }
  const preds: number[] = [];
  const ys: number[] = [];
  for (let fi = 0; fi < 5; fi++) {
    const tr = folds.filter((_, idx) => idx !== fi).flat();
    const te = folds[fi];
    const m = fitOddsModel(asOf, tr, 15.0, 5.0);
    for (const p of te) {
      preds.push(m.predict(p));
      ys.push(hasToken(p) ? 1 : 0);
    }
  }
  const pos = preds.filter((_, i) => ys[i] === 1);
  const neg = preds.filter((_, i) => ys[i] === 0);
  let aucSum = 0;
  for (const a of pos) {
    for (const b of neg) {
      if (a > b) aucSum += 1;
      else if (a === b) aucSum += 0.5;
    }
  }
  const auc = aucSum / Math.max(1, pos.length * neg.length);
  const baseRate = ys.reduce((a, b) => a + b, 0) / Math.max(1, ys.length);
  const logloss =
    -preds.reduce((acc, p, i) => {
      const pc = Math.min(1 - 1e-9, Math.max(1e-9, p));
      return acc + (ys[i] === 1 ? Math.log(pc) : Math.log(1 - pc));
    }, 0) / Math.max(1, ys.length);
  const nullLogloss = -(baseRate * Math.log(baseRate) + (1 - baseRate) * Math.log(1 - baseRate));
  const brier = preds.reduce((acc, p, i) => acc + (p - ys[i]) ** 2, 0) / Math.max(1, ys.length);
  const nullBrier = baseRate * (1 - baseRate);
  return {
    universe_n: univ.length,
    positive_n: pos.length,
    auc: Number(auc.toFixed(4)),
    logloss: Number(logloss.toFixed(4)),
    null_logloss: Number(nullLogloss.toFixed(4)),
    brier: Number(brier.toFixed(4)),
    null_brier: Number(nullBrier.toFixed(4)),
  };
}

export function buildTokenRadar(snapshot: Snapshot): { board: BoardPayload; dashboard: DashboardPayload } {
  const { watchSet, all, valPeersAll, valPeersNonCex, valPeersDefi, tokenizedNoMcap, watchlistPre, subFloorNative, excludedAboveFloor, excludedSubFloor } = partitionSnapshot(snapshot);

  const cvAll = evalValuationCohort(snapshot.as_of, snapshot.floor_usd, valPeersAll, 'All Tokenized Peers', 12.0, 6.0, 1.45);
  const cvNonCex = evalValuationCohort(snapshot.as_of, snapshot.floor_usd, valPeersNonCex, 'Non-CEX Peers', 12.0, 6.0, 1.45);
  const cvCoreDefi = evalValuationCohort(snapshot.as_of, snapshot.floor_usd, valPeersDefi, 'Core DeFi Peers', 15.0, 6.0, 1.45);

  const oddsUniverse = all.filter((p) => p.tvl_usd > 0 && !isStructuralExcluded(p).excluded);
  const oddsCv = evalOddsCV(snapshot.as_of, oddsUniverse);

  // Fit the production valuation and token-presence models on their full cohorts.
  const prodValModel = fitValuationModel(valPeersAll, snapshot.as_of, 12.0, 6.0, 1.45);
  const prodOddsModel = fitOddsModel(snapshot.as_of, oddsUniverse, 15.0, 5.0);

  // Category empirical summaries
  const catTotals = new Map<string, SnapshotProtocol[]>();
  for (const p of all) {
    const c = p.category || 'Other';
    const arr = catTotals.get(c) || [];
    arr.push(p);
    catTotals.set(c, arr);
  }

  const categorySummaries: CategorySummary[] = [];
  for (const [cat, list] of catTotals.entries()) {
    const tokCount = list.filter((p) => hasToken(p)).length;
    const peerList = list.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
    const ratios = peerList.map((p) => p.mcap_usd! / p.tvl_usd);
    const medRatio = ratios.length ? Number(medianNum(ratios).toFixed(3)) : null;
    categorySummaries.push({
      category: cat,
      total: list.length,
      tokenized: tokCount,
      mcap_peers: peerList.length,
      launch_rate: Number((tokCount / Math.max(1, list.length)).toFixed(3)),
      med_mcap_tvl: medRatio,
      eb_mult: Number(Math.exp(prodValModel.catAdj.get(cat) || 0).toFixed(3)),
      eb_odds_shift: Number((prodOddsModel.catLogitShift.get(cat) || 0).toFixed(3)),
    });
  }
  categorySummaries.sort((a, b) => b.total - a.total || a.category.localeCompare(b.category));

  // Rank every pre-token watchlist entry and eligible sub-floor protocol.
  const targetPool = [...watchlistPre, ...subFloorNative];
  const scored: Omit<RadarEntry, 'rank'>[] = targetPool.map((p) => {
    const cat = p.category || 'Other';
    const pred = prodValModel.predictLog(p);
    const impliedRaw = Math.max(10_000, Math.round(Math.exp(pred.logPred)));
    const starterUsd = Math.round(starterBaselineUsd(snapshot.as_of, p));
    const launchProb = Number(prodOddsModel.predict(p).toFixed(4));
    const expectedUsd = Math.round(impliedRaw * launchProb);
    const ageDays = calcAgeDays(snapshot.as_of, p.listed_at);
    const catList = catTotals.get(cat) || [];
    const catLaunched = catList.filter((x) => hasToken(x)).length;

    // Matched live tokenized peer comparables (prefer same category, then nearest log TVL)
    const lt = Math.log(Math.max(1, p.tvl_usd));
    const peers: PeerComp[] = valPeersAll
      .map((q) => {
        const sameCat = (q.category || 'Other') === cat;
        const dist = Math.abs(lt - Math.log(Math.max(1, q.tvl_usd))) + (sameCat ? 0 : 2.35);
        return {
          dist,
          comp: {
            slug: q.slug,
            name: q.name,
            category: q.category || 'Other',
            tvl_usd: Math.round(q.tvl_usd),
            mcap_usd: Math.round(q.mcap_usd!),
            ratio: Number((q.mcap_usd! / q.tvl_usd).toFixed(3)),
            same_cat: sameCat,
          },
        };
      })
      .sort((a, b) => a.dist - b.dist || a.comp.slug.localeCompare(b.comp.slug))
      .slice(0, 4)
      .map((x) => x.comp);

    const primaryChain = pickPrimaryChain(p.chains);
    const { cost, steps, riskNote, farmAction } = computeCostAndSteps(
      p,
      cat,
      primaryChain,
      impliedRaw,
      launchProb,
      watchSet.has(p.slug),
      ageDays,
      catLaunched,
      catList.length
    );

    return {
      slug: p.slug,
      name: p.name,
      category: cat,
      chains: p.chains.slice(),
      primary_chain: primaryChain,
      tvl_usd: Math.round(p.tvl_usd),
      change_7d: p.change_7d !== null ? Number(p.change_7d.toFixed(2)) : null,
      age_days: ageDays,
      in_watchlist: watchSet.has(p.slug),
      tier: watchSet.has(p.slug) ? 'watchlist' : 'sub_floor',
      implied_value_usd: impliedRaw,
      starter_value_usd: starterUsd,
      implied_tvl_ratio: Number((impliedRaw / Math.max(1, p.tvl_usd)).toFixed(3)),
      launch_prob: launchProb,
      expected_value_usd: expectedUsd,
      decomp: {
        base_50m_usd: Math.round(Math.exp(pred.interceptBase)),
        tvl_mult: Number(Math.exp(pred.tvlTerm).toFixed(3)),
        chain_mult: Number(Math.exp(pred.chainTerm).toFixed(3)),
        category_mult: Number(Math.exp(pred.catTerm).toFixed(3)),
        context_mult: Number(Math.exp(pred.contextTerm).toFixed(3)),
        low_usd: Math.round(Math.exp(pred.logPred - 0.6745 * pred.sigma)),
        high_usd: Math.round(Math.exp(pred.logPred + 0.6745 * pred.sigma)),
      },
      cost,
      peers,
      farm_action: farmAction,
      farm_steps: steps,
      risk_note: riskNote,
    };
  });

  // Sort strictly descending by implied_value_usd so rank matches implied_value_usd monotonically
  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.expected_value_usd - a.expected_value_usd || a.slug.localeCompare(b.slug));

  const rankedRows: RadarEntry[] = scored.map((r, i) => ({
    rank: i + 1,
    ...r,
  }));

  const boardRows: BoardRow[] = rankedRows.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied_value_usd,
    farm_steps: r.farm_steps,
  }));

  // Live tokenized peers payload for calibration plots & peer table
  const peerRows: PeerRow[] = valPeersAll
    .map((p) => {
      const pr = Math.round(Math.exp(prodValModel.predictLog(p).logPred));
      return {
        slug: p.slug,
        name: p.name,
        category: p.category || 'Other',
        tvl_usd: Math.round(p.tvl_usd),
        mcap_usd: Math.round(p.mcap_usd!),
        pred_usd: pr,
        starter_usd: Math.round(starterBaselineUsd(snapshot.as_of, p)),
        ratio: Number((p.mcap_usd! / p.tvl_usd).toFixed(3)),
        age_days: calcAgeDays(snapshot.as_of, p.listed_at),
        chains: Math.max(1, p.chains.length),
      };
    })
    .sort((a, b) => b.mcap_usd - a.mcap_usd || a.slug.localeCompare(b.slug));

  const ledger: LedgerBucket[] = [
    {
      key: 'peers_mcap',
      label: 'Tokenized Peers (MCap + TVL)',
      count: valPeersAll.length,
      included_in_board: false,
      role: 'Fits and validates the implied token market-cap model and supplies comparable multiples',
    },
    {
      key: 'tok_no_mcap',
      label: 'Tokenized Without Usable Market Cap and TVL',
      count: tokenizedNoMcap.length,
      included_in_board: false,
      role: 'Eligible protocols in this group supply positive examples for snapshot token-presence classification',
    },
    {
      key: 'watchlist',
      label: 'Watchlist Pre-Token',
      count: watchlistPre.length,
      included_in_board: true,
      role: 'Every pre-token entry in the snapshot watchlist is included in the board ranking',
    },
    {
      key: 'sub_floor_gems',
      label: 'Sub-Floor Native Pre-Token',
      count: subFloorNative.length,
      included_in_board: true,
      role: 'Pre-token protocols with positive TVL below the snapshot floor that pass the structural filters',
    },
    {
      key: 'excluded_hi',
      label: 'Excluded Above-Floor Pre-Token',
      count: excludedAboveFloor.length,
      included_in_board: false,
      role: 'Above-floor pre-token protocols outside the supplied watchlist',
    },
    {
      key: 'excluded_lo',
      label: 'Excluded Sub-Floor (Infra / Staking / Versioned)',
      count: excludedSubFloor.length,
      included_in_board: false,
      role: 'Derivatives, version forks, or zero-TVL listings withheld from farm list',
    },
  ];

  const ledgerSum = ledger.reduce((acc, b) => acc + b.count, 0);
  if (ledgerSum !== all.length) {
    throw new Error(`Accounting ledger mismatch: ${ledgerSum} !== ${all.length}`);
  }

  return {
    board: { rows: boardRows },
    dashboard: {
      as_of: snapshot.as_of,
      floor_usd: snapshot.floor_usd,
      generated_mode: 'deterministic-empirical-v1',
      total_protocols: all.length,
      watchlist_count: watchlistPre.length,
      board_count: rankedRows.length,
      ledger,
      validation: {
        peer_ranking: checkPeerRanking(valPeersAll, snapshot.as_of),
        all_peers: cvAll,
        non_cex_peers: cvNonCex,
        core_defi_peers: cvCoreDefi,
        odds_cv: oddsCv,
        val_weights: {
          intercept: Number(prodValModel.w[2].toFixed(4)),
          log_tvl: Number(prodValModel.w[0].toFixed(4)),
          log_chains: Number(prodValModel.w[1].toFixed(4)),
        },
        caveats: [
          'Valuation is tested against circulating token market caps of held-out tokenized peers. Displayed ranges are estimates from training residuals.',
          'The date-ordered holdout sorts peers by listing date. All TVL and market cap values still come from the same snapshot.',
          'Token-presence validation checks whether current protocol markers identify a token. Estimating future launch probabilities requires later snapshots and dated outcomes.',
          'Farm returns are scenarios using assumed reward pools, costs, and the token-presence score as a weight. Realized returns depend on program terms and eligibility.',
        ],
      },
      categories: categorySummaries,
      peers: peerRows,
      rows: rankedRows,
    },
  };
}
