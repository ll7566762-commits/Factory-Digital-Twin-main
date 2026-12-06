// 请求体校验与归一化。
// 原则：算钱的接口宁可 400 也不要用 NaN 算出一个看着像真的结论。
import type {
  Change,
  ChangeType,
  DecisionInput,
  MachineKind,
  MachineNode,
  Material,
  Order,
  Pipeline,
} from '../../core/types'
import { badRequest } from './http'

type Rec = Record<string, unknown>

const isRec = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const MACHINE_KINDS: ReadonlySet<string> = new Set<MachineKind>([
  'lathe', 'cncLathe', 'milling', 'surfaceGrinder', 'cylindricalGrinder',
  'internalGrinder', 'verticalGrinder', 'hobbing', 'gearGrinding', 'gearInspection',
  'stamping', 'injection', 'assembly', 'inspection', 'packing', 'manual',
])

const CHANGE_TYPES: ReadonlySet<string> = new Set<ChangeType>([
  'version', 'material', 'process', 'quality',
])

function fail(path: string, message: string): never {
  throw badRequest(`${path} ${message}`, { field: path })
}

function needRec(value: unknown, path: string): Rec {
  if (!isRec(value)) fail(path, '必须是对象')
  return value
}

function needArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, '必须是数组')
  return value
}

function str(obj: Rec, key: string, path: string, fallback?: string): string {
  const v = obj[key]
  if (typeof v === 'string') return v
  if (v === undefined && fallback !== undefined) return fallback
  return fail(`${path}.${key}`, '必须是字符串')
}

