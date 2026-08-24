// 公积金贷款等额本金计算（金额单位：分/cents）

/** 日期加 N 个月（保持日，月末溢出取月末） */
export function addMonths(dateStr, months) {
  const d = new Date(dateStr + 'T12:00:00');
  const day = d.getDate();
  d.setMonth(d.getMonth() + months);
  if (d.getDate() < day) {
    d.setDate(0);
  }
  return d.toISOString().slice(0, 10);
}

/**
 * 生成等额本金还款计划
 */
export function generateEqualPrincipalSchedule({
  principalCents,
  annualRate,
  termMonths,
  firstPaymentDate
}) {
  const r = annualRate / 12;
  const monthlyPrincipal = Math.round(principalCents / termMonths);
  const rows = [];
  let balance = principalCents;

  for (let k = 1; k <= termMonths; k++) {
    const openingBalance = balance;
    const plannedInterest = Math.round(openingBalance * r);
    const plannedPrincipal =
      k === termMonths ? openingBalance : monthlyPrincipal;
    const plannedPayment = plannedPrincipal + plannedInterest;
    balance = openingBalance - plannedPrincipal;

    rows.push({
      periodIndex: k,
      dueDate: addMonths(firstPaymentDate, k - 1),
      plannedPrincipal,
      plannedInterest,
      plannedPayment,
      openingBalance,
      closingBalance: Math.max(0, balance)
    });
  }

  return rows;
}

/** 汇总计划表本息 */
export function sumSchedule(rows) {
  let principal = 0;
  let interest = 0;
  for (const row of rows) {
    principal += row.plannedPrincipal;
    interest += row.plannedInterest;
  }
  return { principal, interest, total: principal + interest };
}

/** 从指定期次起用新利率重算 */
export function recalcFromPeriod(rows, fromPeriodIndex, annualRate, termMonths) {
  const kept = rows.filter(r => r.periodIndex < fromPeriodIndex);
  const balance =
    kept.length > 0
      ? kept[kept.length - 1].closingBalance
      : rows[0]?.openingBalance ?? 0;
  const startDate =
    kept.length > 0
      ? addMonths(kept[kept.length - 1].dueDate, 1)
      : rows[0]?.dueDate;
  const remaining = termMonths - fromPeriodIndex + 1;
  const tail = generateEqualPrincipalSchedule({
    principalCents: balance,
    annualRate,
    termMonths: remaining,
    firstPaymentDate: startDate
  }).map((row, i) => ({
    ...row,
    periodIndex: fromPeriodIndex + i
  }));
  return kept.length > 0 ? [...kept, ...tail] : tail;
}

/** 根据日期找最近期次 */
export function findPeriodIndexForDate(rows, dateStr) {
  let idx = 0;
  for (const row of rows) {
    if (row.dueDate <= dateStr) idx = row.periodIndex;
    else break;
  }
  return idx;
}

/**
 * 确定提前还款挂靠期次（日期期次 vs 已还/已记提前还 取较大）
 */
export function resolvePrepayPeriodIndex(rows, prepayDate, paymentRecords = []) {
  const datePeriod = findPeriodIndexForDate(rows, prepayDate);
  if (datePeriod < 1) {
    return { error: '日期需在首期还款日之后' };
  }

  let maxFromPayments = 0;
  for (const p of paymentRecords) {
    if (p.periodIndex > maxFromPayments) {
      maxFromPayments = p.periodIndex;
    }
  }

  const periodIndex = Math.max(datePeriod, maxFromPayments);
  const anchorRow = rows.find(r => r.periodIndex === periodIndex);
  if (!anchorRow) {
    return { error: '当前计划中找不到对应期次' };
  }

  return { periodIndex, datePeriod, maxFromPayments, anchorRow };
}

