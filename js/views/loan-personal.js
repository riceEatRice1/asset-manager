import { formatCurrency, parseCurrencyInput } from '../utils/format.js';
import { showToast, showModal } from './components.js';
import {
  getPersonalBorrowers,
  getPersonalPayments,
  addPersonalBorrower,
  updatePersonalBorrower,
  deletePersonalBorrower,
  addPersonalPayment,
  updatePersonalPayment,
  deletePersonalPayment,
  getPersonalLoansSummary
} from '../loan/db-loan.js';

export const title = '个人借贷';

let expandedBorrowerId = null;

export async function render() {
  return '<div id="loan-personal-view"></div>';
}

export async function mount() {
  await refresh();
}

function showFormModal({ title, bodyHtml, onConfirm }) {
  const overlay = document.getElementById('modal-overlay');
  const content = document.getElementById('modal-content');
  content.innerHTML = `
    <div class="modal-header">
      <div class="modal-title">${title}</div>
    </div>
    <div style="padding:0 4px">${bodyHtml}</div>
    <div class="modal-actions">
      <button class="modal-btn modal-btn-cancel" id="modal-cancel">取消</button>
      <button class="modal-btn modal-btn-primary" id="modal-confirm">保存</button>
    </div>
  `;
  overlay.classList.remove('hidden');
  requestAnimationFrame(() => overlay.classList.add('show'));

  const close = () => {
    overlay.classList.remove('show');
    setTimeout(() => overlay.classList.add('hidden'), 200);
  };

  content.querySelector('#modal-cancel').onclick = close;
  content.querySelector('#modal-confirm').onclick = async () => {
    const ok = await onConfirm();
    if (ok !== false) close();
  };
  overlay.onclick = e => {
    if (e.target === overlay) close();
  };
}

