// 计算内核 2/3：ABC 三方案成本 + 敏感性 + 盈亏平衡 + 风险 + 报告理由
// 纯函数，确定性，可复算。不用随机数、不读系统时间。
import type {
  BreakEven, Change, DecisionInput, DecisionResult, Material, Order,
  PlanResult, RiskLevel, SensitivityItem
} from './types'
import { bottleneck, dailyCapacity, lineGrossDaily, lineYield, newDailyCapacity } from './capacity'
import { CALC_VERSION } from './version'

// 日期差（天，可为负）。解析 ISO 字符串，不读系统时钟。
function daysBetween(fromISO: string, toISO: string): number {
  const a = Date.parse(fromISO)
  const b = Date.parse(toISO)
  if (Number.isNaN(a) || Number.isNaN(b)) return 0
  return (b - a) / 86400000
}

// 旧料不可退净损失（按单价减残值；可退部分按原价回收，不构成损失）
function legacyScrapLoss(materials: Material[]): number {
  return materials
    .filter(m => m.isLegacy && !m.refundable)
    .reduce((acc, m) => acc + m.quantity * (m.unitCost - m.salvageValue), 0)
}

// 旧料总件数
function legacyQty(materials: Material[]): number {
  return materials.filter(m => m.isLegacy).reduce((acc, m) => acc + m.quantity, 0)
}

// 瓶颈工位每日工作小时（用于停线损失）
function bottleneckHoursPerDay(input: DecisionInput): number {
  const bn = bottleneck(input.pipeline)
  return bn ? bn.params.uptimeHoursPerDay : 0
}

// ===== A：立即停线 =====
function costA(input: DecisionInput): PlanResult {
  const { pipeline, materials, order, change, asOfDate } = input
  const gross = lineGrossDaily(pipeline)
  const newYield = 1 - change.newScrapRate
  const newCap = newDailyCapacity(pipeline, change.newScrapRate)

  // 停线天数 = 从今天到新版本可投产日
  const stopDays = Math.max(0, daysBetween(asOfDate, change.newVersionReadyDate))
  const hrs = bottleneckHoursPerDay(input)

  const scrap = legacyScrapLoss(materials)
  const stoppage = stopDays * hrs * change.hourlyStoppageLoss
  const restart = change.restartCost

  // 新版本做剩余订单
  const remaining = Math.max(0, order.quantity - order.completed)
  const newDays = newCap > 0 ? remaining / newCap : Infinity
  const finishDay = daysBetween(asOfDate, change.newVersionReadyDate) + newDays
  const dueOffset = daysBetween(asOfDate, order.dueDate)
  const daysLate = Math.max(0, finishDay - dueOffset)
  const penalty = daysLate * order.penaltyPerDay

  const total = scrap + stoppage + restart + penalty
  return {
    key: 'A', label: '立即停线', switchDay: 0, daysLate,
    cost: { legacyScrapLoss: scrap, stoppageLoss: stoppage, restartCost: restart, delayPenalty: penalty, qualityRiskCost: 0, total }
  }
}

// ===== B：用完旧料再切 =====
function costB(input: DecisionInput): PlanResult {
  const { pipeline, materials, order, change, asOfDate } = input
  const gross = lineGrossDaily(pipeline)
  const yld = lineYield(pipeline)
  const newCap = newDailyCapacity(pipeline, change.newScrapRate)
  const qty = legacyQty(materials)

  // 旧料消耗天数（毛产能消耗原料）
  const legacyDays = gross > 0 ? qty / gross : 0
  const legacyGood = qty * yld

  // 质量风险成本 = 用量 * 不良率 * 单件召回成本
  const quality = qty * change.newScrapRate * change.recallCostPerUnit
  // 旧料用完，剩余处理损失 = 0
  const scrap = 0
  const stoppage = 0
  const restart = change.restartCost

  // 剩余订单用新版本做
  const remaining = Math.max(0, order.quantity - order.completed - legacyGood)
  const newDays = newCap > 0 ? remaining / newCap : Infinity
  const finishDay = legacyDays + newDays
  const dueOffset = daysBetween(asOfDate, order.dueDate)
  const daysLate = Math.max(0, finishDay - dueOffset)
  const penalty = daysLate * order.penaltyPerDay

  const total = scrap + stoppage + restart + penalty + quality
  return {
    key: 'B', label: '用完旧料再切', switchDay: legacyDays, daysLate,
    cost: { legacyScrapLoss: scrap, stoppageLoss: stoppage, restartCost: restart, delayPenalty: penalty, qualityRiskCost: quality, total }
  }
}

