const EXCLUDED_INFRA_CATS = new Set([
    'Bridge',
    'Canonical Bridge',
    'Cross Chain Bridge',
    'Liquid Staking',
    'Liquid Restaking',
    'Restaked BTC',
    'CEX',
    'Staking Pool'
]);
const VERSION_SUFFIX_RE = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_NAME_RE = /\b(wrapped|staked|staking)\b/i;
const CUSTODIAL_PREFIXES = [
    'Binance',
    'Coinbase',
    'Bybit',
    'Kraken',
    'Bitget',
    'OKX',
    'Bitfinex',
    'Gemini'
];
const MS_PER_DAY = 86_400_000;
const BASE_TVL_REF = 50_000_000;
function calcAgeDays(asOfIso, listedIso) {
    if (!listedIso) return null;
    const a = Date.parse(`${asOfIso}T00:00:00Z`);
    const b = Date.parse(`${listedIso}T00:00:00Z`);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return Math.max(0, Math.round((a - b) / MS_PER_DAY));
}
function hasToken(p) {
    return Boolean(p.gecko_id || p.symbol || p.mcap_usd !== null && p.mcap_usd > 0);
}
function isStructuralExcluded(p) {
    const cat = p.category || 'Other';
    if (EXCLUDED_INFRA_CATS.has(cat)) return {
        excluded: true,
        reason: `Infra/Custodial category (${cat})`
    };
    if (VERSION_SUFFIX_RE.test(p.name)) return {
        excluded: true,
        reason: 'Versioned deployment suffix'
    };
    if (WRAPPED_NAME_RE.test(p.name)) return {
        excluded: true,
        reason: 'Wrapped or staking derivative'
    };
    if (CUSTODIAL_PREFIXES.some((pfx)=>p.name.startsWith(pfx))) return {
        excluded: true,
        reason: 'Exchange wrapper'
    };
    return {
        excluded: false,
        reason: ''
    };
}
function starterBaselineUsd(asOf, p) {
    const age = calcAgeDays(asOf, p.listed_at);
    const gRaw = p.change_7d !== null ? p.change_7d : 0;
    const gClamp = Math.min(120, Math.max(-60, gRaw));
    const gm = 1 + gClamp / 100 * 0.5;
    const aClamp = Math.min(1095, Math.max(0, age !== null ? age : 365));
    const am = 0.6 + aClamp / 1095 * 0.4;
    return Math.max(1, p.tvl_usd * 0.25 * gm * am);
}
function solveLinearSystem(AInput, bInput) {
    const n = AInput.length;
    const A = AInput.map((row)=>row.slice());
    const b = bInput.slice();
    for(let i = 0; i < n; i++){
        let piv = i;
        let best = Math.abs(A[i][i]);
        for(let r = i + 1; r < n; r++){
            const val = Math.abs(A[r][i]);
            if (val > best) {
                best = val;
                piv = r;
            }
        }
        if (piv !== i) {
            const tmpRow = A[i];
            A[i] = A[piv];
            A[piv] = tmpRow;
            const tmpB = b[i];
            b[i] = b[piv];
            b[piv] = tmpB;
        }
        const diag = Math.abs(A[i][i]) > 1e-12 ? A[i][i] : 1e-12;
        for(let j = i; j < n; j++)A[i][j] /= diag;
        b[i] /= diag;
        for(let r = 0; r < n; r++){
            if (r === i || Math.abs(A[r][i]) <= 1e-14) continue;
            const factor = A[r][i];
            for(let j = i; j < n; j++)A[r][j] -= factor * A[i][j];
            b[r] -= factor * b[i];
        }
    }
    return b;
}
function extractValRaw(p) {
    const lt = Math.log(Math.max(1, p.tvl_usd)) - Math.log(BASE_TVL_REF);
    const lc = Math.log(Math.max(1, p.chains.length));
    return [
        lt,
        lc
    ];
}
function fitValuationModel(trainRows, asOf, lam = 12.0, catSmooth = 6.0, huberDelta = 1.45) {
    const n = trainRows.length;
    const raw = trainRows.map((p)=>extractValRaw(p));
    const d0 = 2;
    const mu = [
        0,
        0
    ];
    const sd = [
        0,
        0
    ];
    for(let j = 0; j < d0; j++){
        mu[j] = raw.reduce((acc, r)=>acc + r[j], 0) / n;
        const variance = raw.reduce((acc, r)=>acc + (r[j] - mu[j]) ** 2, 0) / n;
        sd[j] = Math.max(1e-6, Math.sqrt(variance));
    }
    const X = raw.map((r)=>[
            ...r.map((v, j)=>(v - mu[j]) / sd[j]),
            1
        ]);
    const y = trainRows.map((p)=>Math.log(Math.max(1, p.mcap_usd || 1)));
    const d = d0 + 1;
    let w = new Array(d).fill(0);
    let weights = new Array(n).fill(1);
    for(let iter = 0; iter < 12; iter++){
        const M = Array.from({
            length: d
        }, ()=>new Array(d).fill(0));
        const rhs = new Array(d).fill(0);
        for(let i = 0; i < n; i++){
            const wi = weights[i];
            const xi = X[i];
            const yi = y[i];
            for(let a = 0; a < d; a++){
                rhs[a] += wi * xi[a] * yi;
                for(let b = 0; b < d; b++){
                    M[a][b] += wi * xi[a] * xi[b];
                }
            }
        }
        for(let a = 0; a < d0; a++)M[a][a] += lam;
        w = solveLinearSystem(M, rhs);
        for(let i = 0; i < n; i++){
            const pred = X[i].reduce((acc, v, j)=>acc + v * w[j], 0);
            const absRes = Math.abs(y[i] - pred);
            weights[i] = absRes <= huberDelta ? 1 : huberDelta / absRes;
        }
    }
    const catSum = new Map();
    const catWt = new Map();
    const residList = [];
    for(let i = 0; i < n; i++){
        const pred = X[i].reduce((acc, v, j)=>acc + v * w[j], 0);
        const err = y[i] - pred;
        const cat = trainRows[i].category || 'Other';
        const wt = weights[i];
        catSum.set(cat, (catSum.get(cat) || 0) + wt * err);
        catWt.set(cat, (catWt.get(cat) || 0) + wt);
        residList.push({
            cat,
            err,
            wt
        });
    }
    const catAdj = new Map();
    for (const [cat, s] of catSum.entries()){
        catAdj.set(cat, s / ((catWt.get(cat) || 0) + catSmooth));
    }
    const absAfterCat = residList.map((r)=>{
        const adj = catAdj.get(r.cat) || 0;
        return Math.abs(r.err - adj);
    });
    const sortedAbs = absAfterCat.slice().sort((a, b)=>a - b);
    const mad = sortedAbs[Math.floor(sortedAbs.length * 0.5)] || 1.1;
    const globalSigma = Math.max(0.75, Math.min(1.85, mad * 1.18));
    const catSigma = new Map();
    for (const [cat, wtSum] of catWt.entries()){
        const sub = residList.filter((r)=>r.cat === cat).map((r)=>Math.abs(r.err - (catAdj.get(cat) || 0))).sort((a, b)=>a - b);
        const cMad = sub.length >= 4 ? sub[Math.floor(sub.length * 0.5)] : globalSigma;
        const shrink = wtSum / (wtSum + 5);
        catSigma.set(cat, Math.max(0.7, Math.min(2.0, shrink * cMad * 1.18 + (1 - shrink) * globalSigma)));
    }
    const predictLog = (p)=>{
        const r = extractValRaw(p);
        const tvlTerm = (r[0] - mu[0]) / sd[0] * w[0];
        const chainTerm = (r[1] - mu[1]) / sd[1] * w[1];
        const cat = p.category || 'Other';
        const catTerm = catAdj.get(cat) || 0;
        const zeroTvlTerm = (0 - mu[0]) / sd[0] * w[0];
        const zeroChainTerm = (0 - mu[1]) / sd[1] * w[1];
        const logBase50M = w[d0] + zeroTvlTerm + zeroChainTerm;
        const dTvl = tvlTerm - zeroTvlTerm;
        const dChain = chainTerm - zeroChainTerm;
        const peerLog = logBase50M + dTvl + dChain + catTerm;
        const contextTerm = 0.25 * (Math.log(starterBaselineUsd(asOf, p)) - peerLog);
        const logPred = peerLog + contextTerm;
        const sigma = catSigma.get(cat) || globalSigma;
        return {
            logPred,
            contextTerm,
            interceptBase: logBase50M,
            tvlTerm: dTvl,
            chainTerm: dChain,
            catTerm,
            sigma
        };
    };
    return {
        w,
        mu,
        sd,
        catAdj,
        catSigma,
        globalSigma,
        predictLog
    };
}
function sigmoid(z) {
    const c = Math.max(-20, Math.min(20, z));
    return 1 / (1 + Math.exp(-c));
}
function extractOddsRaw(asOf, p) {
    const lt = Math.log(Math.max(1, p.tvl_usd)) - Math.log(BASE_TVL_REF);
    const age = calcAgeDays(asOf, p.listed_at);
    const ageMiss = age === null ? 1 : 0;
    const la = Math.log((age !== null ? age : 500) + 30) - Math.log(395);
    const lc = Math.log(Math.max(1, p.chains.length));
    const gRaw = p.change_7d !== null ? p.change_7d : 0;
    const g = Math.min(100, Math.max(-50, gRaw)) / 100;
    return [
        lt,
        la,
        ageMiss,
        lc,
        g
    ];
}
function fitOddsModel(asOf, trainRows, lam = 15.0, catSmooth = 5.0) {
    const n = trainRows.length;
    const raw = trainRows.map((p)=>extractOddsRaw(asOf, p));
    const d0 = 5;
    const mu = new Array(d0).fill(0);
    const sd = new Array(d0).fill(1);
    for(let j = 0; j < d0; j++){
        mu[j] = raw.reduce((acc, r)=>acc + r[j], 0) / n;
        const v = raw.reduce((acc, r)=>acc + (r[j] - mu[j]) ** 2, 0) / n;
        sd[j] = Math.max(1e-6, Math.sqrt(v));
    }
    const X = raw.map((r)=>[
            ...r.map((v, j)=>(v - mu[j]) / sd[j]),
            1
        ]);
    const Y = trainRows.map((p)=>hasToken(p) ? 1 : 0);
    const d = d0 + 1;
    let w = new Array(d).fill(0);
    for(let iter = 0; iter < 22; iter++){
        const M = Array.from({
            length: d
        }, ()=>new Array(d).fill(0));
        const rhs = new Array(d).fill(0);
        for(let i = 0; i < n; i++){
            const xi = X[i];
            const eta = xi.reduce((acc, v, j)=>acc + v * w[j], 0);
            const pr = sigmoid(eta);
            const wt = Math.max(1e-6, pr * (1 - pr));
            const zi = eta + (Y[i] - pr) / wt;
            for(let a = 0; a < d; a++){
                rhs[a] += wt * xi[a] * zi;
                for(let b = 0; b < d; b++){
                    M[a][b] += wt * xi[a] * xi[b];
                }
            }
        }
        for(let a = 0; a < d0; a++)M[a][a] += lam;
        w = solveLinearSystem(M, rhs);
    }
    const catSum = new Map();
    const catInfo = new Map();
    for(let i = 0; i < n; i++){
        const pr = sigmoid(X[i].reduce((acc, v, j)=>acc + v * w[j], 0));
        const cat = trainRows[i].category || 'Other';
        catSum.set(cat, (catSum.get(cat) || 0) + (Y[i] - pr));
        catInfo.set(cat, (catInfo.get(cat) || 0) + pr * (1 - pr));
    }
    const catLogitShift = new Map();
    for (const [cat, s] of catSum.entries()){
        catLogitShift.set(cat, s / ((catInfo.get(cat) || 0) + catSmooth));
    }
    const predict = (p)=>{
        const r = extractOddsRaw(asOf, p);
        let z = w[d0];
        for(let j = 0; j < d0; j++)z += (r[j] - mu[j]) / sd[j] * w[j];
        z += catLogitShift.get(p.category || 'Other') || 0;
        return Math.min(0.95, Math.max(0.03, sigmoid(z)));
    };
    return {
        predict,
        catLogitShift
    };
}
function pickPrimaryChain(chains) {
    if (!chains.length) return 'Multi-chain';
    return chains[0];
}
function getChainFriction(chain) {
    const c = chain.toLowerCase();
    if (c === 'ethereum') return {
        gasPerTx: 7.5,
        label: 'Ethereum L1 (~$7.50/tx)'
    };
    if ([
        'solana',
        'sui',
        'aptos',
        'ton',
        'near',
        'algorand',
        'stellar'
    ].includes(c)) {
        return {
            gasPerTx: 0.04,
            label: `${chain} fast-L1 (~$0.04/tx)`
        };
    }
    if ([
        'arbitrum',
        'base',
        'optimism',
        'scroll',
        'linea',
        'mantle',
        'hyperliquid',
        'plasma',
        'katana'
    ].includes(c)) {
        return {
            gasPerTx: 0.22,
            label: `${chain} low-fee (~$0.22/tx)`
        };
    }
    return {
        gasPerTx: 0.45,
        label: `${chain} standard (~$0.45/tx)`
    };
}
function getCategoryTactics(cat) {
    switch(cat){
        case 'Basis Trading':
            return {
                tag: 'Delta-Neutral Basis / PT Hedge',
                lockupDays: 45,
                txCount: 8,
                hours: 2.2,
                airdropShare: 0.09,
                oppRateAnnual: 0.03,
                actionVerb: 'Deposit stable margin into hedged basis vaults and monitor funding flip thresholds'
            };
        case 'Lending':
            return {
                tag: 'Conservative Recursive Loop (2x LTV)',
                lockupDays: 60,
                txCount: 10,
                hours: 2.6,
                airdropShare: 0.10,
                oppRateAnnual: 0.035,
                actionVerb: 'Supply core collateral and borrow <=45% LTV stablecoins across isolated markets'
            };
        case 'Dexs':
            return {
                tag: 'Concentrated LP & Epoch Volume',
                lockupDays: 30,
                txCount: 14,
                hours: 3.4,
                airdropShare: 0.11,
                oppRateAnnual: 0.045,
                actionVerb: 'Provide tight correlated LP range and route organic bi-weekly swap epochs'
            };
        case 'RWA':
            return {
                tag: 'Treasury Yield Carry + Points Lock',
                lockupDays: 75,
                txCount: 6,
                hours: 1.6,
                airdropShare: 0.075,
                oppRateAnnual: 0.02,
                actionVerb: 'Mint tokenized RWA vault shares to capture T-bill carry plus incentive accrual'
            };
        case 'Yield':
        case 'Yield Aggregator':
            return {
                tag: 'YT/Vault Multiplier Rotation',
                lockupDays: 45,
                txCount: 8,
                hours: 2.0,
                airdropShare: 0.095,
                oppRateAnnual: 0.035,
                actionVerb: 'Allocate to capped incentive vaults and compound reward epochs monthly'
            };
        case 'Risk Curators':
        case 'Onchain Capital Allocator':
            return {
                tag: 'Curated Vault Exposure',
                lockupDays: 60,
                txCount: 5,
                hours: 1.4,
                airdropShare: 0.04,
                oppRateAnnual: 0.045,
                actionVerb: 'Verify explicit curator points program before committing above underlying base APY'
            };
        case 'Collateral Markets':
        case 'Restaking':
            return {
                tag: 'Restaked Collateral Delegation',
                lockupDays: 90,
                txCount: 6,
                hours: 1.8,
                airdropShare: 0.10,
                oppRateAnnual: 0.04,
                actionVerb: 'Delegate collateral into active AVS vaults and verify unbonding queue duration'
            };
        case 'Chain':
            return {
                tag: 'Native Ecosystem Liquidity & Staking',
                lockupDays: 60,
                txCount: 12,
                hours: 3.0,
                airdropShare: 0.085,
                oppRateAnnual: 0.05,
                actionVerb: 'Bridge native liquidity into top ecosystem DEX and lending pools on-chain'
            };
        default:
            return {
                tag: 'Core Deposit & Epoch Check-In',
                lockupDays: 45,
                txCount: 7,
                hours: 2.0,
                airdropShare: 0.08,
                oppRateAnnual: 0.04,
                actionVerb: 'Deploy sticky liquidity into primary protocol vault and hold across snapshot epochs'
            };
    }
}
function fmtUsdShort(v) {
    if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
    if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
    if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}k`;
    return `$${v.toFixed(0)}`;
}
function clampStepText(s) {
    const clean = s.replace(/\s+/g, ' ').trim();
    if (clean.length > 590) return `${clean.slice(0, 587)}...`;
    if (clean.length < 24) return `${clean} (verify on-chain state first).`;
    return clean;
}
function computeCostAndSteps(p, cat, primaryChain, impliedUsd, launchProb, inWatchlist, ageDays, catLaunched, catTotal) {
    const baseCap = 10_000;
    const tvl = Math.max(100_000, p.tvl_usd);
    const fric = getChainFriction(primaryChain);
    const tac = getCategoryTactics(cat);
    const rawShare = baseCap / tvl;
    const poolShareBps = Number((rawShare * 10_000).toFixed(3));
    const poolTotalUsd = impliedUsd * tac.airdropShare * launchProb;
    const effScale = Math.pow(BASE_TVL_REF / Math.max(tvl, 5_000_000), 0.12);
    const grossEvUsd = Math.max(5, Number((poolTotalUsd * rawShare * effScale).toFixed(2)));
    const gasCostUsd = Number((fric.gasPerTx * tac.txCount).toFixed(2));
    const oppSlipUsd = Number((baseCap * tac.oppRateAnnual * (tac.lockupDays / 365) + baseCap * 0.0012).toFixed(2));
    const netEvUsd = Number((grossEvUsd - gasCostUsd - oppSlipUsd).toFixed(2));
    const netPerHourUsd = Number((netEvUsd / tac.hours).toFixed(2));
    const riskFlags = [];
    if ((cat === 'Risk Curators' || cat === 'Onchain Capital Allocator') && catTotal >= 5) {
        riskFlags.push(`Structural low token rate: ${catLaunched}/${catTotal} ${cat} protocols tokenized.`);
    }
    if (ageDays === null) {
        riskFlags.push('Listing date is missing, so the token-presence model uses its missing-date feature.');
    } else if (ageDays < 90) {
        riskFlags.push(`Early lifecycle (${ageDays}d old): liquidity stickiness unverified.`);
    }
    if (p.change_7d !== null && p.change_7d < -10) {
        riskFlags.push(`7d TVL outflow (${p.change_7d.toFixed(1)}%) warns against mercenary exit risk.`);
    }
    if (fric.gasPerTx > 3) {
        riskFlags.push(`High L1 gas ($${gasCostUsd.toFixed(0)}) compresses small-ticket ROI below $5k.`);
    }
    const riskNote = riskFlags.length ? riskFlags.join(' ') : 'Balanced peer multiple and steady TVL profile.';
    const minTicketUsd = fric.gasPerTx > 3 ? 8000 : 1500;
    const chgStr = p.change_7d !== null ? `${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}%` : 'n/a';
    const netSign = netEvUsd >= 0 ? `+$${netEvUsd.toFixed(0)}` : `-$${Math.abs(netEvUsd).toFixed(0)}`;
    const hrSign = netPerHourUsd >= 0 ? `+$${netPerHourUsd.toFixed(0)}/hr` : `-$${Math.abs(netPerHourUsd).toFixed(0)}/hr`;
    const steps = [
        clampStepText(`Position & thesis (${tac.tag}). ${p.name} holds ${fmtUsdShort(p.tvl_usd)} TVL (7d ${chgStr}) on ${primaryChain}${p.chains.length > 1 ? ` +${p.chains.length - 1} chains` : ''}. Tokenized peers imply a market cap of ${fmtUsdShort(impliedUsd)} if a token exists. The snapshot token-presence score is ${launchProb.toFixed(2)}.`),
        clampStepText(`Deploy >=${fmtUsdShort(minTicketUsd)} (at $10k ticket = ${poolShareBps.toFixed(2)} bps of pool): ${tac.actionVerb}; allow ~$${gasCostUsd.toFixed(1)} gas across ${tac.txCount} tx on ${fric.label}.`),
        clampStepText(`Reward scenario. Score-weighted gross of about $${grossEvUsd.toFixed(0)} minus $${gasCostUsd.toFixed(1)} gas and $${oppSlipUsd.toFixed(1)} opportunity cost and slippage yields ${netSign} net (${hrSign} over ${tac.hours} active hours and a ${tac.lockupDays}d lockup). Rewards require a qualifying program.`),
        clampStepText(`Exit trigger & guardrails: ${riskNote} ${inWatchlist ? 'Watchlist tier. Exit if TVL drops over 25% in a week or token dilution exceeds your cap.' : 'Sub-floor tier. Verify smart-contract audit age before scaling past $10k.'}`)
    ];
    return {
        cost: {
            base_capital_usd: baseCap,
            pool_share_bps: poolShareBps,
            gross_ev_usd: grossEvUsd,
            gas_cost_usd: gasCostUsd,
            opp_slip_usd: oppSlipUsd,
            net_ev_usd: netEvUsd,
            hours: tac.hours,
            net_per_hour_usd: netPerHourUsd,
            lockup_days: tac.lockupDays,
            tx_count: tac.txCount,
            chain_profile: fric.label,
            strategy_tag: tac.tag
        },
        steps,
        riskNote,
        farmAction: tac.actionVerb
    };
}
function partitionSnapshot(snapshot) {
    const watchSet = new Set(snapshot.watchlist);
    const all = snapshot.protocols;
    const valPeersAll = all.filter((p)=>p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
    const valPeersNonCex = valPeersAll.filter((p)=>(p.category || '') !== 'CEX');
    const valPeersDefi = valPeersAll.filter((p)=>!EXCLUDED_INFRA_CATS.has(p.category || ''));
    const tokenizedNoMcap = all.filter((p)=>hasToken(p) && !(p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0));
    const preTokenAll = all.filter((p)=>!hasToken(p));
    const watchlistPre = [];
    const subFloorNative = [];
    const excludedAboveFloor = [];
    const excludedSubFloor = [];
    for (const p of preTokenAll){
        if (watchSet.has(p.slug)) {
            watchlistPre.push(p);
            continue;
        }
        const ex = isStructuralExcluded(p);
        if (p.tvl_usd >= snapshot.floor_usd) {
            excludedAboveFloor.push(p);
        } else if (!ex.excluded && p.tvl_usd > 0) {
            subFloorNative.push(p);
        } else {
            excludedSubFloor.push(p);
        }
    }
    if (watchlistPre.length !== snapshot.watchlist.length) {
        const missing = snapshot.watchlist.filter((s)=>!watchlistPre.some((p)=>p.slug === s));
        throw new Error(`Watchlist coverage mismatch; missing slugs: ${missing.join(', ')}`);
    }
    return {
        watchSet,
        all,
        valPeersAll,
        valPeersNonCex,
        valPeersDefi,
        tokenizedNoMcap,
        watchlistPre,
        subFloorNative,
        excludedAboveFloor,
        excludedSubFloor
    };
}
export { hasToken, isStructuralExcluded, calcAgeDays, starterBaselineUsd, fitValuationModel, fitOddsModel, pickPrimaryChain, computeCostAndSteps, partitionSnapshot };