/** 提前还款后的上下文（基于当前 active 计划） */
export function getPrepayContext(
  rows,
  periodIndex,
  prepayAmountCents,
  opts = {}
) {
  const anchor = rows.find(r => r.periodIndex === periodIndex);
  if (!anchor) return null;

  const kept = rows.filter(r => r.periodIndex <= periodIndex);
  const remainingMonths = rows.filter(r => r.periodIndex > periodIndex).length;

  let baseBalance = anchor.closingBalance;
  // 有提前还记录但计划未缩期：说明未采纳，需从余额再扣历史提前还
  if (
    opts.unappliedPrepayCents > 0 &&
    opts.activeLen >= opts.baselineLen
  ) {
    baseBalance = Math.max(0, baseBalance - opts.unappliedPrepayCents);
  }

  const balanceAfter = Math.max(0, baseBalance - prepayAmountCents);

  return {
    keptRows: kept,
    balanceAfter,
    periodIndex,
    anchorRow: anchor,
    lastDueDate: anchor.dueDate,
    remainingMonths,
    planEndDate: rows.length ? rows[rows.length - 1].dueDate : null,
    startPeriodIndex: periodIndex + 1,
    firstPaymentDate: addMonths(anchor.dueDate, 1)
  };
}

/** 合同初始月还本金 */
export function getContractMonthlyPrincipal(termMonths, principalCents) {
  return Math.round(principalCents / termMonths);
}

/**
 * 缩短年限时保持的月还本金：用当前计划下一期（兼容已减月供，避免回升到合同高额）
 */
export function getMonthlyPrincipalForShorten(
  rows,
  periodIndex,
  termMonths,
  principalCents
) {
  const next = rows.find(r => r.periodIndex === periodIndex + 1);
  if (next?.plannedPrincipal > 0) {
    return Math.round(next.plannedPrincipal);
  }
  const tail = rows.filter(r => r.periodIndex > periodIndex);
  if (tail.length && tail[0].plannedPrincipal > 0) {
    return Math.round(tail[0].plannedPrincipal);
  }
  return getContractMonthlyPrincipal(termMonths, principalCents);
}

/** 写回锚定期期末余额（多次提前还必须累加生效） */
function patchAnchorClosingBalance(rows, periodIndex, balanceAfter) {
  const idx = rows.findIndex(r => r.periodIndex === periodIndex);
  if (idx >= 0) {
    rows[idx] = { ...rows[idx], closingBalance: balanceAfter };
  }
  return rows;
}

export function getNextScheduledPayment(rows, periodIndex) {
  const next = rows.find(r => r.periodIndex === periodIndex + 1);
  if (!next) return null;
  return {
    periodIndex: next.periodIndex,
    dueDate: next.dueDate,
    plannedPayment: next.plannedPayment,
    plannedPrincipal: next.plannedPrincipal,
    plannedInterest: next.plannedInterest
  };
}

function appendScheduleTailFixedPrincipal(
  ctx,
  balanceAfter,
  remainingMonths,
  monthlyPrincipalCents,
  annualRate
) {
  const r = annualRate / 12;
  const newRows = [...ctx.keptRows];
  let balance = balanceAfter;
  let k = ctx.startPeriodIndex;
  let dueDate = ctx.firstPaymentDate;

  for (let i = 0; i < remainingMonths && balance > 0; i++) {
    const openingBalance = balance;
    const plannedPrincipal = Math.min(
      Math.round(monthlyPrincipalCents),
      openingBalance
    );
    const plannedInterest = Math.round(openingBalance * r);
    const plannedPayment = plannedPrincipal + plannedInterest;
    balance = openingBalance - plannedPrincipal;

    newRows.push({
      periodIndex: k,
      dueDate,
      plannedPrincipal,
      plannedInterest,
      plannedPayment,
      openingBalance,
      closingBalance: Math.max(0, balance)
    });
    k++;
    dueDate = addMonths(dueDate, 1);
  }
  return newRows;
}