function num(
  obj: Rec,
  key: string,
  path: string,
  opts: { min?: number; max?: number; fallback?: number } = {},
): number {
  const v = obj[key]
  if (v === undefined && opts.fallback !== undefined) return opts.fallback
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${path}.${key}`, '必须是有限数字')
  if (opts.min !== undefined && v < opts.min) fail(`${path}.${key}`, `不能小于 ${opts.min}`)
  if (opts.max !== undefined && v > opts.max) fail(`${path}.${key}`, `不能大于 ${opts.max}`)
  return v
}

function bool(obj: Rec, key: string, path: string, fallback?: boolean): boolean {
  const v = obj[key]
  if (typeof v === 'boolean') return v
  if (v === undefined && fallback !== undefined) return fallback
  return fail(`${path}.${key}`, '必须是布尔值')
}

function isoDate(obj: Rec, key: string, path: string): string {
  const v = str(obj, key, path)
  if (Number.isNaN(Date.parse(v))) fail(`${path}.${key}`, '必须是可解析的日期（ISO 字符串）')
  return v
}

function oneOf(obj: Rec, key: string, path: string, allowed: ReadonlySet<string>): string {
  const v = str(obj, key, path)
  if (!allowed.has(v)) fail(`${path}.${key}`, `只能是 ${[...allowed].join(' / ')}`)
  return v
}

export function asPipeline(value: unknown, path = 'pipeline'): Pipeline {
  const obj = needRec(value, path)
  const nodesRaw = needArray(obj.nodes, `${path}.nodes`)
  if (nodesRaw.length > 200) fail(`${path}.nodes`, '工序不能超过 200 个')
  const nodes = nodesRaw.map((n, i) => asNode(n, `${path}.nodes[${i}]`))
  return {
    id: str(obj, 'id', path, `L${Date.now()}`),
    name: str(obj, 'name', path, '主线'),
    nodes,
  }
}

function asNode(value: unknown, path: string): MachineNode {
  const obj = needRec(value, path)
  const appearance = needRec(obj.appearance ?? {}, `${path}.appearance`)
  const params = needRec(obj.params, `${path}.params`)
  return {
    id: str(obj, 'id', path),
    kind: oneOf(obj, 'kind', path, MACHINE_KINDS) as MachineKind,
    appearance: {
      name: str(appearance, 'name', `${path}.appearance`, '工位'),
      color: str(appearance, 'color', `${path}.appearance`, '#2f63d8'),
      icon: str(appearance, 'icon', `${path}.appearance`, 'manual'),
      model: typeof appearance.model === 'string' ? appearance.model : undefined,
      note: typeof appearance.note === 'string' ? appearance.note : undefined,
    },
    params: {
      cycleSec: num(params, 'cycleSec', `${path}.params`, { min: 0.01, max: 86400 }),
      efficiency: num(params, 'efficiency', `${path}.params`, { min: 0, max: 1 }),
      yieldRate: num(params, 'yieldRate', `${path}.params`, { min: 0, max: 1 }),
      bufferCapacity: num(params, 'bufferCapacity', `${path}.params`, { min: 0, max: 1000000 }),
      uptimeHoursPerDay: num(params, 'uptimeHoursPerDay', `${path}.params`, { min: 0, max: 24 }),
    },
  }
}

function asMaterial(value: unknown, path: string): Material {
  const obj = needRec(value, path)
  return {
    id: str(obj, 'id', path),
    name: str(obj, 'name', path, '物料'),
    location: str(obj, 'location', path, ''),
    quantity: num(obj, 'quantity', path, { min: 0 }),
    unitCost: num(obj, 'unitCost', path, { min: 0 }),
    inTransit: num(obj, 'inTransit', path, { min: 0, fallback: 0 }),
    arriveDate: typeof obj.arriveDate === 'string' ? obj.arriveDate : '',
    isLegacy: bool(obj, 'isLegacy', path),
    refundable: bool(obj, 'refundable', path, false),
    salvageValue: num(obj, 'salvageValue', path, { min: 0, fallback: 0 }),
  }
}

function asOrder(value: unknown, path: string): Order {
  const obj = needRec(value, path)
  return {
    id: str(obj, 'id', path, 'o1'),
    quantity: num(obj, 'quantity', path, { min: 0 }),
    dueDate: isoDate(obj, 'dueDate', path),
    completed: num(obj, 'completed', path, { min: 0, fallback: 0 }),
    penaltyPerDay: num(obj, 'penaltyPerDay', path, { min: 0, fallback: 0 }),
    mixAllowed: bool(obj, 'mixAllowed', path, false),
  }
}

function asChange(value: unknown, path: string): Change {
  const obj = needRec(value, path)
  return {
    type: oneOf(obj, 'type', path, CHANGE_TYPES) as ChangeType,
    forcedImmediate: bool(obj, 'forcedImmediate', path, false),
    newVersionReadyDate: isoDate(obj, 'newVersionReadyDate', path),
    newVersionUnitCost: num(obj, 'newVersionUnitCost', path, { min: 0, fallback: 0 }),
    newScrapRate: num(obj, 'newScrapRate', path, { min: 0, max: 1, fallback: 0 }),
    recallCostPerUnit: num(obj, 'recallCostPerUnit', path, { min: 0, fallback: 0 }),
    restartCost: num(obj, 'restartCost', path, { min: 0, fallback: 0 }),
    hourlyStoppageLoss: num(obj, 'hourlyStoppageLoss', path, { min: 0, fallback: 0 }),
    description: str(obj, 'description', path, ''),
  }
}

/** 把任意请求体强制解析成 DecisionInput，字段缺失或越界都抛 400 */
export function asDecisionInput(value: unknown): DecisionInput {
  const obj = needRec(value, 'input')
  const materialsRaw = needArray(obj.materials, 'input.materials')
  if (materialsRaw.length > 200) fail('input.materials', '物料不能超过 200 条')
  return {
    pipeline: asPipeline(obj.pipeline, 'input.pipeline'),
    materials: materialsRaw.map((m, i) => asMaterial(m, `input.materials[${i}]`)),
    order: asOrder(obj.order, 'input.order'),
    change: asChange(obj.change, 'input.change'),
    asOfDate: isoDate(obj, 'asOfDate', 'input'),
  }
}

/** 接口既可传 { input: {...} }，也可直接传 DecisionInput */
export function parseDecisionBody(body: unknown): DecisionInput {
  const obj = needRec(body, 'body')
  const candidate = isRec(obj.input) ? obj.input : obj
  return asDecisionInput(candidate)
}