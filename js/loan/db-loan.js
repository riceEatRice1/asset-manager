import { db } from '../db.js';
import {
  generateEqualPrincipalSchedule,
  applyPrepayment,
  recalcFromPeriod,
  sumSchedule,
  getNextUnpaidPeriod
} from './calculator.js';

function toScheduleRecord(scheduleType, row) {
  return {
    scheduleType,
    periodIndex: row.periodIndex,
    dueDate: row.dueDate,
    plannedPrincipal: row.plannedPrincipal,
    plannedInterest: row.plannedInterest,
    plannedPayment: row.plannedPayment,
    openingBalance: row.openingBalance,
    closingBalance: row.closingBalance
  };
}

// Dexie v2 表定义（与 v1 并存升级）
db.version(2).stores({
  accounts: '++id, order, type, isArchived',
  records: '++id, accountId, date, [accountId+date]',
  loanProfile: '++id',
  loanSchedule: '++id, scheduleType, [scheduleType+periodIndex]',
  loanPayments: '++id, periodIndex, date, status',
  loanScenarios: '++id, createdAt',
  loanGoals: '++id, type',
  loanPlannedPrepays: '++id, plannedDate'
});

db.version(3).stores({
  accounts: '++id, order, type, isArchived',
  records: '++id, accountId, date, [accountId+date]',
  loanProfile: '++id',
  loanSchedule: '++id, scheduleType, [scheduleType+periodIndex]',
  loanPayments: '++id, periodIndex, date, status',
  loanScenarios: '++id, createdAt',
  loanGoals: '++id, type',
  loanPlannedPrepays: '++id, plannedDate',
  loanPersonalBorrowers: '++id, order',
  loanPersonalPayments: '++id, borrowerId, date, [borrowerId+date]'
}).upgrade(async tx => {
  const profile = await tx.table('loanProfile').toCollection().first();
  if (!profile) return;
  const hasBorrowers = (await tx.table('loanPersonalBorrowers').count()) > 0;
  if (hasBorrowers) return;
  const principal = profile.personalPrincipal || 0;
  const paid = profile.personalPaid || 0;
  if (principal <= 0 && paid <= 0) return;

  const borrowerId = await tx.table('loanPersonalBorrowers').add({
    name: '个人借贷',
    principalCents: principal,
    order: 0,
    createdAt: Date.now()
  });
  if (paid > 0) {
    await tx.table('loanPersonalPayments').add({
      borrowerId,
      date: new Date().toISOString().slice(0, 10),
      amountCents: paid,
      note: '自旧版迁移',
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
  }
});

db.version(4).stores({
  accounts: '++id, order, type, isArchived',
  records: '++id, accountId, date, [accountId+date]',
  loanProfile: '++id',
  loanSchedule: '++id, scheduleType, [scheduleType+periodIndex]',
  loanPayments: '++id, periodIndex, date, status',
  loanScenarios: '++id, createdAt',
  loanGoals: '++id, type',
  loanPlannedPrepays: '++id, plannedDate',
  loanPersonalBorrowers: '++id, order',
  loanPersonalPayments: '++id, borrowerId, date, [borrowerId+date]'
}).upgrade(async tx => {
  const profile = await tx.table('loanProfile').toCollection().first();
  if (!profile) return;

  const [scenarios, payments, baseline] = await Promise.all([
    tx.table('loanScenarios').toArray(),
    tx.table('loanPayments').toArray(),
    tx.table('loanSchedule').where('scheduleType').equals('baseline').sortBy('periodIndex')
  ]);
  const legacyAdopted = scenarios.filter(scenario => {
    if (scenario.adjustMode !== 'shorten_term' || scenario.remainingYears) {
      return false;
    }
    return scenario.adoptedAt || payments.some(payment =>
      payment.isPrepayment &&
      payment.periodIndex === scenario.periodIndex &&
      payment.prepayAmount === scenario.prepayAmount &&
      payment.date === scenario.prepayDate
    );
  });

  if (legacyAdopted.length !== 1 || baseline.length === 0) return;

  const scenario = legacyAdopted[0];
  const shortenYears =
    Number(scenario.shortenYears) ||
    Number(scenario.snapshot?.shortenYears) ||
    0;
  const remainingYears = Math.round(profile.termMonths / 12) - shortenYears;
  if (remainingYears < 1) return;

  const repairedRows = applyPrepayment(
    baseline,
    scenario.periodIndex,
    scenario.prepayAmount,
    scenario.adjustMode,
    profile.annualRate,
    profile.termMonths,
    { remainingYears, principalCents: profile.gjjPrincipal }
  );
  if (repairedRows === baseline) return;

  const schedule = tx.table('loanSchedule');
  await schedule.where('scheduleType').equals('active').delete();
  await schedule.bulkAdd(
    repairedRows.map(row => toScheduleRecord('active', row))
  );
  await tx.table('loanScenarios').update(scenario.id, {
    remainingYears,
    snapshot: {
      ...(scenario.snapshot || {}),
      remainingYears,
      newRemainingMonths: remainingYears * 12,
      newEndDate: repairedRows[repairedRows.length - 1]?.dueDate || null
    }
  });
});

// ========== Profile ==========

export async function getLoanProfile() {
  return db.loanProfile.toCollection().first();
}

export async function hasLoanProfile() {
  return (await db.loanProfile.count()) > 0;
}

export async function saveLoanProfile(data) {
  const existing = await getLoanProfile();
  const now = Date.now();
  const payload = {
    gjjPrincipal: data.gjjPrincipal,
    personalPrincipal: 0,
    personalPaid: 0,
    firstPaymentDate: data.firstPaymentDate,
    annualRate: data.annualRate ?? 0.026,
    termMonths: data.termMonths ?? 360,
    repaymentMethod: 'equal_principal',
    updatedAt: now
  };

  if (existing) {
    await db.loanProfile.update(existing.id, payload);
    return existing.id;
  }
  return db.loanProfile.add({ ...payload, createdAt: now });
}

export async function updateLoanProfile(changes) {
  const profile = await getLoanProfile();
  if (!profile) return;
  await db.loanProfile.update(profile.id, { ...changes, updatedAt: Date.now() });
}

// ========== Schedule ==========

export async function clearSchedules(scheduleType) {
  await db.loanSchedule.where('scheduleType').equals(scheduleType).delete();
}

export async function saveScheduleRows(scheduleType, rows) {
  await clearSchedules(scheduleType);
  const records = rows.map(row => toScheduleRecord(scheduleType, row));
  await db.loanSchedule.bulkAdd(records);
}

export async function getScheduleRows(scheduleType) {
  const rows = await db.loanSchedule
    .where('scheduleType')
    .equals(scheduleType)
    .sortBy('periodIndex');
  return rows;
}

export async function initializeLoanSchedules(profile) {
  const rows = generateEqualPrincipalSchedule({
    principalCents: profile.gjjPrincipal,
    annualRate: profile.annualRate,
    termMonths: profile.termMonths,
    firstPaymentDate: profile.firstPaymentDate
  });
  await db.transaction('rw', [db.loanSchedule, db.loanPayments], async () => {
    await saveScheduleRows('baseline', rows);
    await saveScheduleRows('active', rows.map(r => ({ ...r })));
  });
  return rows;
}

export async function regenerateActiveSchedule(rows) {
  await saveScheduleRows('active', rows);
}

// ========== Payments ==========

export async function getConfirmedPayments() {
  return db.loanPayments.where('status').equals('confirmed').toArray();
}

export async function getPaymentForPeriod(periodIndex) {
  return db.loanPayments
    .where('periodIndex')
    .equals(periodIndex)
    .filter(payment => !payment.isPrepayment)
    .first();
}

export async function confirmPeriodPayment(periodIndex, scheduleRow) {
  const existing = await getPaymentForPeriod(periodIndex);
  const payload = {
    periodIndex,
    date: scheduleRow.dueDate,
    actualPrincipal: scheduleRow.plannedPrincipal,
    actualInterest: scheduleRow.plannedInterest,
    isPrepayment: 0,
    prepayAmount: 0,
    status: 'confirmed',
    note: ''
  };
  if (existing) {
    await db.loanPayments.update(existing.id, payload);
  } else {
    await db.loanPayments.add(payload);
  }
}

export async function rollbackLatestPeriodPayment(expectedPeriodIndex) {
  const payments = await getConfirmedPayments();
  const latest = payments
    .filter(payment => !payment.isPrepayment)
    .sort((a, b) => b.periodIndex - a.periodIndex)[0];

  if (!latest) throw new Error('暂无可回退的还款');
  if (latest.periodIndex !== expectedPeriodIndex) {
    throw new Error('还款状态已变化，请刷新后重试');
  }

  await db.loanPayments.delete(latest.id);
  return latest;
}

export async function recordPrepayment({ periodIndex, date, prepayAmount, note }) {
  await db.loanPayments.add({
    periodIndex,
    date,
    actualPrincipal: prepayAmount,
    actualInterest: 0,
    isPrepayment: 1,
    prepayAmount,
    status: 'confirmed',
    note: note || ''
  });
}

// ========== Scenarios ==========

export async function getScenarios() {
  return db.loanScenarios.orderBy('createdAt').reverse().toArray();
}

export async function saveScenario(data) {
  return db.loanScenarios.add({
    ...data,
    createdAt: Date.now()
  });
}

export async function deleteScenario(id) {
  return db.loanScenarios.delete(id);
}

export function isScenarioAdopted(scenario, payments) {
  if (scenario.adoptedAt) return true;
  return payments.some(
    p =>
      p.isPrepayment &&
      p.periodIndex === scenario.periodIndex &&
      p.prepayAmount === scenario.prepayAmount &&
      p.date === scenario.prepayDate
  );
}

function getScenarioRemainingYears(scenario, profile) {
  const explicit =
    Number(scenario.remainingYears) ||
    Number(scenario.snapshot?.remainingYears) ||
    0;
  if (explicit > 0) return explicit;

  const shortened =
    Number(scenario.shortenYears) ||
    Number(scenario.snapshot?.shortenYears) ||
    0;
  return shortened > 0
    ? Math.max(1, Math.round(profile.termMonths / 12) - shortened)
    : 0;
}

function schedulesMatch(current, expected) {
  const fields = [
    'periodIndex',
    'dueDate',
    'plannedPrincipal',
    'plannedInterest',
    'plannedPayment',
    'openingBalance',
    'closingBalance'
  ];
  return current.length === expected.length && current.every((row, index) =>
    fields.every(field => row[field] === expected[index]?.[field])
  );
}

export async function reconcileAdoptedLoanPlan() {
  const [profile, storedBaseline, active, scenarios, payments] = await Promise.all([
    getLoanProfile(),
    getScheduleRows('baseline'),
    getScheduleRows('active'),
    getScenarios(),
    getConfirmedPayments()
  ]);
  if (!profile) return { repaired: false };

  const baseline = generateEqualPrincipalSchedule({
    principalCents: profile.gjjPrincipal,
    annualRate: profile.annualRate,
    termMonths: profile.termMonths,
    firstPaymentDate: profile.firstPaymentDate
  });
  const baselineChanged = !schedulesMatch(storedBaseline, baseline);

  const adopted = scenarios
    .filter(scenario => isScenarioAdopted(scenario, payments))
    .sort((a, b) =>
      (a.prepayDate || '').localeCompare(b.prepayDate || '') ||
      (a.createdAt || 0) - (b.createdAt || 0)
    );
  if (adopted.length === 0) {
    const activeChanged = !schedulesMatch(active, baseline);
    if (!baselineChanged && !activeChanged) return { repaired: false };
    await db.transaction('rw', db.loanSchedule, async () => {
      if (baselineChanged) await saveScheduleRows('baseline', baseline);
      if (activeChanged) await saveScheduleRows('active', baseline);
    });
    return {
      repaired: true,
      baselineChanged,
      scheduleChanged: activeChanged,
      correctedPayments: 0
    };
  }

  let expected = baseline;
  for (const scenario of adopted) {
    const remainingYears = getScenarioRemainingYears(scenario, profile);
    const next = applyPrepayment(
      expected,
      scenario.periodIndex,
      scenario.prepayAmount,
      scenario.adjustMode,
      profile.annualRate,
      profile.termMonths,
      {
        remainingYears,
        principalCents: profile.gjjPrincipal
      }
    );
    if (next === expected) return { repaired: false };
    expected = next;
  }

  const scheduleChanged = !schedulesMatch(active, expected);
  const regularPayments = payments.filter(payment => !payment.isPrepayment);
  const paymentChanges = regularPayments
    .map(payment => {
      const row = expected.find(item => item.periodIndex === payment.periodIndex);
      if (!row) return null;
      const changed =
        payment.date !== row.dueDate ||
        payment.actualPrincipal !== row.plannedPrincipal ||
        payment.actualInterest !== row.plannedInterest;
      return changed ? { payment, row } : null;
    })
    .filter(Boolean);

  if (!baselineChanged && !scheduleChanged && paymentChanges.length === 0) {
    return { repaired: false };
  }

  await db.transaction('rw', [db.loanSchedule, db.loanPayments], async () => {
    if (baselineChanged) {
      await saveScheduleRows('baseline', baseline);
    }
    if (scheduleChanged) {
      await saveScheduleRows('active', expected);
    }
    for (const { payment, row } of paymentChanges) {
      await db.loanPayments.update(payment.id, {
        date: row.dueDate,
        actualPrincipal: row.plannedPrincipal,
        actualInterest: row.plannedInterest
      });
    }
  });

  return {
    repaired: true,
    baselineChanged,
    scheduleChanged,
    correctedPayments: paymentChanges.length
  };
}

export async function adoptScenario(scenario) {
  const payments = await getConfirmedPayments();
  if (isScenarioAdopted(scenario, payments)) {
    throw new Error('该方案已采纳');
  }

  const { applyPrepayment } = await import('./calculator.js');
  const profile = await getLoanProfile();
  if (!profile) throw new Error('请先完成公积金设置');

  const active = await getScheduleRows('active');
  const periodIndex = scenario.periodIndex;
  if (!periodIndex || !active.some(r => r.periodIndex === periodIndex)) {
    throw new Error('方案期次无效，请重新模拟并保存');
  }

  const legacyShortenYears =
    Number(scenario.shortenYears) ||
    Number(scenario.snapshot?.shortenYears) ||
    0;
  const remainingYears =
    Number(scenario.remainingYears) ||
    Number(scenario.snapshot?.remainingYears) ||
    (legacyShortenYears > 0
      ? Math.max(1, Math.round(profile.termMonths / 12) - legacyShortenYears)
      : 0);
  if (scenario.adjustMode === 'shorten_term' && remainingYears < 1) {
    throw new Error('期限调整方案缺少「调整后年限」，请重新生成并保存');
  }

  const newRows = applyPrepayment(
    active,
    periodIndex,
    scenario.prepayAmount,
    scenario.adjustMode,
    profile.annualRate,
    profile.termMonths,
    {
      remainingYears,
      principalCents: profile.gjjPrincipal
    }
  );
  await db.transaction('rw', [db.loanSchedule, db.loanPayments, db.loanScenarios], async () => {
    await regenerateActiveSchedule(newRows);
    await recordPrepayment({
      periodIndex,
      date: scenario.prepayDate,
      prepayAmount: scenario.prepayAmount,
      note: scenario.name || '提前还款'
    });
    await db.loanScenarios.update(scenario.id, { adoptedAt: Date.now() });
  });
}

// ========== Goals & Planned ==========

export async function getLoanGoals() {
  return db.loanGoals.toArray();
}

export async function saveLoanGoal(goal) {
  if (goal.id) {
    return db.loanGoals.update(goal.id, goal);
  }
  return db.loanGoals.add(goal);
}

export async function deleteLoanGoal(id) {
  return db.loanGoals.delete(id);
}

export async function getPlannedPrepays() {
  return db.loanPlannedPrepays.orderBy('plannedDate').toArray();
}

export async function savePlannedPrepay(data) {
  if (data.id) {
    return db.loanPlannedPrepays.update(data.id, data);
  }
  return db.loanPlannedPrepays.add({
    includedInForecast: 1,
    preferredMode: 'shorten_term',
    ...data
  });
}

export async function deletePlannedPrepay(id) {
  return db.loanPlannedPrepays.delete(id);
}

// ========== Personal borrowers & payments ==========

export async function getPersonalBorrowers() {
  return db.loanPersonalBorrowers.orderBy('order').toArray();
}

export async function addPersonalBorrower({ name, principalCents }) {
  const last = await db.loanPersonalBorrowers.orderBy('order').last();
  const order = last ? last.order + 1 : 0;
  return db.loanPersonalBorrowers.add({
    name: name.trim(),
    principalCents,
    order,
    createdAt: Date.now()
  });
}

export async function updatePersonalBorrower(id, changes) {
  return db.loanPersonalBorrowers.update(id, changes);
}

export async function deletePersonalBorrower(id) {
  await db.transaction('rw', [db.loanPersonalBorrowers, db.loanPersonalPayments], async () => {
    await db.loanPersonalPayments.where('borrowerId').equals(id).delete();
    await db.loanPersonalBorrowers.delete(id);
  });
}

export async function getPersonalPayments(borrowerId) {
  return db.loanPersonalPayments
    .where('borrowerId')
    .equals(borrowerId)
    .sortBy('date');
}

export async function getAllPersonalPayments() {
  return db.loanPersonalPayments.orderBy('date').toArray();
}

export async function addPersonalPayment({ borrowerId, date, amountCents, note }) {
  const now = Date.now();
  return db.loanPersonalPayments.add({
    borrowerId,
    date,
    amountCents,
    note: note || '',
    createdAt: now,
    updatedAt: now
  });
}

export async function updatePersonalPayment(id, changes) {
  return db.loanPersonalPayments.update(id, {
    ...changes,
    updatedAt: Date.now()
  });
}

export async function deletePersonalPayment(id) {
  return db.loanPersonalPayments.delete(id);
}

export async function getPersonalLoansSummary() {
  const borrowers = await getPersonalBorrowers();
  const allPayments = await getAllPersonalPayments();
  const paidByBorrower = {};
  for (const p of allPayments) {
    paidByBorrower[p.borrowerId] =
      (paidByBorrower[p.borrowerId] || 0) + (p.amountCents || 0);
  }

  const items = borrowers.map(b => {
    const paid = paidByBorrower[b.id] || 0;
    const principal = b.principalCents || 0;
    return {
      ...b,
      paid,
      remaining: Math.max(0, principal - paid)
    };
  });

  const totalPrincipal = items.reduce((s, b) => s + b.principalCents, 0);
  const totalPaid = items.reduce((s, b) => s + b.paid, 0);

  return {
    borrowers: items,
    totalPrincipal,
    totalPaid,
    totalRemaining: Math.max(0, totalPrincipal - totalPaid)
  };
}

// ========== Analytics ==========

export async function getLoanSummary() {
  const profile = await getLoanProfile();
  if (!profile) return null;

  await reconcileAdoptedLoanPlan();
  const baseline = await getScheduleRows('baseline');
  const active = await getScheduleRows('active');
  const payments = await getConfirmedPayments();
  const confirmedPeriods = payments
    .filter(p => !p.isPrepayment)
    .map(p => p.periodIndex);

  const baseSum = sumSchedule(baseline);
  const activeSum = sumSchedule(active);

  let paidPrincipal = 0;
  let paidInterest = 0;
  for (const p of payments) {
    if (p.isPrepayment) {
      paidPrincipal += p.prepayAmount || 0;
    } else {
      paidPrincipal += p.actualPrincipal || 0;
      paidInterest += p.actualInterest || 0;
    }
  }

  const nextPeriod = getNextUnpaidPeriod(active, confirmedPeriods);
  const paidThrough =
    confirmedPeriods.length > 0 ? Math.max(...confirmedPeriods) : 0;
  const remainingRows = active.filter(r => r.periodIndex > paidThrough);
  const remainSum = sumSchedule(remainingRows);

  const personal = await getPersonalLoansSummary();
  const planRemainingMonths = remainingRows.length;
  const planEndDate = active.length
    ? active[active.length - 1].dueDate
    : null;
  const baselineEndDate = baseline.length
    ? baseline[baseline.length - 1].dueDate
    : null;
  const adoptedPrepays = payments
    .filter(p => p.isPrepayment)
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  return {
    profile,
    baseline,
    active,
    baseSum,
    activeSum,
    paidPrincipal,
    paidInterest,
    nextPeriod,
    remainingPrincipal: remainSum.principal,
    remainingInterest: remainSum.interest,
    planRemainingMonths,
    planEndDate,
    baselineEndDate,
    adoptedPrepays,
    personal,
    totalLoan: (profile.gjjPrincipal || 0) + personal.totalPrincipal
  };
}

export async function updateRateAndRecalc(newRate) {
  const profile = await getLoanProfile();
  if (!profile) return;
  await updateLoanProfile({ annualRate: newRate });

  const payments = await getConfirmedPayments();
  const confirmedPeriods = payments
    .filter(p => !p.isPrepayment)
    .map(p => p.periodIndex);
  const paidThrough =
    confirmedPeriods.length > 0 ? Math.max(...confirmedPeriods) : 0;
  const fromPeriod = paidThrough + 1;

  const active = await getScheduleRows('active');
  const newRows = recalcFromPeriod(
    active,
    fromPeriod,
    newRate,
    profile.termMonths
  );
  await regenerateActiveSchedule(newRows);
}