// ===== C：第 N 天再切（B 的推广）=====
function costCAt(input: DecisionInput, N: number): PlanResult {
  const { pipeline, materials, order, change, asOfDate } = input
  const gross = lineGrossDaily(pipeline)
  const yld = lineYield(pipeline)
  const newCap = newDailyCapacity(pipeline, change.newScrapRate)
  const qty = legacyQty(materials)
  const hrs = bottleneckHoursPerDay(input)

  // 前 N 天消耗旧料
  const usedLegacy = Math.min(qty, N * gross)
  const legacyLeft = qty - usedLegacy
  const legacyGood = usedLegacy * yld

  // 剩余旧料处理损失（不可退部分）
  const legacyLeftLoss = materials
    .filter(m => m.isLegacy && !m.refundable)
    .reduce((acc, m) => {
      const ratio = qty > 0 ? legacyLeft / qty : 0
      return acc + m.quantity * ratio * (m.unitCost - m.salvageValue)
    }, 0)

  const quality = usedLegacy * change.newScrapRate * change.recallCostPerUnit

  // 第 N 天起停线等新版本
  const readyOffset = daysBetween(asOfDate, change.newVersionReadyDate)
  const stopDays = Math.max(0, readyOffset - N)
  const stoppage = stopDays * hrs * change.hourlyStoppageLoss
  const restart = change.restartCost

  // 新版本做剩余订单
  const remaining = Math.max(0, order.quantity - order.completed - legacyGood)
  const newDays = newCap > 0 ? remaining / newCap : Infinity
  const finishDay = N + stopDays + newDays
  const dueOffset = daysBetween(asOfDate, order.dueDate)
  const daysLate = Math.max(0, finishDay - dueOffset)
  const penalty = daysLate * order.penaltyPerDay

  const total = legacyLeftLoss + stoppage + restart + penalty + quality
  return {
    key: 'C', label: `第 ${N} 天再切`, switchDay: N, daysLate,
    cost: { legacyScrapLoss: legacyLeftLoss, stoppageLoss: stoppage, restartCost: restart, delayPenalty: penalty, qualityRiskCost: quality, total }
  }
}

// C：遍历 N（步长 0.5 天）取总成本最小
function costC(input: DecisionInput): PlanResult {
  const gross = lineGrossDaily(input.pipeline)
  const qty = legacyQty(input.materials)
  const legacyDays = gross > 0 ? qty / gross : 0
  const readyOffset = daysBetween(input.asOfDate, input.change.newVersionReadyDate)
  // 上限：超过 max(用完旧料, 新版本就绪) + 10 天足够
  const upper = Math.max(legacyDays, readyOffset, 0) + 10
  let best = costCAt(input, 0)
  for (let N = 0; N <= upper; N += 0.5) {
    const cur = costCAt(input, N)
    if (cur.cost.total < best.cost.total) best = cur
  }
  return { ...best, label: `第 ${best.switchDay} 天再切` }
}

// ===== 盈亏平衡：A 与 B 成本线随旧料件数求交 =====
function breakEven(input: DecisionInput): BreakEven {
  // 数值法：遍历旧料件数 q，找 costA(q)-costB(q) 变号点
  const baseQty = legacyQty(input.materials)
  const upper = Math.max(baseQty * 3, 10000)
  let prevDiff = NaN
  let threshold = NaN
  for (let q = 0; q <= upper; q += Math.max(1, Math.round(upper / 1000))) {
    const scaled = scaleLegacy(input, q)
    const diff = costA(scaled).cost.total - costB(scaled).cost.total
    if (!Number.isNaN(prevDiff) && prevDiff * diff < 0) {
      threshold = q
      break
    }
    prevDiff = diff
  }
  if (Number.isNaN(threshold)) {
    return { thresholdQuantity: -1, explanation: '在合理范围内 A 与 B 成本不相交，当前参数下某一方案始终更优。' }
  }
  const aAt = costA(scaleLegacy(input, threshold)).cost.total
  const bAt = costB(scaleLegacy(input, threshold)).cost.total
  const cheaperLow = aAt < bAt ? '立即停线' : '用完旧料'
  const cheaperHigh = aAt < bAt ? '用完旧料' : '立即停线'
  return {
    thresholdQuantity: Math.round(threshold),
    explanation: `旧料少于 ${Math.round(threshold)} 件时 ${cheaperLow} 更划算；多于 ${Math.round(threshold)} 件时 ${cheaperHigh} 更便宜。`
  }
}

