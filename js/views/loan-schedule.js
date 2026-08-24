import { formatCurrency } from '../utils/format.js';
import { showToast } from './components.js';
import {
  getLoanProfile,
  getScheduleRows,
  getConfirmedPayments,
  confirmPeriodPayment,
  reconcileAdoptedLoanPlan
} from '../loan/db-loan.js';
import { getNextUnpaidPeriod } from '../loan/calculator.js';

export const title = '还款计划';

export async function render() {
  return '<div id="loan-schedule-view"></div>';
}

export async function mount() {
  await refresh();
}

async function refresh() {
  const container = document.getElementById('loan-schedule-view');
  const profile = await getLoanProfile();
  if (!profile) {
    container.innerHTML = '<p class="form-hint" style="padding:16px">请先完成贷款设置</p>';
    return;
  }

  await reconcileAdoptedLoanPlan();
  const active = await getScheduleRows('active');
  const payments = await getConfirmedPayments();
  const confirmed = payments.filter(p => !p.isPrepayment).map(p => p.periodIndex);
  const next = getNextUnpaidPeriod(active, confirmed);

  const byYear = {};
  for (const row of active) {
    const y = row.dueDate.slice(0, 4);
    if (!byYear[y]) byYear[y] = [];
    byYear[y].push(row);
  }

  let html = '';
  if (next) {
    html += `
      <div class="card loan-next-card">
        <div class="card-title">下一期 · 第 ${next.periodIndex} 期（${next.dueDate}）</div>
        <div class="loan-stat-row"><span>本金</span><strong>${formatCurrency(next.plannedPrincipal)}</strong></div>
        <div class="loan-stat-row"><span>利息</span><strong>${formatCurrency(next.plannedInterest)}</strong></div>
        <div class="loan-stat-row"><span>月供</span><strong>${formatCurrency(next.plannedPayment)}</strong></div>
        <button class="btn btn-primary btn-block" id="confirm-current" style="margin-top:12px">本期已按计划还</button>
      </div>
    `;
  }

  const years = Object.keys(byYear).sort();
  for (const y of years) {
    const rows = byYear[y];
    html += `<div class="loan-year-block">
      <div class="loan-year-title">${y} 年 <span>${rows.length} 期</span></div>
      <div class="list-group" style="margin-top:0">`;
    for (const row of rows) {
      const done = confirmed.includes(row.periodIndex);
      const isNext = next && row.periodIndex === next.periodIndex;
      html += `
        <div class="list-item loan-period-row ${done ? 'is-paid' : ''} ${isNext ? 'is-next' : ''}" data-period="${row.periodIndex}">
          <div class="list-item-content">
            <div class="list-item-title">第 ${row.periodIndex} 期 · ${row.dueDate}</div>
            <div class="list-item-subtitle">本金 ${formatCurrency(row.plannedPrincipal)} · 利息 ${formatCurrency(row.plannedInterest)}</div>
          </div>
          <div class="list-item-right">
            <div class="list-item-amount">${formatCurrency(row.plannedPayment)}</div>
            <div class="list-item-subtitle">${done ? '已还' : ''}</div>
          </div>
        </div>`;
    }
    html += '</div></div>';
  }

  container.innerHTML = html;

  document.getElementById('confirm-current')?.addEventListener('click', async () => {
    if (!next) return;
    await confirmPeriodPayment(next.periodIndex, next);
    showToast('已确认本期还款');
    await refresh();
  });
}
