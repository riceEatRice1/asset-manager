import { formatCurrency, parseCurrencyInput } from '../utils/format.js';
import { showToast, showModal } from './components.js';
import {
  getLoanProfile,
  getScheduleRows,
  getScenarios,
  saveScenario,
  adoptScenario,
  deleteScenario,
  getConfirmedPayments,
  isScenarioAdopted
} from '../loan/db-loan.js';
import { navigate } from '../router.js';
import {
  getPrepayContext,
  getNextScheduledPayment,
  resolvePrepayPeriodIndex,
  simulateShortenToYears,
  simulateReducePayment,
  compareSchedules
} from '../loan/calculator.js';

async function leaveAfterSaveScenario() {
  simContext = null;
  showToast('方案已保存');
  await refresh();
}

function buildPrepayOpts(active, baseline, payments, periodIndex) {
  const prepaySum = payments
    .filter(p => p.isPrepayment && p.periodIndex <= periodIndex)
    .reduce((s, p) => s + (p.prepayAmount || 0), 0);
  // 计划已缩期说明已采纳，余额在计划里，勿重复扣减
  const planReflectsPrepay = active.length < baseline.length;
  return {
    activeLen: active.length,
    baselineLen: baseline.length,
    unappliedPrepayCents: planReflectsPrepay ? 0 : prepaySum
  };
}

export const title = '提前还款';

let simContext = null;
let adoptingScenarioId = null;

export async function render() {
  return '<div id="loan-prepay-view"></div>';
}

export async function mount() {
  simContext = null;
  adoptingScenarioId = null;
  await refresh();
}

function paymentDeltaLine(current, next, label) {
  if (!current || !next) return '';
  const delta = next - current;
  const cls = delta < 0 ? 'text-success' : delta > 0 ? 'text-danger' : '';
  return `<div class="loan-stat-row"><span>${label}</span><strong class="${cls}">${delta > 0 ? '+' : ''}${formatCurrency(delta)}</strong></div>`;
}

function renderSummaryBlock(summary, mode) {
  const currentLine = summary.currentMonthlyPayment
    ? `<div class="loan-stat-row"><span>不提前还 · 下期月供</span><strong>${formatCurrency(summary.currentMonthlyPayment)}</strong></div>`
    : '';

  if (mode === 'shorten_term') {
    return `
      <div class="loan-sim-result">
        ${currentLine}
        <div class="loan-stat-row"><span>新月供（首期）</span><strong>${formatCurrency(summary.newMonthlyPayment)}</strong></div>
        ${paymentDeltaLine(summary.currentMonthlyPayment, summary.newMonthlyPayment, '首期月供变化')}
        <div class="loan-stat-row"><span>调整后期限</span><strong>${summary.remainingYears} 年（${summary.newRemainingMonths} 期）</strong></div>
        <div class="loan-stat-row"><span>计划剩余</span><strong>${summary.oldRemainingMonths} 期 → ${summary.newRemainingMonths} 期</strong></div>
        <div class="loan-stat-row"><span>结束日</span><strong>${summary.oldEndDate || '-'} → ${summary.newEndDate || '-'}</strong></div>
        <div class="loan-stat-row"><span>剩余本金</span><strong>${formatCurrency(summary.remainingPrincipal)}</strong></div>
        <div class="loan-stat-row"><span>剩余利息</span><strong>${formatCurrency(summary.remainingInterest)}</strong></div>
        <p class="form-hint" style="margin-top:8px">调整剩余期限：从提前还款后的下一还款日起，按目标年限重新生成等额本金计划。</p>
      </div>`;
  }
  return `
    <div class="loan-sim-result">
      ${currentLine}
      <div class="loan-stat-row"><span>新月供（首期）</span><strong>${formatCurrency(summary.newMonthlyPayment)}</strong></div>
      ${paymentDeltaLine(summary.currentMonthlyPayment, summary.newMonthlyPayment, '首期月供变化')}
      <div class="loan-stat-row"><span>结束日</span><strong>${summary.newEndDate || '-'}</strong></div>
      <div class="loan-stat-row"><span>剩余本金</span><strong>${formatCurrency(summary.remainingPrincipal)}</strong></div>
      <div class="loan-stat-row"><span>剩余利息</span><strong>${formatCurrency(summary.remainingInterest)}</strong></div>
    </div>`;
}

async function refresh() {
  const container = document.getElementById('loan-prepay-view');
  const profile = await getLoanProfile();
  if (!profile) {
    container.innerHTML = '<p class="form-hint" style="padding:16px">请先完成公积金设置</p>';
    return;
  }

  const [scenarios, payments] = await Promise.all([
    getScenarios(),
    getConfirmedPayments()
  ]);
  let scenariosHtml = '';
  if (scenarios.length) {
    scenariosHtml = '<div class="card"><div class="card-title" style="margin-bottom:8px">已存方案</div>';
    for (const sc of scenarios) {
      const snap = sc.snapshot || {};
      const adopted = isScenarioAdopted(sc, payments);
      const legacyRemainingYears = sc.shortenYears
        ? Math.max(1, Math.round(profile.termMonths / 12) - sc.shortenYears)
        : null;
      const remainingYears = sc.remainingYears || snap.remainingYears || legacyRemainingYears;
      const modeLabel =
        sc.adjustMode === 'shorten_term'
          ? `调整至 ${remainingYears || '?'} 年`
          : '减月供';
      const adoptAction = adopted
        ? '<span class="loan-scenario-status">已采纳</span>'
        : `<button class="btn btn-primary btn-sm adopt-btn" data-id="${sc.id}">采纳</button>`;
      scenariosHtml += `
        <div class="loan-scenario-item" data-id="${sc.id}">
          <div><strong>${sc.name || '未命名'}</strong>
            <div class="list-item-subtitle">${sc.prepayDate} · ${formatCurrency(sc.prepayAmount)} · ${modeLabel}</div>
            <div class="list-item-subtitle">新月供 ${formatCurrency(snap.newMonthlyPayment || 0)} · 结束 ${snap.newEndDate || '-'}</div>
          </div>
          <div class="loan-scenario-actions">
            ${adoptAction}
            <button class="btn btn-secondary btn-sm del-btn" data-id="${sc.id}">删</button>
          </div>
        </div>`;
    }
    scenariosHtml += '</div>';
  }

  const currentNext = simContext?.currentNext;
  const simPanels = simContext
    ? `
    <div class="card" id="shorten-panel">
      <h4 class="loan-mode-title">调整剩余期限</h4>
      <p class="form-hint">挂靠第 ${simContext.periodIndex} 期 · 提前还后余额 ${formatCurrency(simContext.ctx.balanceAfter)}</p>
      <div class="loan-stat-row"><span>当前计划剩余</span><strong>${simContext.ctx.remainingMonths} 期</strong></div>
      ${simContext.ctx.planEndDate ? `<div class="loan-stat-row"><span>当前计划结束日</span><strong>${simContext.ctx.planEndDate}</strong></div>` : ''}
      <div class="loan-stat-row"><span>最多可缩短</span><strong>${Math.floor(simContext.ctx.remainingMonths / 12)} 年</strong></div>
      ${simContext.maxFromPayments > 0 ? `<p class="form-hint">已还/已记提前还至第 ${simContext.maxFromPayments} 期，本次挂靠第 ${simContext.periodIndex} 期</p>` : ''}
      ${simContext.prepayWarn ? `<p class="form-hint text-danger">${simContext.prepayWarn}</p>` : ''}
      <div class="loan-stat-row"><span>不提前还 · 下期月供</span><strong>${currentNext ? formatCurrency(currentNext.plannedPayment) : '-'}</strong></div>
      ${currentNext ? `<div class="loan-stat-row"><span>对应期次</span><strong>第 ${currentNext.periodIndex} 期 · ${currentNext.dueDate}</strong></div>` : ''}
      <div class="form-group" style="margin-top:12px">
        <label class="form-label">调整后剩余期限（年，整数）</label>
        <input class="form-input" id="remaining-years" type="number" min="1" step="1" placeholder="例如 20" value="${simContext.lastRemainingYears || ''}">
      </div>
      <button class="btn btn-primary btn-block" id="btn-run-shorten">生成期限调整方案</button>
      <div id="shorten-result"></div>
    </div>

    <div class="card" id="reduce-panel">
      <h4 class="loan-mode-title">减少月供</h4>
      <p class="form-hint">还款期数不变，重新均摊本金</p>
      <div class="loan-stat-row"><span>当前计划剩余</span><strong>${simContext.ctx.remainingMonths} 期</strong></div>
      <div class="loan-stat-row"><span>不提前还 · 下期月供</span><strong>${currentNext ? formatCurrency(currentNext.plannedPayment) : '-'}</strong></div>
      <button class="btn btn-primary btn-block" id="btn-run-reduce" style="margin-top:12px">计算减月供方案</button>
      <div id="reduce-result"></div>
    </div>`
    : '';

  container.innerHTML = `
    <div class="card">
      <div class="form-group">
        <label class="form-label">提前还款日</label>
        <input class="form-input" id="prepay-date" type="date" value="${simContext?.date || ''}">
      </div>
      <div class="form-group">
        <label class="form-label">提前还款金额（元，计入本金）</label>
        <input class="form-input" id="prepay-amount" type="number" inputmode="decimal" placeholder="例如 100000" value="${simContext ? simContext.amount / 100 : ''}">
      </div>
      <div class="form-group">
        <label class="form-label">方案名称（可选）</label>
        <input class="form-input" id="scenario-name" type="text" placeholder="例如 2027 年终奖" value="${simContext?.name || ''}">
      </div>
      <button class="btn btn-primary btn-block" id="btn-start-sim">${simContext ? '更新并重新测算' : '下一步：选择调整方式'}</button>
    </div>
    ${simPanels}
    ${scenariosHtml}
  `;

  document.getElementById('btn-start-sim')?.addEventListener('click', onStartSim);
  document.getElementById('btn-run-shorten')?.addEventListener('click', onRunShorten);
  document.getElementById('btn-run-reduce')?.addEventListener('click', onRunReduce);

  container.querySelectorAll('.adopt-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = parseInt(btn.dataset.id, 10);
      const sc = scenarios.find(s => s.id === id);
      if (!sc || isScenarioAdopted(sc, payments)) return;
      if (adoptingScenarioId !== null) return;
      showModal({
        title: '采纳方案',
        message: '采纳后将更新 active 计划并记录提前还款，确定吗？',
        onConfirm: async () => {
          if (adoptingScenarioId !== null) return;
          adoptingScenarioId = id;
          btn.disabled = true;
          try {
            await adoptScenario(sc);
            showToast('方案已采纳，还款计划已更新');
            simContext = null;
            await refresh();
            navigate('loan/gjj');
          } catch (err) {
            showToast(err.message || '采纳失败');
            btn.disabled = false;
          } finally {
            adoptingScenarioId = null;
          }
        }
      });
    });
  });

  container.querySelectorAll('.del-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await deleteScenario(parseInt(btn.dataset.id, 10));
      showToast('已删除');
      await refresh();
    });
  });
}

async function buildSimContextFromForm() {
  const profile = await getLoanProfile();
  const active = await getScheduleRows('active');

  const date = document.getElementById('prepay-date')?.value;
  const amount = parseCurrencyInput(document.getElementById('prepay-amount')?.value);
  const name = document.getElementById('scenario-name')?.value.trim() || '';

  if (!date || !amount || amount <= 0) {
    showToast('请填写日期和金额');
    return null;
  }

  const payments = await getConfirmedPayments();
  const resolved = resolvePrepayPeriodIndex(active, date, payments);
  if (resolved.error) {
    showToast(resolved.error);
    return null;
  }

  const { periodIndex, maxFromPayments } = resolved;
  const baseline = await getScheduleRows('baseline');
  const prepayOpts = buildPrepayOpts(active, baseline, payments, periodIndex);
  const ctx = getPrepayContext(active, periodIndex, amount, prepayOpts);
  if (!ctx || ctx.balanceAfter <= 0) {
    showToast('提前还款金额过大或无效');
    return null;
  }

  const prepayWarn =
    prepayOpts.unappliedPrepayCents > 0
      ? '历史提前还尚未写入计划（请对以往方案点「采纳」）。本次测算已按记录扣减余额。'
      : '';

  const currentNext = getNextScheduledPayment(active, periodIndex);

  return {
    profile,
    active,
    baseline,
    payments,
    prepayOpts,
    prepayWarn,
    date,
    amount,
    name,
    periodIndex,
    maxFromPayments,
    ctx,
    currentNext
  };
}