// 按比例缩放旧料数量（用于盈亏平衡/敏感性扫描）
function scaleLegacy(input: DecisionInput, newQty: number): DecisionInput {
  const baseQty = legacyQty(input.materials)
  const ratio = baseQty > 0 ? newQty / baseQty : 0
  const materials = input.materials.map(m =>
    m.isLegacy ? { ...m, quantity: m.quantity * ratio } : m
  )
  return { ...input, materials }
}

// ===== 敏感性：八个关键参数各 ±20% =====
const SENS_PARAMS = [
  'legacyQty', 'unitCost', 'newScrapRate', 'recallCostPerUnit',
  'restartCost', 'hourlyStoppageLoss', 'penaltyPerDay', 'cycleSec'
] as const

function perturb(input: DecisionInput, param: string, factor: number): DecisionInput {
  const m = { ...input.change }
  const mats = input.materials.map(x => ({ ...x }))
  const nodes = input.pipeline.nodes.map(n => ({ ...n, params: { ...n.params } }))
  const pipeline = { ...input.pipeline, nodes }
  switch (param) {
    case 'legacyQty': mats.forEach(x => { if (x.isLegacy) x.quantity *= factor }); break
    case 'unitCost': mats.forEach(x => { if (x.isLegacy) x.unitCost *= factor }); break
    case 'newScrapRate': m.newScrapRate = Math.min(1, m.newScrapRate * factor); break
    case 'recallCostPerUnit': m.recallCostPerUnit *= factor; break
    case 'restartCost': m.restartCost *= factor; break
    case 'hourlyStoppageLoss': m.hourlyStoppageLoss *= factor; break
    case 'penaltyPerDay': break // 在 order 上
    case 'cycleSec': nodes.forEach(n => { n.params.cycleSec *= factor }); break
  }
  const order = param === 'penaltyPerDay'
    ? { ...input.order, penaltyPerDay: input.order.penaltyPerDay * factor }
    : input.order
  return { pipeline, materials: mats, order, change: m, asOfDate: input.asOfDate }
}

function sensitivity(input: DecisionInput, baseRec: string): SensitivityItem[] {
  return SENS_PARAMS.map(param => {
    const low = computePlans(perturb(input, param, 0.8))
    const high = computePlans(perturb(input, param, 1.2))
    const lowRec = pickRecommend(low).key
    const highRec = pickRecommend(high).key
    return {
      param,
      lowTotal: Math.min(...low.map(p => p.cost.total)),
      highTotal: Math.min(...high.map(p => p.cost.total)),
      recommendationFlips: lowRec !== baseRec || highRec !== baseRec
    }
  })
}

// ===== 推荐 =====
function computePlans(input: DecisionInput): PlanResult[] {
  return [costA(input), costB(input), costC(input)]
}

function pickRecommend(plans: PlanResult[]): PlanResult {
  return plans.reduce((min, p) => (p.cost.total < min.cost.total ? p : min))
}

// ===== 风险等级 =====
function riskLevel(input: DecisionInput, rec: PlanResult, next: PlanResult): { level: RiskLevel; sources: string[] } {
  const sources: string[] = []
  const total = rec.cost.total
  const qualityRatio = total > 0 ? rec.cost.qualityRiskCost / total : 0
  if (qualityRatio > 0.4) sources.push(`质量风险占比高（${(qualityRatio * 100).toFixed(0)}%）`)
  if (rec.daysLate > 0) sources.push(`延期 ${rec.daysLate.toFixed(1)} 天`)
  if (!input.order.mixAllowed) sources.push('新旧不可混发')
  const cap = dailyCapacity(input.pipeline)
  const need = input.order.quantity - input.order.completed
  if (cap <= 0) sources.push('产能为零')
  else if (need / cap > daysBetween(input.asOfDate, input.order.dueDate)) sources.push('产能不足以按期交付')

  const diff = next.cost.total - rec.cost.total
  const closeRatio = rec.cost.total > 0 ? diff / rec.cost.total : 0
  if (closeRatio < 0.05) sources.push('推荐与次优差距不足 5%')

  let level: RiskLevel = 'low'
  if (rec.daysLate > 0 || qualityRatio > 0.4) level = 'high'
  else if (sources.length >= 2 || closeRatio < 0.05) level = 'medium'
  return { level, sources }
}

