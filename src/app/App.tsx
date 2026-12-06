import { useEffect, useMemo, useRef, useState } from 'react'
import type { DecisionInput } from '../core/types'
import { sampleInput } from './lib/sampleData'
import { lineMetrics } from './lib/metrics'
import { fmtDateShort, fmtInt, fmtPct } from './lib/format'
import { BuildPage } from './pages/BuildPage'
import { DecisionPage } from './pages/DecisionPage'
import { ReportPage } from './pages/ReportPage'
import { Icon } from './components/Icons'
import SnapshotPanel from './components/SnapshotPanel'

type Page = 'initiate' | 'build' | 'compare' | 'report'
type LineVersion = { id: number; label: string; input: DecisionInput }

// 存到服务器的完整方案：产线参数 + 对照基准 + 版本历史
type SnapshotPayload = {
  v: 1
  input: DecisionInput
  compareBase: DecisionInput
  lineVersions: LineVersion[]
  initiated: boolean
}

// 退出时如果还没有方案名，就自动存到这个名字
const AUTO_NAME = '自动保存'

const PAGES: { key: Page; label: string }[] = [
  { key: 'initiate', label: '发起产线和变更' },
  { key: 'build', label: '仿真台' },
  { key: 'compare', label: '变更对比' },
  { key: 'report', label: '决策报告' },
]

// 对照基准必须是独立快照，后续参数更新不能改到它
function cloneInput(value: DecisionInput): DecisionInput {
  return JSON.parse(JSON.stringify(value)) as DecisionInput
}

// 初始没有产线：保留示例参数，工位清空，等第一次提交再生成
function emptyInput(): DecisionInput {
  const base = cloneInput(sampleInput)
  return { ...base, pipeline: { ...base.pipeline, nodes: [] } }
}

