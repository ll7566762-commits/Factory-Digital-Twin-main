export type SnapshotMeta = { id: string; ts: number }
export type SnapshotFull = { input: unknown; result: unknown; ts: number }

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(body.error ?? `HTTP ${res.status}`)
  }
  return res.json() as Promise<T>
}

// 列出所有已保存方案（新到旧）
export const listSnapshots = () => request<SnapshotMeta[]>('/api/snapshots')

// 取回单条方案
export const getSnapshot = (id: string) =>
  request<SnapshotFull>(`/api/snapshot/${encodeURIComponent(id)}`)

// 保存一条方案（同一个 id 会覆盖）
export const saveSnapshot = (id: string, input: unknown, result: unknown = null) =>
  request<{ ok: boolean; id: string }>('/api/snapshot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, input, result }),
  })

// 删除一条方案（该方案的版本记录会一起删除）
export const deleteSnapshot = (id: string) =>
  request<{ ok: boolean; id: string }>(`/api/snapshot/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })

// 改名：id 保持不变，避免当前方案名失效
export const renameSnapshot = (id: string, name: string) =>
  request<{ ok: boolean; id: string; name: string }>(`/api/snapshot/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })