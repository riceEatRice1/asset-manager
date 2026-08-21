import { formatCurrency } from '../utils/format.js';
import { renderEmptyState } from './components.js';
import { navigate } from '../router.js';
import { hasLoanProfile, getLoanSummary } from '../loan/db-loan.js';

export const title = '公积金借贷';

const PREPAY_PREVIEW_COUNT = 3;
let prepaysExpanded = false;

function renderAdoptedPrepaysCard(adoptedPrepays) {
  if (!adoptedPrepays.length) return '';

  const showToggle = adoptedPrepays.length > PREPAY_PREVIEW_COUNT;
  const visible = prepaysExpanded
    ? adoptedPrepays
    : adoptedPrepays.slice(0, PREPAY_PREVIEW_COUNT);

  let rows = '';
  for (const pr of visible) {
    const note = pr.note ? `<div class="list-item-subtitle">${pr.note}</div>` : '';
    rows += `<div class="loan-stat-row loan-prepay-history-row">
      <span>${pr.date}${note}</span>
      <strong>${formatCurrency(pr.prepayAmount)}</strong>
    </div>`;
  }

  const toggleBtn = showToggle
    ? `<button type="button" class="loan-prepay-history-toggle" aria-label="${prepaysExpanded ? '收起' : '查看全部已采纳提前还'}">
        <span class="list-item-chevron">${prepaysExpanded ? '⌄' : '›'}</span>
       </button>`
    : '';

  return `<div class="card loan-prepay-history-card">
    <div class="loan-prepay-history-header">
      <div class="card-title">已采纳提前还</div>
      ${toggleBtn}
    </div>
    ${rows}
  </div>`;
}

export async function render() {
  return '<div id="loan-gjj-view"></div>';
}

export async function mount() {
  prepaysExpanded = false;
  await refresh();
}

async function refresh() {
  const container = document.getElementById('loan-gjj-view');

  if (!(await hasLoanProfile())) {
    container.innerHTML =
      renderEmptyState('🏦', '尚未设置公积金贷款\n请先完成贷款参数设置', '去设置') +
      '<div style="padding:0 16px 24px"><button class="btn btn-primary btn-block" id="gjj-setup-btn">公积金设置</button></div>';
    container.querySelector('#gjj-setup-btn')?.addEventListener('click', () =>
      navigate('loan/settings', { push: true })
    );
    container.querySelector('.empty-state-btn')?.addEventListener('click', () =>
      navigate('loan/settings', { push: true })
    );
    return;
  }

  const s = await getLoanSummary();
  if (!s) {
    container.innerHTML = '<p class="form-hint" style="padding:16px">数据加载失败</p>';
    return;
  }
  const p = s.profile;
  const gjjRemain = s.nextPeriod?.openingBalance ?? p.gjjPrincipal;
  const nextPayment = s.nextPeriod?.plannedPayment ?? 0;

  const prepayHtml = renderAdoptedPrepaysCard(s.adoptedPrepays || []);

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <span class="card-title">公积金贷款</span>
        <span class="text-secondary" style="font-size:13px">${(p.annualRate * 100).toFixed(2)}% · 等额本金</span>
      </div>
      <div class="loan-kpi-grid">
        <div class="loan-kpi"><div class="loan-kpi-label">贷款本金</div><div class="loan-kpi-value">${formatCurrency(p.gjjPrincipal)}</div></div>
        <div class="loan-kpi"><div class="loan-kpi-label">剩余本金</div><div class="loan-kpi-value">${formatCurrency(gjjRemain)}</div></div>
        <div class="loan-kpi"><div class="loan-kpi-label">下期月供</div><div class="loan-kpi-value">${formatCurrency(nextPayment)}</div></div>
        <div class="loan-kpi"><div class="loan-kpi-label">已还本息</div><div class="loan-kpi-value">${formatCurrency(s.paidPrincipal + s.paidInterest)}</div></div>
      </div>
      <div class="loan-stat-row"><span>当前计划剩余</span><strong>${s.planRemainingMonths} 期</strong></div>
      <div class="loan-stat-row"><span>当前计划结束日</span><strong>${s.planEndDate || '-'}</strong></div>
      ${s.baselineEndDate && s.planEndDate !== s.baselineEndDate ? `<div class="loan-stat-row"><span>原合同结束日</span><strong>${s.baselineEndDate}</strong></div>` : ''}
      <div class="loan-stat-row"><span>预计剩余本息</span><strong>${formatCurrency(s.remainingPrincipal + s.remainingInterest)}</strong></div>
    </div>
    ${prepayHtml}

    <div class="list-group loan-submenu">
      <div class="list-item loan-nav" data-route="loan/schedule">
        <div class="list-item-content">
          <div class="list-item-title">还款计划表</div>
          <div class="list-item-subtitle">查看每期本金、利息，确认还款</div>
        </div>
        <span class="list-item-chevron">›</span>
      </div>
      <div class="list-item loan-nav" data-route="loan/prepay">
        <div class="list-item-content">
          <div class="list-item-title">提前还款</div>
          <div class="list-item-subtitle">模拟缩短年限或减月供</div>
        </div>
        <span class="list-item-chevron">›</span>
      </div>
      <div class="list-item loan-nav" data-route="loan/settings">
        <div class="list-item-content">
          <div class="list-item-title">公积金设置</div>
          <div class="list-item-subtitle">本金、首次还款日、利率</div>
        </div>
        <span class="list-item-chevron">›</span>
      </div>
    </div>
  `;

  container.querySelector('.loan-prepay-history-toggle')?.addEventListener('click', async () => {
    prepaysExpanded = !prepaysExpanded;
    await refresh();
  });

  container.querySelectorAll('.loan-nav').forEach(el => {
    el.addEventListener('click', () =>
      navigate(el.dataset.route, { push: true })
    );
  });
}
