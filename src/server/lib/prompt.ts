// 服务端组装 AI 提示词：只把报告里真实存在的数字喂给模型，并要求它不许编。
import type { DecisionInput, DecisionResult } from '../../core/types'
import { bottleneck, dailyCapacity } from '../../core/capacity'

const int = (n: number): string =>
  Number.isFinite(n) ? Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') : '—'

const dec = (n: number, digits = 1): string => (Number.isFinite(n) ? n.toFixed(digits) : '—')

const RISK_LABEL = { high: '高', medium: '中', low: '低' } as const

const PARAM_LABEL: Record<string, string> = {
  legacyQty: '旧料数量',
  unitCost: '旧料单价',
  newScrapRate: '新版本不良率',
  recallCostPerUnit: '单件召回成本',
  restartCost: '重启成本',
  hourlyStoppageLoss: '停线每小时损失',
  penaltyPerDay: '延期罚款（每天）',
  cycleSec: '工位节拍',
}

export function buildReportPrompt(input: DecisionInput, result: DecisionResult): string {
  const cap = dailyCapacity(input.pipeline)
  const bn = bottleneck(input.pipeline)
  const rec = result.plans.find((p) => p.key === result.recommended)
  const legacy = input.materials.filter((m) => m.isLegacy).reduce((a, m) => a + m.quantity, 0)

  const plans = result.plans
    .map(
      (p) =>
        `${p.key}. ${p.label}：总成本 ${int(p.cost.total)} 元；切换发生在第 ${dec(p.switchDay)} 天；拖期 ${dec(p.daysLate)} 天`,
    )
    .join('\n')

  const costs = result.plans
    .map(
      (p) =>
        `${p.key}：旧料报废净损失 ${int(p.cost.legacyScrapLoss)}，停线损失 ${int(p.cost.stoppageLoss)}，重启 ${int(p.cost.restartCost)}，延期罚款 ${int(p.cost.delayPenalty)}，质量风险 ${int(p.cost.qualityRiskCost)}`,
    )
    .join('\n')

  const sensitivity = result.sensitivity
    .map(
      (s) =>
        `${PARAM_LABEL[s.param] ?? s.param}：-20% 总成本 ${int(s.lowTotal)}，+20% 总成本 ${int(s.highTotal)}，${s.recommendationFlips ? '结论会翻转' : '结论稳定'}`,
    )
    .join('\n')

  return `你是工厂产线变更决策报告的分析助手。只根据下面这份报告的数据回答，引用具体数字和方案编号；数据里没有的不要编，算不出的直接说需要补哪个参数；用简洁中文，分点回答，必要时给可执行建议。金额单位为元。

【报告快照】${result.snapshotId}，计算版本 ${result.calcVersion}，基准日 ${input.asOfDate}，新版本可投产 ${input.change.newVersionReadyDate}，订单交期 ${input.order.dueDate}
【推荐】${rec ? rec.label : '—'}；一句话理由：${result.oneLineReason}；相比次优方案节省 ${int(result.savingVsNext)} 元；风险等级：${RISK_LABEL[result.riskLevel]}
【方案】
${plans}
【成本明细】
${costs}
【盈亏平衡】${result.breakEven.explanation}
【敏感性】
${sensitivity || '（本次未做敏感性分析）'}
【风险来源】${result.riskSources.length ? result.riskSources.join('；') : '无'}
【假设】${result.assumptions.join('；')}
【产线】${input.pipeline.name}，${input.pipeline.nodes.length} 道工序，合格日产能 ${int(cap)} 件/天，瓶颈 ${bn?.appearance.name ?? '—'}
【旧料】${int(legacy)} 件；【订单】${int(input.order.quantity)} 件，已完成 ${int(input.order.completed)} 件`
}