function appendScheduleTailReducedPayment(
  ctx,
  balanceAfter,
  remainingMonths,
  annualRate
) {
  const tail = generateEqualPrincipalSchedule({
    principalCents: balanceAfter,
    annualRate,
    termMonths: remainingMonths,
    firstPaymentDate: ctx.firstPaymentDate
  }).map((row, i) => ({
    ...row,
    periodIndex: ctx.startPeriodIndex + i
  }));
  return [...ctx.keptRows, ...tail];
}

function summarizeTail(rows, periodIndex) {
  const tail = rows.filter(r => r.periodIndex > periodIndex);
  const sum = sumSchedule(tail);
  const first = tail[0];
  const n = tail.length;
  const totalRemain = sum.principal + sum.interest;
  return {
    tailRows: tail,
    firstPayment: first?.plannedPayment ?? 0,
    newEndDate: n ? tail[n - 1].dueDate : null,
    remainingPrincipal: sum.principal,
    remainingInterest: sum.interest,
    remainingMonths: n,
    totalRemainingPayment: totalRemain,
    avgRemainingPayment: n > 0 ? Math.round(totalRemain / n) : 0
  };
}

/**
 * 调整剩余期限：提前还后余额按「目标剩余年限」等额本金重算
 * 例：8 月提前还后调整为 20 年，从下一还款日生成 240 期；确认首期后剩 239 期
 */
export function simulateShortenToYears(
  rows,
  periodIndex,
  prepayAmountCents,
  remainingYears,
  annualRate,
  prepayOpts = {}
) {
  const ctx = getPrepayContext(
    rows,
    periodIndex,
    prepayAmountCents,
    prepayOpts
  );
  if (!ctx) return { error: '期次无效' };
  if (ctx.balanceAfter <= 0) return { error: '提前还款后余额为 0' };

  const newRemaining = Math.round(remainingYears) * 12;
  if (newRemaining < 1 || newRemaining >= ctx.remainingMonths) {
    return {
      error: `调整后期限需少于当前剩余 ${ctx.remainingMonths} 期`
    };
  }
  const monthsShortened = ctx.remainingMonths - newRemaining;

  const currentNext = getNextScheduledPayment(rows, periodIndex);

  let newRows = appendScheduleTailReducedPayment(
    ctx,
    ctx.balanceAfter,
    newRemaining,
    annualRate
  );
  newRows = patchAnchorClosingBalance(newRows, periodIndex, ctx.balanceAfter);
  const tail = summarizeTail(newRows, periodIndex);
  const firstRow = tail.tailRows[0];

  return {
    rows: newRows,
    summary: {
      adjustMode: 'shorten_term',
      currentMonthlyPayment: currentNext?.plannedPayment ?? 0,
      currentDueDate: currentNext?.dueDate,
      newMonthlyPayment: tail.firstPayment,
      newMonthlyPrincipal: firstRow?.plannedPrincipal ?? 0,
      balanceAfter: ctx.balanceAfter,
      oldEndDate: ctx.planEndDate,
      oldRemainingMonths: ctx.remainingMonths,
      monthsShortened,
      remainingYears: Math.round(remainingYears),
      newEndDate: tail.newEndDate,
      remainingPrincipal: tail.remainingPrincipal,
      remainingInterest: tail.remainingInterest,
      newRemainingMonths: newRemaining
    }
  };
}

export function simulateReducePayment(
  rows,
  periodIndex,
  prepayAmountCents,
  annualRate,
  termMonths,
  prepayOpts = {}
) {
  const ctx = getPrepayContext(
    rows,
    periodIndex,
    prepayAmountCents,
    prepayOpts
  );
  if (!ctx) return { error: '期次无效' };
  if (ctx.balanceAfter <= 0) return { error: '提前还款后余额为 0' };

  const currentNext = getNextScheduledPayment(rows, periodIndex);

  let newRows = appendScheduleTailReducedPayment(
    ctx,
    ctx.balanceAfter,
    ctx.remainingMonths,
    annualRate
  );
  newRows = patchAnchorClosingBalance(newRows, periodIndex, ctx.balanceAfter);
  const tail = summarizeTail(newRows, periodIndex);

  return {
    rows: newRows,
    summary: {
      adjustMode: 'reduce_payment',
      currentMonthlyPayment: currentNext?.plannedPayment ?? 0,
      currentDueDate: currentNext?.dueDate,
      newMonthlyPayment: tail.firstPayment,
      oldRemainingMonths: ctx.remainingMonths,
      newEndDate: tail.newEndDate,
      remainingPrincipal: tail.remainingPrincipal,
      remainingInterest: tail.remainingInterest,
      balanceAfter: ctx.balanceAfter
    }
  };
}

