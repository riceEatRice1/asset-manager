# 还贷模块设计规格

**日期：** 2026-05-22  
**状态：** 已评审（对话 brainstorm 确认）  
**项目：** 资产管家 PWA

---

## 1. 背景与目标

在底部 Tab 新增「还贷」模块，帮助用户管理住房公积金贷款（等额本金、30 年）的还款计划、实际还款、提前还款模拟，以及个人借贷的轻量记账。核心诉求：

- 看清原计划本息、已还、剩余
- 每月对照计划与实际
- 提前还款时对比「缩短年限」与「减月供」
- 设定还款目标并跟踪进度
- 规划未来可能的提前还贷，与 baseline 对比省息与结清日

---

## 2. 需求决策记录

| 维度 | 决策 |
|------|------|
| 公积金 | 等额本金、360 期、默认年利率 2.6%（设置可改）、按首次还款日起算 |
| 个人借贷 | 仅记录：借贷总额、已还、剩余（不参与摊还） |
| 金额录入 | 公积金本金、个人借贷本金分开填，界面显示合计 |
| 还款状态 | 尚未开始，从第 1 期生成完整计划 |
| 起算日 | 首次还款日（含每月还款日，如 15 号） |
| 每月记账 | 平时轻确认（按计划或微调）；提前还单独记并重算 |
| 提前还模拟 | 缩短年限 / 减月供二选一；方案可存，采纳后才更新主计划 |
| 规划 | 还款目标（结清日、累计提前还金额）+ 未来计划性提前还预测 |
| 利率 | 默认 2.6%，设置可改；从当前未还期起重算 active，baseline 不变 |

---

## 3. 架构方案

**选用：方案 2 — 计算内核 + 多子页**

- `js/loan/calculator.js`：等额本金生成、提前还重算、预测引擎
- `js/views/loan.js`：还贷 Tab 总览
- 子路由（非 Tab，隐藏底栏）：`loan/schedule`、`loan/prepay`、`loan/goals`、`loan/settings` 等
- 与现有 `account-detail` 导航模式一致

**不采用：** 单页大而全（难维护）；纯方案时间线驱动（首版过重）。

---

## 4. 信息架构

```
底部 Tab「还贷」 (#/loan)
├── 总览：合计 / 公积金 / 个人
├── 公积金 KPI：剩余本金、下期月供、已还本息、剩余利息
├── 个人：借贷 / 已还 / 剩余（可编辑）
├── 目标进度条
└── 入口
    ├── 还款计划表 (loan/schedule)
    ├── 记提前还 (loan/prepay/new)
    ├── 计划性提前还 (loan/planned)
    ├── 目标设置 (loan/goals)
    └── 贷款设置 (loan/settings)
```

**路由变更：**

- `TAB_ROUTES` 增加 `loan`
- `index.html` 底栏第 3 个 Tab
- `js/app.js` 注册 `loan` 及相关子路由

---

## 5. 数据模型（Dexie `version(2)`）

### 5.1 `loanProfile`（单条记录）

| 字段 | 类型 | 说明 |
|------|------|------|
| id | number | 固定为 1 或 `++id` 仅一条 |
| gjjPrincipal | number | 公积金本金 |
| personalPrincipal | number | 个人借贷本金 |
| personalPaid | number | 个人已还（剩余 = principal - paid） |
| firstPaymentDate | string | ISO 日期，首次还款日 |
| annualRate | number | 默认 0.026 |
| termMonths | number | 默认 360 |
| repaymentMethod | string | `'equal_principal'` |
| createdAt / updatedAt | number | 时间戳 |

### 5.2 `loanSchedule`

缓存摊还行，可按 profile 重建。

| 字段 | 说明 |
|------|------|
| scheduleType | `'baseline'` \| `'active'` |
| periodIndex | 1..N |
| dueDate | 应还日期 |
| plannedPrincipal | 计划本金 |
| plannedInterest | 计划利息 |
| plannedPayment | 计划月供 |
| openingBalance | 期初余额 |
| closingBalance | 期末余额 |

索引：`[scheduleType+periodIndex]`

### 5.3 `loanPayments`

| 字段 | 说明 |
|------|------|
| periodIndex | 关联期次 |
| date | 实际还款日 |
| actualPrincipal | 实际本金 |
| actualInterest | 实际利息 |
| isPrepayment | 是否提前还 |
| prepayAmount | 提前还金额（本金） |
| status | `'planned'` \| `'confirmed'` |
| note | 备注 |

### 5.4 `loanScenarios`（未采纳模拟）

| 字段 | 说明 |
|------|------|
| name | 方案名 |
| prepayDate / prepayAmount | 模拟输入 |
| adjustMode | `'shorten_term'` \| `'reduce_payment'` |
| snapshot | 省息、新结束日、新月供等 JSON |

### 5.5 `loanGoals`

