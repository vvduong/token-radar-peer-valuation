(function () {
  const DATA = window.TOKEN_RADAR_PAYLOAD;
  if (!DATA) return;

  const state = {
    tab: 'board',
    tier: 'all',
    cat: 'all',
    sort: 'rank',
    search: '',
    capital: 10000,
    selectedSlug: DATA.rows[0] ? DATA.rows[0].slug : null,
    detailExpanded: false,
  };

  function fmtUsd(v) {
    if (v === null || v === undefined || !Number.isFinite(v)) return 'n/a';
    const sign = v < 0 ? '-' : '';
    const a = Math.abs(v);
    if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `${sign}$${Number((a / 1e6).toFixed(1))}M`;
    if (a >= 1e3) return `${sign}$${Number((a / 1e3).toFixed(1))}k`;
    return `${sign}$${a.toFixed(a > 0 && a < 10 ? 2 : 0)}`;
  }

  function fmtSignedUsd(v) {
    if (v > 0) return `+${fmtUsd(v)}`;
    return fmtUsd(v);
  }

  function fmtChg(v) {
    if (v === null || v === undefined) return 'n/a';
    return `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
  }

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function scaledCost(row, cap) {
    const ratio = cap / row.cost.base_capital_usd;
    const gross = row.cost.gross_ev_usd * ratio;
    const gas = row.cost.gas_cost_usd;
    const opp = row.cost.opp_slip_usd * ratio;
    const net = gross - gas - opp;
    const hr = net / row.cost.hours;
    const bps = row.cost.pool_share_bps * ratio;
    return { gross, gas, opp, net, hr, bps };
  }

  function initControls() {
    const covered = DATA.rows.filter((row) => row.in_watchlist).length;
    document.getElementById('meta-snapshot').textContent =
      `DefiLlama · ${DATA.as_of} · ${covered}/${DATA.watchlist_count} watchlist`;
    if (Number.isFinite(DATA.floor_usd)) {
      document.querySelector('#f-tier option[value="sub_floor"]').textContent =
        `Below ${fmtUsd(DATA.floor_usd)} TVL`;
    }

    const catSel = document.getElementById('f-cat');
    const cats = Array.from(new Set(DATA.rows.map((r) => r.category))).sort();
    for (const c of cats) {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      catSel.appendChild(opt);
    }

    document.querySelectorAll('.tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tab = btn.dataset.tab;
        state.detailExpanded = false;
        if (state.tab === 'early') {
          state.tier = 'sub_floor';
          document.getElementById('f-tier').value = 'sub_floor';
          state.sort = 'hr';
          document.getElementById('f-sort').value = 'hr';
        } else if (state.tab === 'board') {
          state.tier = 'all';
          document.getElementById('f-tier').value = 'all';
          state.sort = 'rank';
          document.getElementById('f-sort').value = 'rank';
        }
        render();
      });
    });

    document.getElementById('f-tier').addEventListener('change', (e) => {
      state.tier = e.target.value;
      render();
    });
    catSel.addEventListener('change', (e) => {
      state.cat = e.target.value;
      renderBoard();
    });
    document.getElementById('f-sort').addEventListener('change', (e) => {
      state.sort = e.target.value;
      renderBoard();
    });
    document.getElementById('f-search').addEventListener('input', (e) => {
      state.search = e.target.value.trim().toLowerCase();
      renderBoard();
    });
    document.querySelectorAll('.tkt').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.capital = Number(btn.dataset.cap);
        render();
      });
    });
  }

  function renderKpis() {
    const vAll = DATA.validation.all_peers;
    const oCv = DATA.validation.odds_cv;
    const posFarms = DATA.rows.filter((r) => scaledCost(r, state.capital).net > 0).length;

    const kpis = [
      {
        lbl: `Held-out market cap · ${vAll.n} peers`,
        val: `x${vAll.cv_geom_ratio.toFixed(2)} geom`,
        cls: 'pos',
        sub: `Starter ×${vAll.starter_geom_ratio.toFixed(2)} · Lower is better`,
      },
      {
        lbl: 'Listing-date holdout',
        val: `×${vAll.wf_geom_ratio.toFixed(2)} geom`,
        cls: '',
        sub: `Same snapshot · Starter ×${vAll.wf_starter_ratio.toFixed(2)}`,
      },
      {
        lbl: `Token presence · ${oCv.universe_n} protocols`,
        val: `AUC ${oCv.auc.toFixed(3)}`,
        cls: '',
        sub: 'Classification at the snapshot date',
      },
      {
        lbl: `Positive farm scenarios · ${fmtUsd(state.capital)}`,
        val: `${posFarms} / ${DATA.board_count}`,
        cls: 'warn',
        sub: 'After modeled gas, carry and slippage',
      },
    ];

    document.getElementById('kpi-strip').innerHTML = kpis
      .map(
        (k) => `<div class="kpi">
          <div class="k-lbl">${esc(k.lbl)}</div>
          <div class="k-val ${k.cls}">${esc(k.val)}</div>
          <div class="k-sub">${esc(k.sub)}</div>
        </div>`
      )
      .join('');
  }

  function filteredRows() {
    let list = DATA.rows.filter((r) => {
      if (state.tier !== 'all' && r.tier !== state.tier) return false;
      if (state.cat !== 'all' && r.category !== state.cat) return false;
      if (state.search) {
        const hay = `${r.slug} ${r.name} ${r.category} ${r.chains.join(' ')}`.toLowerCase();
        if (!hay.includes(state.search)) return false;
      }
      return true;
    });
    list = list.slice();
    if (state.sort === 'ev') {
      list.sort((a, b) => b.expected_value_usd - a.expected_value_usd || a.rank - b.rank);
    } else if (state.sort === 'hr') {
      list.sort((a, b) => scaledCost(b, state.capital).hr - scaledCost(a, state.capital).hr || a.rank - b.rank);
    } else if (state.sort === 'prob') {
      list.sort((a, b) => b.launch_prob - a.launch_prob || a.rank - b.rank);
    } else if (state.sort === 'mult') {
      list.sort((a, b) => b.implied_tvl_ratio - a.implied_tvl_ratio || a.rank - b.rank);
    } else {
      list.sort((a, b) => a.rank - b.rank);
    }
    return list;
  }

  function renderBoard() {
    const rows = filteredRows();
    if (!rows.some((r) => r.slug === state.selectedSlug)) {
      state.selectedSlug = rows[0]?.slug ?? null;
    }
    document.getElementById('board-count').textContent =
      `${rows.length} of ${DATA.board_count} ranked protocols`;

    const tbody = document.getElementById('radar-tbody');
    tbody.innerHTML = rows
      .map((r) => {
        const sc = scaledCost(r, state.capital);
        const sel = r.slug === state.selectedSlug ? 'selected' : '';
        const tierBadge = r.in_watchlist ? '<span class="badge b-wl">WL</span>' : '<span class="badge b-sf">EARLY</span>';
        const chgCls = r.change_7d === null ? 'mut' : r.change_7d >= 0 ? 'pos' : 'neg';
        const hrCls = sc.hr >= 0 ? 'pos' : 'neg';
        return `<tr class="${sel}" data-slug="${esc(r.slug)}">
          <td class="num">${r.rank}</td>
          <td><button type="button" class="p-name" aria-pressed="${r.slug === state.selectedSlug}">${esc(r.name)}</button>${tierBadge}</td>
          <td><div>${esc(r.category)}</div><div class="mut" style="font-size:10.5px">${esc(r.primary_chain)}${r.chains.length > 1 ? ` +${r.chains.length - 1}` : ''}</div></td>
          <td class="num"><div>${fmtUsd(r.tvl_usd)}</div><div class="${chgCls}" style="font-size:10.5px">${fmtChg(r.change_7d)}</div></td>
          <td class="num">${(r.launch_prob * 100).toFixed(0)}%</td>
          <td class="num"><strong>${fmtUsd(r.implied_value_usd)}</strong><div class="mut" style="font-size:10.5px">${r.implied_tvl_ratio.toFixed(2)}x TVL</div></td>
          <td class="num ${hrCls}"><strong>${fmtSignedUsd(sc.hr)}/h</strong></td>
        </tr>`;
      })
      .join('') || '<tr><td colspan="7" class="empty">No protocols match these filters.</td></tr>';

    tbody.querySelectorAll('tr[data-slug]').forEach((tr) => {
      tr.addEventListener('click', () => {
        state.selectedSlug = tr.dataset.slug;
        tbody.querySelectorAll('tr[data-slug]').forEach((row) => {
          row.classList.toggle('selected', row === tr);
          row.querySelector('button').setAttribute('aria-pressed', String(row === tr));
        });
        renderInspector();
      });
    });

    renderInspector();
  }

  function renderInspector() {
    const r = DATA.rows.find((x) => x.slug === state.selectedSlug);
    const el = document.getElementById('inspector');
    if (!r) {
      el.innerHTML = '<div class="empty">Choose a protocol from the filtered board to see its detail.</div>';
      return;
    }
    const sc = scaledCost(r, state.capital);
    const netCls = sc.net >= 0 ? 'pos' : 'neg';
    const d = r.decomp;
    const starterDiffPct = ((r.starter_value_usd - r.implied_value_usd) / Math.max(1, r.implied_value_usd)) * 100;

    el.innerHTML = `
      <div class="insp-head">
        <div>
          <h2>#${r.rank} ${esc(r.name)}</h2>
          <div class="insp-tags">
            <span class="tag">${esc(r.category)}</span>
            <span class="tag">${esc(r.primary_chain)} (${r.chains.length} ch)</span>
            <span class="tag">${r.age_days !== null ? `${r.age_days}d age` : 'no listed_at'}</span>
            <span class="tag">Token score ${(r.launch_prob * 100).toFixed(1)}%</span>
          </div>
        </div>
        <div class="band-box">
          <div class="band-range">Implied market cap</div>
          <div class="band-main">${fmtUsd(r.implied_value_usd)}</div>
          <div class="band-range">Peer residual band ${fmtUsd(d.low_usd)}–${fmtUsd(d.high_usd)}</div>
          <div class="band-range">Starter ${fmtUsd(r.starter_value_usd)} (${starterDiffPct >= 0 ? '+' : ''}${starterDiffPct.toFixed(0)}%)</div>
          <button type="button" class="detail-toggle" aria-expanded="${state.detailExpanded}">${state.detailExpanded ? 'Back to board' : 'Expand detail'}</button>
        </div>
      </div>

      <div class="inspector-section">
        <div class="sec-title">Market cap decomposition</div>
        <div class="decomp-grid">
          <div class="d-cell"><div class="dl">Base @$50M</div><div class="dv">${fmtUsd(d.base_50m_usd)}</div></div>
          <div class="d-cell"><div class="dl">TVL Elast.</div><div class="dv">${d.tvl_mult.toFixed(2)}x</div></div>
          <div class="d-cell"><div class="dl">Chains (${r.chains.length})</div><div class="dv">${d.chain_mult.toFixed(2)}x</div></div>
          <div class="d-cell"><div class="dl">Cat EB Shift</div><div class="dv">${d.category_mult.toFixed(2)}x</div></div>
        </div>
        <p class="metric-note">The four terms give the peer estimate. Multiply by ${d.context_mult.toFixed(2)}× for the displayed cap. This adjustment blends 75% peer estimate and 25% TVL, seven-day growth and listing-age estimate in log space.</p>
      </div>

      <div class="inspector-section">
        <div class="sec-title">${fmtUsd(state.capital)} farm scenario · ${esc(r.cost.strategy_tag)}</div>
        <div class="wf-grid">
          <div class="d-cell"><div class="dl">Modeled gross (${sc.bps.toFixed(2)}bp)</div><div class="dv pos">${fmtUsd(sc.gross)}</div></div>
          <div class="d-cell"><div class="dl">Gas (${r.cost.tx_count}tx)</div><div class="dv neg">-${fmtUsd(sc.gas)}</div></div>
          <div class="d-cell"><div class="dl">Carry/Slip (${r.cost.lockup_days}d)</div><div class="dv neg">-${fmtUsd(sc.opp)}</div></div>
          <div class="d-cell"><div class="dl">Net (${r.cost.hours}h)</div><div class="dv ${netCls}">${fmtSignedUsd(sc.net)}</div><div class="dl ${netCls}" style="margin-top:2px">${fmtSignedUsd(sc.hr)}/h</div></div>
        </div>
        <p class="metric-note">Gross is weighted by the snapshot token score. Reward size, gas, carry and slippage are scenario assumptions.</p>
      </div>

      <div class="inspector-section">
        <div class="sec-title">Nearest tokenized peers</div>
        <table class="mini-tbl">
          <thead><tr><th>Peer</th><th>Category</th><th class="num">TVL</th><th class="num">MCap</th><th class="num">MCap/TVL</th></tr></thead>
          <tbody>
            ${r.peers
              .map(
                (p) => `<tr>
                  <td>${esc(p.name)}</td>
                  <td class="${p.same_cat ? 'pos' : 'mut'}">${esc(p.category)}</td>
                  <td class="num">${fmtUsd(p.tvl_usd)}</td>
                  <td class="num">${fmtUsd(p.mcap_usd)}</td>
                  <td class="num">${p.ratio.toFixed(2)}x</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>

      <div class="inspector-section">
        <div class="sec-title">Action plan and exit checks</div>
        <ol class="steps-list">
          <li>Verify available venues and eligibility for ${esc(r.name)} on ${esc(r.primary_chain)}. ${esc(r.farm_action)}</li>
          <li>At ${fmtUsd(state.capital)}, estimate ${sc.bps.toFixed(2)}bp of pool TVL, ${r.cost.tx_count} transactions and ${r.cost.lockup_days} days of lockup.</li>
          <li>Scenario net ${fmtSignedUsd(sc.net)} (${fmtSignedUsd(sc.hr)}/h). ${sc.net > 0 ? 'Check live quotes before sizing a position.' : 'Skip at these assumptions.'}</li>
          <li>${esc(r.risk_note)}</li>
        </ol>
      </div>
    `;
    el.querySelector('.detail-toggle').addEventListener('click', () => {
      state.detailExpanded = !state.detailExpanded;
      render();
      if (state.detailExpanded) {
        window.scrollTo(0, 0);
        el.querySelector('.detail-toggle').focus();
      } else {
        document.querySelector('.radar-tbl tr.selected button')?.focus();
      }
    });
  }

  function buildScatterSvg() {
    const W = 620, H = 318, M = { l: 64, r: 18, t: 24, b: 46 };
    const iw = W - M.l - M.r, ih = H - M.t - M.b;
    const minL = 5.0, maxL = 10.65; // log10 USD from $100k to ~$45B so left-tail peers never overlap Y labels
    const sx = (v) => M.l + ((Math.log10(Math.max(1e5, v)) - minL) / (maxL - minL)) * iw;
    const sy = (v) => M.t + ih - ((Math.log10(Math.max(1e5, v)) - minL) / (maxL - minL)) * ih;

    const x1 = sx(3e5), y1 = sy(3e5), x2 = sx(3e10), y2 = sy(3e10);
    const bandUp1 = sy(6e5), bandUp2 = sy(6e10), bandDn1 = sy(1.5e5), bandDn2 = sy(1.5e10);
    const ticks = [1e6, 1e7, 1e8, 1e9, 1e10];

    const dots = DATA.peers
      .map((p) => {
        const cx = sx(p.mcap_usd).toFixed(1);
        const cyM = sy(p.pred_usd).toFixed(1);
        const cyS = sy(p.starter_usd).toFixed(1);
        const cex = p.category === 'CEX';
        return `<line x1="${cx}" y1="${cyS}" x2="${cx}" y2="${cyM}" stroke="#334155" stroke-width="0.8" opacity="0.45"/>` +
          `<circle cx="${cx}" cy="${cyS}" r="2.2" fill="#f87171" opacity="0.45"/>` +
          `<circle cx="${cx}" cy="${cyM}" r="3.4" fill="${cex ? '#f59e0b' : '#10b981'}" opacity="0.88"><title>${esc(p.name)} (${esc(p.category)}): Actual ${fmtUsd(p.mcap_usd)} | Model ${fmtUsd(p.pred_usd)} | Starter ${fmtUsd(p.starter_usd)}</title></circle>`;
      })
      .join('');

    const tickLines = ticks
      .map((t) => {
        const tx = sx(t).toFixed(1);
        const ty = sy(t).toFixed(1);
        const lbl = fmtUsd(t);
        return `<line x1="${tx}" y1="${M.t}" x2="${tx}" y2="${M.t + ih}" stroke="#172233"/>` +
          `<line x1="${M.l}" y1="${ty}" x2="${M.l + iw}" y2="${ty}" stroke="#172233"/>` +
          `<text x="${tx}" y="${H - 22}" fill="#8a9ab0" font-size="10" text-anchor="middle">${lbl}</text>` +
          `<text x="${M.l - 8}" y="${Number(ty) + 3}" fill="#8a9ab0" font-size="10" text-anchor="end">${lbl}</text>`;
      })
      .join('');

    return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}">
      ${tickLines}
      <polygon points="${x1},${bandUp1} ${x2},${bandUp2} ${x2},${bandDn2} ${x1},${bandDn1}" fill="rgba(16,185,129,0.08)"/>
      <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#38bdf8" stroke-dasharray="4 3" stroke-width="1.4"/>
      ${dots}
      <text x="${M.l + iw / 2}" y="${H - 5}" fill="#94a3b8" font-size="10.5" text-anchor="middle">Actual Peer Market Cap (log10 USD, N=${DATA.peers.length})</text>
      <circle cx="${M.l + 10}" cy="13" r="3.4" fill="#10b981"/><text x="${M.l + 18}" y="16" fill="#cbd5e1" font-size="10">Huber-Ridge DeFi</text>
      <circle cx="${M.l + 124}" cy="13" r="3.4" fill="#f59e0b"/><text x="${M.l + 132}" y="16" fill="#cbd5e1" font-size="10">CEX Peer</text>
      <circle cx="${M.l + 194}" cy="13" r="2.8" fill="#f87171" opacity="0.75"/><text x="${M.l + 202}" y="16" fill="#94a3b8" font-size="10">Starter (0.25x TVL)</text>
      <text x="${M.l + 318}" y="16" fill="#38bdf8" font-size="10">Band = +/-2x actual</text>
    </svg>`;
  }

  function renderProof() {
    const el = document.getElementById('view-proof');
    const v = DATA.validation;
    const cohorts = [v.all_peers, v.non_cex_peers, v.core_defi_peers];
    const check = v.peer_ranking;
    const share = (hits, total) => total ? (100 * hits / total).toFixed(1) + '%' : '—';

    el.innerHTML = `
      <div class="card">
        <div class="sec-title">Fitted market cap vs observed market cap</div>
        <p class="metric-note">The chart shows in-sample peer fits. The table below reports held-out errors.</p>
        ${buildScatterSvg()}
        <div class="sec-title" style="margin-top:12px">Empirical Validation Summary (Out-of-Sample &amp; Negative Control)</div>
        <table class="mini-tbl">
          <thead>
            <tr><th>Cohort</th><th class="num">N</th><th class="num">Model CV</th><th class="num">Starter CV</th><th class="num">Win %</th><th class="num">Date split</th><th class="num">Shuffled</th></tr>
          </thead>
          <tbody>
            ${cohorts
              .map(
                (c) => `<tr>
                  <td><strong>${esc(c.label)}</strong></td>
                  <td class="num">${c.n}</td>
                  <td class="num pos">x${c.cv_geom_ratio.toFixed(2)} <span class="mut">(med x${c.cv_med_ratio.toFixed(2)})</span></td>
                  <td class="num mut">x${c.starter_geom_ratio.toFixed(2)}</td>
                  <td class="num pos">${c.win_rate_pct}%</td>
                  <td class="num pos">x${c.wf_geom_ratio.toFixed(2)} <span class="mut">vs x${c.wf_starter_ratio.toFixed(2)}</span></td>
                  <td class="num neg">x${c.neg_ctrl_ratio.toFixed(2)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
        <ul class="caveat-list">
          ${v.caveats.map((c) => `<li>${esc(c)}</li>`).join('')}
        </ul>
        <div class="sec-title">Can the model rank two unseen tokens?</div>
        <p class="metric-note">Each of the ${check.groups} token groups stays in one of five folds. In ${check.pairs.toLocaleString('en-US')} comparisons between different held-out groups, the model orders ${share(check.correct, check.pairs)} correctly and the starter orders ${share(check.starterCorrect, check.pairs)} correctly. Equal predictions receive half credit.</p>
        <p class="metric-note">The displayed residual band covers ${check.covered} of ${check.tested} held-out peer valuations (${share(check.covered, check.tested)}). These observations are circulating market caps from a single snapshot.</p>
      </div>

      <div style="display:flex;flex-direction:column;gap:10px">
        <div class="card">
          <div class="sec-title">Full ${DATA.total_protocols}-Protocol Accounting Ledger (Zero Silent Drops)</div>
          <table class="mini-tbl">
            <thead><tr><th>Bucket</th><th class="num">Count</th><th>Board</th><th>Analytical Role</th></tr></thead>
            <tbody>
              ${DATA.ledger
                .map(
                  (b) => `<tr>
                    <td><strong>${esc(b.label)}</strong></td>
                    <td class="num">${b.count}</td>
                    <td class="${b.included_in_board ? 'pos' : 'mut'}">${b.included_in_board ? 'YES' : 'NO'}</td>
                    <td class="mut">${esc(b.role)}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>

        <div class="card">
          <div class="sec-title">Category market cap multiples and token presence</div>
          <table class="mini-tbl">
            <thead><tr><th>Category</th><th class="num">Total</th><th class="num">Token %</th><th class="num">Peers</th><th class="num">Med MCap/TVL</th><th class="num">EB Mult</th></tr></thead>
            <tbody>
              ${DATA.categories
                .slice(0, 11)
                .map(
                  (c) => `<tr>
                    <td>${esc(c.category)}</td>
                    <td class="num">${c.total}</td>
                    <td class="num">${(c.launch_rate * 100).toFixed(0)}%</td>
                    <td class="num">${c.mcap_peers}</td>
                    <td class="num">${c.med_mcap_tvl !== null ? `${c.med_mcap_tvl.toFixed(2)}x` : '-'}</td>
                    <td class="num">${c.eb_mult.toFixed(2)}x</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function render() {
    document.querySelectorAll('.tab, .tkt').forEach((button) => {
      const selected = button.dataset.tab === state.tab || Number(button.dataset.cap) === state.capital;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    renderKpis();
    const isProof = state.tab === 'proof';
    document.getElementById('view-board').classList.toggle('hidden', isProof);
    document.getElementById('view-board').classList.toggle('expanded', state.detailExpanded);
    document.getElementById('view-proof').classList.toggle('hidden', !isProof);
    if (isProof) {
      renderProof();
    } else {
      renderBoard();
    }
  }

  initControls();
  render();
})();