export function App() {
  const [input, setInput] = useState<DecisionInput>(emptyInput)
  const [compareBase, setCompareBase] = useState<DecisionInput>(() => emptyInput())
  const [lineVersions, setLineVersions] = useState<LineVersion[]>([])
  const [initiated, setInitiated] = useState(false)
  const [page, setPage] = useState<Page>('initiate')
  const [decisionDirty, setDecisionDirty] = useState(false)
  // 每载入一次方案加 1，用作 key 让页面重新挂载，避免残留旧的仿真/草稿状态
  const [loadKey, setLoadKey] = useState(0)
  // 当前方案名，以及"上次保存/载入时"的内容指纹，用来判断有没有未保存修改
  const [currentName, setCurrentName] = useState<string | null>(null)
  const [savedSig, setSavedSig] = useState<string | null>(null)

  const update = (patch: Partial<DecisionInput>) => {
    setInput(prev => ({ ...prev, ...patch }))
    setInitiated(true)
  }

  const goPage = (next: Page) => {
    if (next === page) return
    if (page === 'initiate' && decisionDirty && !window.confirm('发起页有未保存的变更参数，离开会丢失。继续？')) return
    setPage(next)
  }

  // 每次发起/保存参数有变化时追加一条完整版本快照
  const appendVersion = (next: DecisionInput) => {
    setLineVersions(prev => {
      const last = prev[prev.length - 1]
      if (last && JSON.stringify(last.input) === JSON.stringify(next)) return prev
      return [...prev, {
        id: prev.length + 1,
        label: prev.length === 0 ? '原始产线' : `版本 ${prev.length + 1}`,
        input: JSON.parse(JSON.stringify(next)) as DecisionInput,
      }]
    })
  }

  const saveAndBuild = (next: DecisionInput) => {
    if (next.pipeline.nodes.length === 0) return
    if (!initiated) setCompareBase(cloneInput(next))
    appendVersion(next)
    setInput(next)
    setInitiated(true)
    setDecisionDirty(false)
    setPage('build')
  }

  const saveDraft = (next: DecisionInput) => {
    if (next.pipeline.nodes.length === 0) return
    if (!initiated) setCompareBase(cloneInput(next))
    appendVersion(next)
    setInput(next)
    setInitiated(true)
    setDecisionDirty(false)
  }

  const clearAllSettings = () => {
    if (!window.confirm('清除所有设置会恢复到初始空白状态：产线、参数、版本历史、对照基准和 AI 接入配置都会重置。继续？')) return
    setInput(emptyInput())
    setCompareBase(emptyInput())
    setLineVersions([])
    setInitiated(false)
    setDecisionDirty(false)
    setCurrentName(null)
    setSavedSig(null)
    setPage('initiate')
    try { localStorage.removeItem('report-ai-config') } catch { /* 本地存储不可用时忽略 */ }
  }

  // ---- 服务器方案：保存 / 载入 / 未保存判断 ----

  const hasLine = initiated && input.pipeline.nodes.length > 0

  // 当前内容的指纹（字段顺序和 buildPayload 保持一致）
  const currentSig = useMemo(
    () => JSON.stringify({ v: 1, input, compareBase, lineVersions, initiated }),
    [input, compareBase, lineVersions, initiated],
  )
  const dirty = hasLine && currentSig !== savedSig

  const buildPayload = (): SnapshotPayload => ({
    v: 1,
    input: cloneInput(input),
    compareBase: cloneInput(compareBase),
    lineVersions: JSON.parse(JSON.stringify(lineVersions)) as LineVersion[],
    initiated,
  })

  // 交给保存按钮用：没有产线时抛出说明
  const getSnapshotPayload = (): SnapshotPayload => {
    if (!hasLine) throw new Error('还没有产线，请先在「发起产线和变更」里确认保存')
    return buildPayload()
  }

  // 保存成功后：记下方案名和"已保存"的指纹
  const handleSaved = (name: string, payload: unknown) => {
    setCurrentName(name)
    setSavedSig(JSON.stringify(payload))
  }

  // 把取回的数据放回各个状态
  const loadSnapshotPayload = (payload: unknown, name: string) => {
    const p = payload as Partial<SnapshotPayload> | null
    if (!p || p.v !== 1 || !p.input || !p.input.pipeline || !Array.isArray(p.input.pipeline.nodes)) {
      window.alert('这条方案的格式无法识别，无法载入')
      return
    }
    if ((dirty || decisionDirty) &&
        !window.confirm('载入会替换当前的产线、版本历史和对照基准，未保存的内容会丢失。继续？')) return

    const loaded = cloneInput(p.input)
    setInput(loaded)
    setCompareBase(p.compareBase ? cloneInput(p.compareBase) : cloneInput(loaded))
    setLineVersions(Array.isArray(p.lineVersions) ? p.lineVersions : [])
    setInitiated(Boolean(p.initiated) && loaded.pipeline.nodes.length > 0)
    setDecisionDirty(false)
    setCurrentName(name)
    setLoadKey(k => k + 1)
    setPage(loaded.pipeline.nodes.length > 0 ? 'build' : 'initiate')
  }

  // 载入完成、状态落定后，把当前内容记为"已保存"
  useEffect(() => {
    if (loadKey > 0) setSavedSig(currentSig)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey])

  // ---- 退出前：有未保存修改就自动保存，并触发浏览器自带的离开提示 ----
  const latest = useRef({ dirty, decisionDirty, currentName, build: buildPayload })
  latest.current = { dirty, decisionDirty, currentName, build: buildPayload }

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const s = latest.current
      if (!s.dirty && !s.decisionDirty) return
      if (s.dirty) {
        try {
          // keepalive：页面关闭后请求也会继续发出（内容超过 64KB 时会失败，直接放弃）
          void fetch('/api/snapshot', {
            method: 'POST',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: s.currentName ?? AUTO_NAME, input: s.build(), result: null }),
          }).catch(() => { /* 忽略 */ })
        } catch { /* 忽略 */ }
      }
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  const metrics = useMemo(() => lineMetrics(input.pipeline), [input.pipeline])
  const legacyQty = input.materials.filter(m => m.isLegacy).reduce((a, m) => a + m.quantity, 0)

  const decisionPills = [
    { label: '旧料', value: `${fmtInt(legacyQty)} 件` },
    { label: '订单', value: `${fmtInt(input.order.quantity)} 件` },
    { label: '交期', value: fmtDateShort(input.order.dueDate) },
  ]
  const reportPills = [
    { label: '产线', value: input.pipeline.name },
    { label: '工序', value: `${input.pipeline.nodes.length} 道` },
    { label: '基准日', value: fmtDateShort(input.asOfDate) },
  ]
  const notStarted = !initiated
  const pills = page === 'build'
    ? notStarted
      ? [{ label: '状态', value: '未发起产线' }]
      : [
          { label: '工位', value: String(input.pipeline.nodes.length) },
          { label: '效率', value: input.pipeline.nodes.length ? fmtPct(metrics.oee) : '—' },
          { label: '节拍', value: input.pipeline.nodes.length ? `${metrics.takt.toFixed(1)}s/件` : '—' },
        ]
    : page === 'compare' || page === 'report'
      ? notStarted
        ? [{ label: '状态', value: '未发起变更' }]
        : page === 'report' ? reportPills : decisionPills
      : decisionPills

  return (
    <div className={`app app-${page}`}>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><Icon name="building" size={19} /></span>
          <div className="brand-text">
            <h1>工厂数字孪生模拟器</h1>
          </div>
        </div>

        <nav className="tabs" aria-label="主导航">
          {PAGES.map(p => (
            <button
              key={p.key}
              className={`tab${page === p.key ? ' active' : ''}`}
              onClick={() => goPage(p.key)}
              aria-current={page === p.key ? 'page' : undefined}
            >
              {p.label}
            </button>
          ))}
        </nav>

        <div className="top-right">
          <SnapshotPanel
            getPayload={getSnapshotPayload}
            onLoad={loadSnapshotPayload}
            onSaved={handleSaved}
            dirty={dirty}
            currentName={currentName}
          />
          <button className="top-reset" onClick={clearAllSettings} title="清除所有设置" aria-label="清除所有设置">
            <Icon name="reset" size={15} />
            <span className="top-reset-label">清除设置</span>
          </button>
          {pills.map(p => (
            <span className="pill" key={p.label}>
              <span>{p.label}</span>
              <b>{p.value}</b>
            </span>
          ))}
        </div>
      </header>

      <main key={loadKey} className={`page page-${page}`}>
        {page === 'build' && (initiated
          ? <BuildPage
              input={input}
              update={update}
              versions={lineVersions}
            />
          : <EmptyLine onGo={() => setPage('initiate')} />)}
        {page === 'initiate' && (
          <DecisionPage
            mode="initiate"
            input={input}
            baseline={compareBase}
            onRebase={() => setCompareBase(cloneInput(input))}
            onDirtyChange={setDecisionDirty}
            onSaveDraft={saveDraft}
            onSaveAndBuild={saveAndBuild}
            onOpenReport={() => goPage('report')}
          />
        )}
        {page === 'compare' && (!initiated
          ? <EmptyChange onGo={() => setPage('initiate')} />
          : input.pipeline.nodes.length > 0
            ? <DecisionPage
                mode="compare"
                input={input}
                baseline={compareBase}
                onRebase={() => setCompareBase(cloneInput(input))}
                onDirtyChange={setDecisionDirty}
                onSaveDraft={saveDraft}
                onSaveAndBuild={saveAndBuild}
                onOpenReport={() => goPage('report')}
              />
            : <EmptyPipeline onBack={() => setPage('build')} />)}
        {page === 'report' && (!initiated
          ? <EmptyChange onGo={() => setPage('initiate')} />
          : input.pipeline.nodes.length > 0
            ? <ReportPage input={input} />
            : <EmptyPipeline onBack={() => setPage('build')} />)}
      </main>
    </div>
  )
}