| 字段 | 说明 |
|------|------|
| type | `'payoff_by_date'` \| `'cumulative_prepay'` |
| targetValue | 日期或金额 |
| deadline | 可选 |

### 5.6 `loanPlannedPrepays`

| 字段 | 说明 |
|------|------|
| plannedDate | 计划日期 |
| amount | 计划金额 |
| preferredMode | 倾向调整方式 |
| includedInForecast | 是否纳入预测对比 |

### 5.7 计划语义

- **baseline：** 最初 30 年计划，永不因采纳而改变（对比用）
- **active：** 当前生效计划（含已采纳的提前还与利率变更后的重算）
- **forecast：** 运行时计算 = active 轨迹 + 勾选中的 `loanPlannedPrepays`，不落库全表

---

## 6. 计算规则

### 6.1 等额本金（标准期）

- 月利率 `r = annualRate / 12`
- 每期本金 `P = gjjPrincipal / termMonths`（固定）
- 第 k 期：利息 = 期初余额 × r；月供 = P + 利息；期末 = 期初 − P

### 6.2 提前还款（采纳进 active）

1. 在对应期次将余额减去 `prepayAmount`（首版默认全部计入本金）
2. **缩短年限 (`shorten_term`)：** 保持 P 不变，剩余期数 = `ceil(余额 / P)`，后续期次压缩
3. **减月供 (`reduce_payment`)：** 剩余期数 = `termMonths - k`，新 `P' = 余额 / 剩余期数`，后续按 P' 计

### 6.3 计划性提前还（预测）

在虚拟时间轴上插入扣款，按 `preferredMode` 分支，仅影响 forecast 输出，不写 active。

### 6.4 利率变更

从「当前未还第一期」的 active 余额起，用新 `annualRate` 重算后续；不修改 baseline。

### 6.5 总览指标

| 指标 | 来源 |
|------|------|
| 原计划本息合计 | baseline 全表 sum(principal)+sum(interest) |
| 已还本金/利息 | 已确认 payments + 已确认期次 |
| 剩余本金/利息 | active 从当前期 sum |
| 预测（含计划提前还） | forecast 引擎 |

---

## 7. 用户流程

### 7.1 首次设置向导

收集：公积金本金、个人借贷、首次还款日 → 生成 baseline 与 active（初始相同）。

### 7.2 每月还款

- 计划表展示当期计划值
- 一键「本期已按计划还」→ `status: confirmed`，金额=计划值
- 可选修改实际本金/利息

### 7.3 提前还款

1. 录入日期 + 金额
2. 分别模拟 shorten_term / reduce_payment
3. 保存为 `loanScenarios`
4. 用户「采纳」→ 合并进 active，重生成 schedule，写入 `loanPayments`

### 7.4 目标

- `payoff_by_date`：对比 active/forecast 结束日与目标
- `cumulative_prepay`：对比目标金额与（已发生 + 计划）提前还累计

### 7.5 个人借贷

总览卡片手改 `personalPaid` 或三字段表单，剩余自动计算。

---

## 8. UI 约定

- 沿用现有卡片、列表、`modal-overlay` 表单风格
- 计划表支持按年折叠、当期高亮
- 图表（可选首版）：baseline vs active 剩余本金曲线（Chart.js 已有依赖）

---

## 9. 首版范围外（YAGNI）

- 个人贷款摊还、LPR 分段利率
- 多笔贷款档案
- 与资产账户自动扣款联动
- 银行罚息/违约金精确规则
- PDF 导出

---

## 10. 文件清单（实现参考）

| 路径 | 职责 |
|------|------|
| `js/loan/calculator.js` | 摊还与模拟纯函数 |
| `js/loan/db-loan.js` | Dexie v2 表与 CRUD |
| `js/views/loan.js` | Tab 总览 |
| `js/views/loan-schedule.js` | 还款计划表 |
| `js/views/loan-prepay.js` | 提前还与方案 |
| `js/views/loan-goals.js` | 目标与计划性提前还 |
| `js/views/loan-settings.js` | 贷款参数、利率 |
| `js/router.js` | TAB_ROUTES、parseRoute 扩展 |
| `js/app.js` | 路由注册 |
| `index.html` | 第 3 Tab |
| `css/style.css` | 还贷相关样式 |

---

## 11. 测试要点

- 等额本金：第 1 期、第 360 期、中间期本金/利息之和 ≈ 本金 + 总利息
- 提前还：缩短年限后期数减少；减月供后 P 下降、期数不变
- 采纳方案前后 active 与 baseline 分离
- 利率变更仅影响 active 后续期
- 个人剩余 = principal - paid

---

## 12. 开放问题（实现时可默认）

- 提前还「金额」首版全部视为还本金；违约金字段二期再加
- 场景对比是否并排展示两种 mode：首版在模拟页分 tab 展示即可
