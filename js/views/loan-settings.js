import { parseCurrencyInput } from '../utils/format.js';
import { showToast } from './components.js';
import { navigate } from '../router.js';
import {
  getLoanProfile,
  saveLoanProfile,
  initializeLoanSchedules,
  hasLoanProfile,
  updateRateAndRecalc
} from '../loan/db-loan.js';

export const title = '公积金设置';

export async function render() {
  return '<div id="loan-settings-view" class="form-page"></div>';
}

export async function mount() {
  const profile = await getLoanProfile();
  const container = document.getElementById('loan-settings-view');
  const isNew = !profile;

  container.innerHTML = `
    <div class="card">
      <div class="form-group">
        <label class="form-label">公积金本金（元）</label>
        <input class="form-input" id="gjj-principal" type="number" inputmode="decimal" placeholder="例如 800000" value="${profile ? profile.gjjPrincipal / 100 : ''}">
      </div>
      <p class="form-hint" style="margin-bottom:12px">仅公积金参数。个人借贷请在「个人借贷」中管理。</p>
      <div class="form-group">
        <label class="form-label">首次还款日</label>
        <input class="form-input" id="first-payment-date" type="date" value="${profile?.firstPaymentDate || ''}">
      </div>
      <div class="form-group">
        <label class="form-label">年利率（%）</label>
        <input class="form-input" id="annual-rate" type="number" step="0.01" value="${profile ? (profile.annualRate * 100).toFixed(2) : '2.60'}">
      </div>
      <div class="form-group">
        <label class="form-label">贷款期数（月）</label>
        <input class="form-input" id="term-months" type="number" value="${profile?.termMonths || 360}">
      </div>
      ${isNew ? '<p class="form-hint">保存后将生成 30 年等额本金 baseline 与 active 计划表。</p>' : '<p class="form-hint">修改本金或起算日需重置计划（将清空已确认还款记录）。</p>'}
    </div>
    <div style="padding:0 16px 32px">
      <button class="btn btn-primary btn-block" id="save-loan-profile">保存</button>
      ${!isNew ? '<button class="btn btn-secondary btn-block" style="margin-top:8px" id="save-rate-only">仅更新利率（保留还款记录）</button>' : ''}
    </div>
  `;

  document.getElementById('save-loan-profile')?.addEventListener('click', async () => {
    const gjj = parseCurrencyInput(document.getElementById('gjj-principal').value);
    const firstPaymentDate = document.getElementById('first-payment-date').value;
    const annualRate = parseFloat(document.getElementById('annual-rate').value) / 100;
    const termMonths = parseInt(document.getElementById('term-months').value, 10);

    if (!gjj || gjj <= 0) {
      showToast('请填写公积金本金');
      return;
    }
    if (!firstPaymentDate) {
      showToast('请选择首次还款日');
      return;
    }

    const data = {
      gjjPrincipal: gjj,
      firstPaymentDate,
      annualRate: isNaN(annualRate) ? 0.026 : annualRate,
      termMonths: isNaN(termMonths) ? 360 : termMonths
    };

    if (isNew) {
      await saveLoanProfile(data);
      const p = await getLoanProfile();
      await initializeLoanSchedules(p);
      showToast('贷款计划已生成');
      navigate('loan/gjj');
    } else {
      const reset = confirm('修改本金或日期将重置全部还款计划与记录，确定吗？');
      if (!reset) return;
      const { db } = await import('../db.js');
      await db.transaction('rw', [
        db.loanSchedule,
        db.loanPayments,
        db.loanScenarios
      ], async () => {
        await db.loanPayments.clear();
        await db.loanScenarios.clear();
        await saveLoanProfile(data);
        const p = await getLoanProfile();
        await initializeLoanSchedules(p);
      });
      showToast('计划已重置');
      navigate('loan/gjj');
    }
  });

  document.getElementById('save-rate-only')?.addEventListener('click', async () => {
    const annualRate = parseFloat(document.getElementById('annual-rate').value) / 100;
    if (isNaN(annualRate)) {
      showToast('利率无效');
      return;
    }
    await updateRateAndRecalc(annualRate);
    showToast('利率已更新，active 计划已重算');
    navigate('loan/gjj');
  });
}
