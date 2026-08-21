import { formatCurrency } from '../utils/format.js';
import { renderEmptyState } from './components.js';
import { navigate } from '../router.js';
import {
  hasLoanProfile,
  getLoanSummary,
  getPersonalLoansSummary
} from '../loan/db-loan.js';

export const title = '还贷';

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export async function render() {
  return '<div id="loan-view"></div>';
}

export async function mount() {
  await refresh();
}

async function refresh() {
  const container = document.getElementById('loan-view');
  const hasGjj = await hasLoanProfile();
  const [s, personal] = await Promise.all([
    hasGjj ? getLoanSummary() : Promise.resolve(null),
    getPersonalLoansSummary()
  ]);

  let personalBorrowersHtml = '';
  if (personal.borrowers.length === 0) {
    personalBorrowersHtml =
      '<p class="form-hint" style="margin-top:8px">暂无借款人</p>';
  } else {
    personalBorrowersHtml = '<div class="loan-borrower-preview">';
    for (const b of personal.borrowers) {
      personalBorrowersHtml += `
        <div class="loan-stat-row">
          <span>${escapeHtml(b.name)}</span>
          <strong>剩 ${formatCurrency(b.remaining)}</strong>
        </div>`;
    }
    personalBorrowersHtml += '</div>';
  }

  const gjjPrincipal = s?.profile?.gjjPrincipal ?? 0;
  const totalLoan = gjjPrincipal + personal.totalPrincipal;
  const remainingLoan = (s?.remainingPrincipal ?? 0) + personal.totalRemaining;

  let gjjCardHtml = '';
  if (!hasGjj) {
    gjjCardHtml = `
      <p class="form-hint" style="margin-top:8px">尚未设置公积金贷款</p>
      <button class="btn btn-secondary btn-block loan-enter-btn" data-route="loan/gjj" style="margin-top:12px">进入公积金借贷</button>`;
  } else {
    const p = s.profile;
    const gjjRemain = s.nextPeriod?.openingBalance ?? p.gjjPrincipal;
    const nextPayment = s.nextPeriod?.plannedPayment ?? 0;
    gjjCardHtml = `
      <div class="loan-kpi-grid">
        <div class="loan-kpi"><div class="loan-kpi-label">剩余本金</div><div class="loan-kpi-value">${formatCurrency(gjjRemain)}</div></div>
        <div class="loan-kpi"><div class="loan-kpi-label">下期月供</div><div class="loan-kpi-value">${formatCurrency(nextPayment)}</div></div>
      </div>
      <div class="loan-stat-row"><span>预计剩余本息</span><strong>${formatCurrency(s.remainingPrincipal + s.remainingInterest)}</strong></div>
      <button class="btn btn-secondary btn-block loan-enter-btn" data-route="loan/gjj" style="margin-top:12px">进入公积金借贷</button>`;
  }

  container.innerHTML = `
    <div class="loan-hero card">
      <div class="loan-hero-label">剩余贷款</div>
      <div class="loan-hero-value">${formatCurrency(remainingLoan)}</div>
      <div class="loan-hero-sub">贷款总数 ${formatCurrency(totalLoan)}</div>
    </div>

    <div class="card loan-section-card">
      <div class="card-header"><span class="card-title">个人借贷</span></div>
      <div class="loan-kpi-grid">
        <div class="loan-kpi"><div class="loan-kpi-label">借款合计</div><div class="loan-kpi-value">${formatCurrency(personal.totalPrincipal)}</div></div>
        <div class="loan-kpi"><div class="loan-kpi-label">剩余待还</div><div class="loan-kpi-value">${formatCurrency(personal.totalRemaining)}</div></div>
      </div>
      ${personalBorrowersHtml}
      <button class="btn btn-secondary btn-block loan-enter-btn" data-route="loan/personal" style="margin-top:12px">进入个人借贷</button>
    </div>

    <div class="card loan-section-card">
      <div class="card-header"><span class="card-title">公积金借贷</span></div>
      ${gjjCardHtml}
    </div>
  `;

  container.querySelectorAll('.loan-enter-btn').forEach(el => {
    el.addEventListener('click', () =>
      navigate(el.dataset.route, { push: true })
    );
  });
}