// ===== 一句话理由（模板生成，不调 LLM）=====
function oneLineReason(rec: PlanResult, next: PlanResult, level: RiskLevel): string {
  const saving = next.cost.total - rec.cost.total
  const labelMap = { A: '立即停线', B: '用完旧料再切', C: `第 ${rec.switchDay} 天再切` } as const
  return `建议${labelMap[rec.key]}（方案${rec.key}），相比方案${next.key}预计节省 ${saving.toFixed(0)} 元，风险等级：${level === 'high' ? '高' : level === 'medium' ? '中' : '低'}。`
}

// ===== 参数快照编号（确定性哈希，不用随机）=====
function snapshotId(input: DecisionInput): string {
  const s = JSON.stringify({
    p: input.pipeline.nodes.map(n => [n.id, n.params.cycleSec, n.params.efficiency, n.params.yieldRate, n.params.bufferCapacity, n.params.uptimeHoursPerDay]),
    m: input.materials.map(m => [m.id, m.quantity, m.unitCost, m.isLegacy, m.refundable, m.salvageValue]),
    o: [input.order.quantity, input.order.completed, input.order.dueDate, input.order.penaltyPerDay, input.order.mixAllowed],
    c: [input.change.type, input.change.forcedImmediate, input.change.newVersionReadyDate, input.change.newScrapRate, input.change.recallCostPerUnit, input.change.restartCost, input.change.hourlyStoppageLoss],
    d: input.asOfDate
  })
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return 'snap-' + (h >>> 0).toString(16).padStart(8, '0')
}

// ===== 主入口 =====
export function computeDecision(input: DecisionInput): DecisionResult {
  // 硬约束：强制立即执行 → 直接判停线，不进入成本比较
  if (input.change.forcedImmediate) {
    const a = costA(input)
    const snap = snapshotId(input)
    return {
      plans: [a],
      recommended: 'A',
      savingVsNext: 0,
      breakEven: { thresholdQuantity: -1, explanation: '强制变更，硬约束直接判停线，不进入成本比较。' },
      sensitivity: [],
      riskLevel: 'high',
      riskSources: ['安全/法规/客户强制立即执行'],
      oneLineReason: '强制变更，硬约束直接判停线（方案A），不进入成本比较。',
      assumptions: collectAssumptions(input),
      calcVersion: CALC_VERSION,
      snapshotId: snap
    }
  }

  const plans = computePlans(input)
  const sorted = [...plans].sort((x, y) => x.cost.total - y.cost.total)
  const rec = sorted[0]
  const next = sorted[1]
  const be = breakEven(input)
  const sens = sensitivity(input, rec.key)
  const risk = riskLevel(input, rec, next)
  const reason = oneLineReason(rec, next, risk.level)

  return {
    plans,
    recommended: rec.key,
    savingVsNext: next.cost.total - rec.cost.total,
    breakEven: be,
    sensitivity: sens,
    riskLevel: risk.level,
    riskSources: risk.sources,
    oneLineReason: reason,
    assumptions: collectAssumptions(input),
    calcVersion: CALC_VERSION,
    snapshotId: snapshotId(input)
  }
}

// 假设清单：良率标记估算
function collectAssumptions(input: DecisionInput): string[] {
  const yld = lineYield(input.pipeline)
  const assumptions = [`本结论基于产线综合良率 ${(yld * 100).toFixed(1)}%，若低于 ${((yld * 0.97) * 100).toFixed(1)}% 结论可能翻转。`]
  const cap = dailyCapacity(input.pipeline)
  assumptions.push(`产线合格日产能估算 ${cap.toFixed(0)} 件/天。`)
  return assumptions
}

export { costA, costB, costC, costCAt }