function EmptyLine({ onGo }: { onGo: () => void }) {
  return (
    <div className="empty-state card">
      <span className="empty-state-ico"><Icon name="sliders" size={22} /></span>
      <h2>还没有产线</h2>
      <p>先在「发起产线和变更」里添加工位、确认参数，点「一键发起」或「确认保存」后，仿真台才会生成第一条产线。</p>
      <button className="btn-primary" onClick={onGo}>
        <Icon name="arrow-right" size={16} /> 去发起产线
      </button>
    </div>
  )
}

function EmptyChange({ onGo }: { onGo: () => void }) {
  return (
    <div className="empty-state card">
      <span className="empty-state-ico"><Icon name="sliders" size={22} /></span>
      <h2>还没有发起变更</h2>
      <p>变更对比和决策报告都基于已发起的变更。先在「发起产线和变更」里调整产线或参数，点「一键发起」或「确认保存」，再回来看数据。</p>
      <button className="btn-primary" onClick={onGo}>
        <Icon name="arrow-right" size={16} /> 去发起变更
      </button>
    </div>
  )
}

function EmptyPipeline({ onBack }: { onBack: () => void }) {
  return (
    <div className="empty-state card">
      <span className="empty-state-ico"><Icon name="layers" size={22} /></span>
      <h2>产线还没有可计算的工序</h2>
      <p>变更成本与切换时点都建立在产线工序之上。先回仿真台添加至少一道工序，再回来计算。</p>
      <button className="btn-primary" onClick={onBack}>
        <Icon name="arrow-right" size={16} /> 回仿真台添加工序
      </button>
    </div>
  )
}