async function rerunSimResultsIfNeeded() {
  if (!simContext) return;
  if (simContext.lastRemainingYears) {
    const input = document.getElementById('remaining-years');
    if (input) input.value = simContext.lastRemainingYears;
    await onRunShorten();
  }
  if (simContext.hadReduceResult) {
    await onRunReduce();
  }
}

async function onStartSim() {
  const wasSimulating = !!simContext;
  const prevRemainingYears = wasSimulating
    ? parseInt(document.getElementById('remaining-years')?.value, 10) ||
      simContext.lastRemainingYears ||
      null
    : null;
  const hadShortenResult =
    wasSimulating && !!(prevRemainingYears && prevRemainingYears >= 1);
  const hadReduceResult = wasSimulating && !!simContext.hadReduceResult;

  const next = await buildSimContextFromForm();
  if (!next) return;

  if (next.prepayWarn) {
    showToast(next.prepayWarn, 3500);
  }

  if (hadShortenResult && prevRemainingYears) {
    next.lastRemainingYears = prevRemainingYears;
    next.hadShortenResult = true;
  }
  if (hadReduceResult) {
    next.hadReduceResult = true;
  }

  simContext = next;
  await refresh();
  if (wasSimulating) {
    await rerunSimResultsIfNeeded();
  }
}

async function onRunShorten() {
  if (!simContext) return;
  const remainingYears = parseInt(
    document.getElementById('remaining-years').value,
    10
  );
  if (!remainingYears || remainingYears < 1) {
    showToast('请填写调整后的整数年限（≥1）');
    return;
  }

  const result = simulateShortenToYears(
    simContext.active,
    simContext.periodIndex,
    simContext.amount,
    remainingYears,
    simContext.profile.annualRate,
    simContext.prepayOpts
  );

  if (result.error) {
    showToast(result.error);
    return;
  }

  simContext.lastRemainingYears = remainingYears;
  simContext.hadShortenResult = true;

  const cmp = compareSchedules(simContext.baseline, result.rows);

  const el = document.getElementById('shorten-result');
  el.innerHTML =
    renderSummaryBlock(result.summary, 'shorten_term') +
    `<div class="loan-stat-row"><span>较原计划省息</span><strong class="text-success">${formatCurrency(cmp.savedInterest)}</strong></div>
    <button class="btn btn-secondary btn-block save-scenario-btn" data-mode="shorten_term" style="margin-top:12px">保存此方案</button>`;

  el.querySelector('.save-scenario-btn')?.addEventListener('click', async () => {
    await saveScenario({
      name: simContext.name || `调整至 ${remainingYears} 年`,
      periodIndex: simContext.periodIndex,
      prepayDate: simContext.date,
      prepayAmount: simContext.amount,
      adjustMode: 'shorten_term',
      remainingYears,
      snapshot: {
        ...result.summary,
        savedInterest: cmp.savedInterest
      }
    });
    await leaveAfterSaveScenario();
  });
}

async function onRunReduce() {
  if (!simContext) return;

  const result = simulateReducePayment(
    simContext.active,
    simContext.periodIndex,
    simContext.amount,
    simContext.profile.annualRate,
    simContext.profile.termMonths,
    simContext.prepayOpts
  );

  if (result.error) {
    showToast(result.error);
    return;
  }

  simContext.hadReduceResult = true;

  const cmp = compareSchedules(simContext.baseline, result.rows);
  const el = document.getElementById('reduce-result');
  el.innerHTML =
    renderSummaryBlock(result.summary, 'reduce_payment') +
    `<div class="loan-stat-row"><span>较原计划省息</span><strong class="text-success">${formatCurrency(cmp.savedInterest)}</strong></div>
    <button class="btn btn-secondary btn-block save-scenario-btn" data-mode="reduce_payment" style="margin-top:12px">保存此方案</button>`;

  el.querySelector('.save-scenario-btn')?.addEventListener('click', async () => {
    await saveScenario({
      name: simContext.name || '减少月供',
      periodIndex: simContext.periodIndex,
      prepayDate: simContext.date,
      prepayAmount: simContext.amount,
      adjustMode: 'reduce_payment',
      remainingYears: null,
      snapshot: {
        ...result.summary,
        savedInterest: cmp.savedInterest
      }
    });
    await leaveAfterSaveScenario();
  });
}