async function refresh() {
  const container = document.getElementById('loan-personal-view');
  const summary = await getPersonalLoansSummary();

  let html = `
    <div class="card">
      <div class="loan-kpi-grid">
        <div class="loan-kpi"><div class="loan-kpi-label">借款合计</div><div class="loan-kpi-value">${formatCurrency(summary.totalPrincipal)}</div></div>
        <div class="loan-kpi"><div class="loan-kpi-label">已还合计</div><div class="loan-kpi-value">${formatCurrency(summary.totalPaid)}</div></div>
      </div>
      <div class="loan-stat-row"><span>剩余待还</span><strong>${formatCurrency(summary.totalRemaining)}</strong></div>
      <button class="btn btn-primary btn-block" id="add-borrower-btn" style="margin-top:12px">添加借款人</button>
    </div>
  `;

  if (summary.borrowers.length === 0) {
    html += '<p class="form-hint" style="padding:16px;text-align:center">暂无借款人，点击上方按钮添加</p>';
  }

  for (const b of summary.borrowers) {
    const expanded = expandedBorrowerId === b.id;
    const payments = expanded ? await getPersonalPayments(b.id) : [];

    html += `
      <div class="card loan-borrower-card" data-borrower-id="${b.id}">
        <div class="loan-borrower-header">
          <div>
            <div class="loan-borrower-name">${escapeHtml(b.name)}</div>
            <div class="list-item-subtitle">借款 ${formatCurrency(b.principalCents)} · 已还 ${formatCurrency(b.paid)} · 剩余 ${formatCurrency(b.remaining)}</div>
          </div>
          <span class="list-item-chevron">${expanded ? '⌄' : '›'}</span>
        </div>
        <div class="loan-borrower-actions">
          <button class="btn btn-secondary btn-sm edit-borrower-btn" data-id="${b.id}">编辑</button>
          <button class="btn btn-secondary btn-sm add-payment-btn" data-id="${b.id}">记还款</button>
          <button class="btn btn-secondary btn-sm del-borrower-btn" data-id="${b.id}">删除</button>
        </div>
    `;

    if (expanded) {
      html += '<div class="loan-payment-list">';
      if (payments.length === 0) {
        html += '<p class="form-hint" style="padding:8px 0">暂无还款记录</p>';
      } else {
        for (const p of [...payments].reverse()) {
          html += `
            <div class="loan-payment-item">
              <div>
                <div class="list-item-title">${p.date}</div>
                <div class="list-item-subtitle">${escapeHtml(p.note || '还款')} · ${formatCurrency(p.amountCents)}</div>
              </div>
              <div class="loan-payment-item-btns">
                <button class="btn btn-secondary btn-sm edit-payment-btn" data-id="${p.id}" data-borrower="${b.id}">改</button>
                <button class="btn btn-secondary btn-sm del-payment-btn" data-id="${p.id}">删</button>
              </div>
            </div>`;
        }
      }
      html += '</div>';
    }
    html += '</div>';
  }

  container.innerHTML = html;
  bindEvents(container);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function bindEvents(container) {
  document.getElementById('add-borrower-btn')?.addEventListener('click', () => {
    showFormModal({
      title: '添加借款人',
      bodyHtml: `
        <div class="form-group"><label class="form-label">借款人</label>
          <input class="form-input" id="f-name" type="text" placeholder="姓名或称谓"></div>
        <div class="form-group"><label class="form-label">借款金额（元）</label>
          <input class="form-input" id="f-principal" type="number" inputmode="decimal"></div>
      `,
      onConfirm: async () => {
        const name = document.getElementById('f-name').value.trim();
        const principal = parseCurrencyInput(document.getElementById('f-principal').value);
        if (!name) {
          showToast('请填写借款人');
          return false;
        }
        if (!principal || principal <= 0) {
          showToast('请填写借款金额');
          return false;
        }
        await addPersonalBorrower({ name, principalCents: principal });
        showToast('已添加');
        await refresh();
      }
    });
  });

  container.querySelectorAll('.loan-borrower-header').forEach(el => {
    el.addEventListener('click', () => {
      const id = parseInt(el.closest('.loan-borrower-card').dataset.borrowerId, 10);
      expandedBorrowerId = expandedBorrowerId === id ? null : id;
      refresh();
    });
  });

  container.querySelectorAll('.edit-borrower-btn').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const id = parseInt(btn.dataset.id, 10);
      const borrowers = await getPersonalBorrowers();
      const b = borrowers.find(x => x.id === id);
      if (!b) return;
      showFormModal({
        title: '编辑借款人',
        bodyHtml: `
          <div class="form-group"><label class="form-label">借款人</label>
            <input class="form-input" id="f-name" type="text" value="${escapeHtml(b.name)}"></div>
          <div class="form-group"><label class="form-label">借款金额（元）</label>
            <input class="form-input" id="f-principal" type="number" value="${b.principalCents / 100}"></div>
        `,
        onConfirm: async () => {
          const name = document.getElementById('f-name').value.trim();
          const principal = parseCurrencyInput(document.getElementById('f-principal').value);
          if (!name || !principal) {
            showToast('请填写完整');
            return false;
          }
          await updatePersonalBorrower(id, { name, principalCents: principal });
          showToast('已保存');
          await refresh();
        }
      });
    });
  });

  container.querySelectorAll('.del-borrower-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const id = parseInt(btn.dataset.id, 10);
      showModal({
        title: '删除借款人',
        message: '将同时删除其全部还款记录，确定吗？',
        danger: true,
        onConfirm: async () => {
          await deletePersonalBorrower(id);
          if (expandedBorrowerId === id) expandedBorrowerId = null;
          showToast('已删除');
          await refresh();
        }
      });
    });
  });

  container.querySelectorAll('.add-payment-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      openPaymentForm(parseInt(btn.dataset.id, 10), null);
    });
  });

  container.querySelectorAll('.edit-payment-btn').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const paymentId = parseInt(btn.dataset.id, 10);
      const borrowerId = parseInt(btn.dataset.borrower, 10);
      const payments = await getPersonalPayments(borrowerId);
      const p = payments.find(x => x.id === paymentId);
      if (p) openPaymentForm(borrowerId, p);
    });
  });

  container.querySelectorAll('.del-payment-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const id = parseInt(btn.dataset.id, 10);
      showModal({
        title: '删除还款记录',
        message: '确定删除这笔还款吗？',
        danger: true,
        onConfirm: async () => {
          await deletePersonalPayment(id);
          showToast('已删除');
          await refresh();
        }
      });
    });
  });
}

function openPaymentForm(borrowerId, existing) {
  const isEdit = !!existing;
  showFormModal({
    title: isEdit ? '修改还款' : '记录还款',
    bodyHtml: `
      <div class="form-group"><label class="form-label">还款日期</label>
        <input class="form-input" id="f-date" type="date" value="${existing?.date || ''}"></div>
      <div class="form-group"><label class="form-label">还款金额（元）</label>
        <input class="form-input" id="f-amount" type="number" inputmode="decimal" value="${existing ? existing.amountCents / 100 : ''}"></div>
      <div class="form-group"><label class="form-label">备注</label>
        <input class="form-input" id="f-note" type="text" value="${existing ? escapeHtml(existing.note || '') : ''}" placeholder="可选"></div>
    `,
    onConfirm: async () => {
      const date = document.getElementById('f-date').value;
      const amount = parseCurrencyInput(document.getElementById('f-amount').value);
      const note = document.getElementById('f-note').value.trim();
      if (!date || !amount || amount <= 0) {
        showToast('请填写日期和金额');
        return false;
      }
      if (isEdit) {
        await updatePersonalPayment(existing.id, { date, amountCents: amount, note });
        showToast('已更新');
      } else {
        await addPersonalPayment({ borrowerId, date, amountCents: amount, note });
        showToast('已记录');
      }
      expandedBorrowerId = borrowerId;
      await refresh();
    }
  });
}
