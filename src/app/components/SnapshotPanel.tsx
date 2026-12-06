import { useCallback, useEffect, useState } from 'react'
import {
  deleteSnapshot,
  getSnapshot,
  listSnapshots,
  saveSnapshot,
  type SnapshotMeta,
} from '../lib/snapshotApi'

type Props = {
  /** 返回要存档的整份数据；没有产线时应抛出带说明的 Error */
  getPayload: () => unknown
  /** 载入时把取回的数据和方案名交还给 App */
  onLoad: (payload: unknown, name: string) => void
  /** 保存成功后通知 App（用来更新"已保存"状态） */
  onSaved: (name: string, payload: unknown) => void
  /** 当前是否有未保存的修改 */
  dirty: boolean
  /** 当前方案名（保存或载入过才有） */
  currentName: string | null
}

const pad = (n: number) => String(n).padStart(2, '0')

function defaultName() {
  const d = new Date()
  return `方案-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
}

function fmt(ts: number) {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export default function SnapshotPanel({ getPayload, onLoad, onSaved, dirty, currentName }: Props) {
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<SnapshotMeta[]>([])
  const [name, setName] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    try {
      setList(await listSnapshots())
    } catch {
      setMsg('无法连接后端，请确认已运行 npm run dev:all')
    }
  }, [])

  // 进页面就取一次，让按钮上的数量是对的
  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  // 右上角主按钮：有方案名就直接覆盖保存，没有就问名字
  async function onQuickSave() {
    let payload: unknown
    try {
      payload = getPayload()
    } catch (e) {
      window.alert(errText(e))
      return
    }
    let id = currentName
    if (!id) {
      const input = window.prompt('给这个方案取个名字：', defaultName())
      if (input === null) return
      id = input.trim() || defaultName()
      const existing = await listSnapshots().catch(() => list)
      if (existing.some((s) => s.id === id) && !window.confirm(`「${id}」已存在，要覆盖吗？`)) return
    }
    setBusy(true)
    try {
      await saveSnapshot(id, payload)
      onSaved(id, payload)
      setMsg(`已保存「${id}」`)
      await refresh()
    } catch (e) {
      window.alert(`保存失败：${errText(e)}（请确认后端已启动）`)
    } finally {
      setBusy(false)
    }
  }

  // 下拉面板里的"另存为"：用输入框的名字存成新方案
  async function onSaveAs() {
    let payload: unknown
    try {
      payload = getPayload()
    } catch (e) {
      setMsg(errText(e))
      return
    }
    const id = name.trim() || defaultName()
    if (list.some((s) => s.id === id) && !window.confirm(`「${id}」已存在，要覆盖吗？`)) return
    setBusy(true)
    try {
      await saveSnapshot(id, payload)
      onSaved(id, payload)
      setMsg(`已保存「${id}」`)
      setName('')
      await refresh()
    } catch (e) {
      setMsg(`保存失败：${errText(e)}`)
    } finally {
      setBusy(false)
    }
  }

  async function onLoadClick(id: string) {
    setBusy(true)
    try {
      const s = await getSnapshot(id)
      onLoad(s.input, id)
      setMsg(`已载入「${id}」`)
    } catch (e) {
      setMsg(`载入失败：${errText(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const saveLabel = dirty ? '保存' : currentName ? '已保存 ✓' : '保存'

  // 删除方案：连带版本记录一起删，删前必须确认
  async function onDelete(id: string) {
    if (!window.confirm(`删除「${id}」？该方案的版本记录会一起删除，不能恢复。`)) return
    setBusy(true)
    try {
      await deleteSnapshot(id)
      setMsg(`已删除「${id}」`)
      await refresh()
    } catch (e) {
      setMsg(`删除失败：${errText(e)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      {/* 醒目的主保存按钮 */}
      <button
        type="button"
        onClick={onQuickSave}
        disabled={busy}
        title={currentName ? `保存到「${currentName}」` : '保存为新方案'}
        style={{
          position: 'relative',
          padding: '10px 22px',
          border: 'none',
          borderRadius: 12,
          color: '#fff',
          fontSize: 15,
          fontWeight: 700,
          letterSpacing: 1,
          cursor: busy ? 'wait' : 'pointer',
          background: 'linear-gradient(135deg, #2563eb, #1e40af)',
          boxShadow: '0 6px 16px rgba(37, 99, 235, 0.35)',
        }}
      >
        {saveLabel}
        {dirty && (
          <span
            style={{
              position: 'absolute',
              top: -4,
              right: -4,
              width: 12,
              height: 12,
              borderRadius: '50%',
              background: '#f59e0b',
              border: '2px solid #fff',
            }}
          />
        )}
      </button>

      {/* 方案列表 */}
      <div style={{ position: 'relative' }}>
        <button type="button" className="top-reset" onClick={() => setOpen((v) => !v)}>
          已保存方案{list.length ? `（${list.length}）` : ''}
        </button>

        {open && (
          <div
            style={{
              position: 'absolute',
              right: 0,
              top: '100%',
              marginTop: 8,
              width: 330,
              padding: 12,
              background: '#fff',
              color: '#222',
              border: '1px solid #ddd',
              borderRadius: 10,
              boxShadow: '0 8px 24px rgba(0,0,0,.18)',
              zIndex: 1000,
            }}
          >
            <div style={{ fontSize: 12, color: '#666', marginBottom: 8 }}>
              当前方案：{currentName ?? '（尚未命名）'}
            </div>

            <div style={{ display: 'flex', gap: 6 }}>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="另存为新方案（留空自动命名）"
                style={{ flex: 1, minWidth: 0 }}
              />
              <button type="button" onClick={onSaveAs} disabled={busy}>
                另存为
              </button>
            </div>

            {msg && <div style={{ margin: '8px 0', fontSize: 12, color: '#666' }}>{msg}</div>}

            <div style={{ maxHeight: 240, overflowY: 'auto', marginTop: 8 }}>
              {list.length === 0 ? (
                <div style={{ fontSize: 12, color: '#999' }}>还没有保存过方案</div>
              ) : (
                list.map((s) => (
                  <div
                    key={s.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '6px 0',
                      borderBottom: '1px solid #eee',
                      fontSize: 13,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {s.id}
                        {s.id === currentName ? '（当前）' : ''}
                      </div>
                      <div style={{ fontSize: 11, color: '#999' }}>{fmt(s.ts)}</div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                      <button type="button" onClick={() => onLoadClick(s.id)} disabled={busy}>
                        载入
                      </button>
                      <button
                        type="button"
                        onClick={() => void onDelete(s.id)}
                        disabled={busy}
                        title={`删除「${s.id}」`}
                        style={{ color: '#b42318' }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}