export function applyPrepayment(
  rows,
  periodIndex,
  prepayAmountCents,
  mode,
  annualRate,
  termMonths,
  options = {}
) {
  const principalCents =
    options.principalCents ?? rows[0]?.openingBalance ?? 0;

  if (mode === 'shorten_term') {
    const legacyShortenYears = Number(options.shortenYears) || 0;
    const remainingYears =
      Number(options.remainingYears) ||
      (legacyShortenYears > 0
        ? Math.max(1, Math.round(termMonths / 12) - legacyShortenYears)
        : 0);
    if (remainingYears > 0) {
      const result = simulateShortenToYears(
        rows,
        periodIndex,
        prepayAmountCents,
        remainingYears,
        annualRate
      );
      return result.error ? rows : result.rows;
    }
    const ctx = getPrepayContext(rows, periodIndex, prepayAmountCents);
    if (!ctx || ctx.balanceAfter <= 0) return rows;
    const monthlyP = getMonthlyPrincipalForShorten(
      rows,
      periodIndex,
      termMonths,
      principalCents
    );
    const newRemaining = Math.ceil(ctx.balanceAfter / monthlyP);
    let newRows = appendScheduleTailFixedPrincipal(
      ctx,
      ctx.balanceAfter,
      newRemaining,
      monthlyP,
      annualRate
    );
    return patchAnchorClosingBalance(
      newRows,
      periodIndex,
      ctx.balanceAfter
    );
  }

  if (mode === 'reduce_payment') {
    const result = simulateReducePayment(
      rows,
      periodIndex,
      prepayAmountCents,
      annualRate,
      termMonths
    );
    return result.error ? rows : result.rows;
  }

  return rows;
}

export function compareSchedules(baselineRows, newRows) {
  const base = sumSchedule(baselineRows);
  const neu = sumSchedule(newRows);
  return {
    savedInterest: base.interest - neu.interest,
    savedTotal: base.total - neu.total,
    newEndDate: newRows.length ? newRows[newRows.length - 1].dueDate : null,
    newTermMonths: newRows.length
  };
}

export function getNextUnpaidPeriod(rows, confirmedPeriods) {
  const set = new Set(confirmedPeriods);
  for (const row of rows) {
    if (!set.has(row.periodIndex)) return row;
  }
  return null;
}

/** @deprecated */
export function simulatePrepayment(
  rows,
  periodIndex,
  prepayAmountCents,
  mode,
  annualRate,
  termMonths,
  options = {}
) {
  return applyPrepayment(
    rows,
    periodIndex,
    prepayAmountCents,
    mode,
    annualRate,
    termMonths,
    options
  );
}

export function applyPlannedPrepays(rows, plannedList, annualRate, termMonths) {
  let current = rows;
  const sorted = [...plannedList]
    .filter(p => p.includedInForecast)
    .sort((a, b) => a.plannedDate.localeCompare(b.plannedDate));

  for (const plan of sorted) {
    const periodIndex = findPeriodIndexForDate(current, plan.plannedDate);
    if (periodIndex < 1) continue;
    current = applyPrepayment(
      current,
      periodIndex,
      plan.amount,
      plan.preferredMode || 'shorten_term',
      annualRate,
      termMonths
    );
  }
  return current;
}
