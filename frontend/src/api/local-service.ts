import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows, allOperations, updateOperations } from '@/data/local-store'
import type {
  ActionResult,
  EntryRow,
  ModuleMeta,
  OperationRecord,
  OperationView,
  OverviewResult,
  PageResult,
} from '@/data/types'
import { buildEvidence, basisVersion, adoptedObservations } from '@/domain/observations'
import {
  completedAdjustmentReceipt,
  doneOperationFor,
  isReceiptAction,
  latestOperationFor,
  noteTraverseWithdrawal,
  operationView,
  submitAdjustment,
} from '@/domain/receipts'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  // 必填字段就是模块字段表的前三项（与各领域 validate 保持一致）。
  const missing = meta.fields.slice(0, 3).filter((field) => !values[field]?.trim())
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  // 先读最新快照再分配编号，多个标签页先后登记不会撞号。
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

/** 把一次普通动作的结果落成可回查的办理单。 */
function receiptForAction(module: string, row: EntryRow, action: string, target: string): OperationRecord {
  const timestamp = new Date().toISOString()
  const project = module === 'traverse'
    ? String(row['测站编号'] || row['登记编号'])
    : String(row['项目编号'] ?? '')
  const evidence = module === 'traverse' ? buildEvidence(project) : undefined

  // 测绘报告确认：绑定同一份实际受理的完整平差凭据。
  const calcReceipt = module === 'report' && action === '提交报告'
    ? completedAdjustmentReceipt(project)
    : undefined

  const record: OperationRecord = {
    id: newId('OP'),
    submissionId: newId('SUB'),
    module,
    rowId: Number(row.id),
    action,
    state: 'done',
    progress: calcReceipt
      ? `已办结，采用平差凭据 ${calcReceipt.id}：${calcReceipt.evidence?.summary ?? ''}`
      : `已办结：${target}`,
    resultStatus: target,
    project,
    originVersion: evidence?.version,
    evidence: evidence ?? calcReceipt?.evidence,
    evidenceVersion: evidence?.version ?? calcReceipt?.evidenceVersion,
    calcReceiptId: calcReceipt?.id,
    startedAt: timestamp,
    updatedAt: timestamp,
    attempts: 1,
  }
  const saved = updateOperations((current) => [...current, record])
  return saved.find((op) => op.id === record.id) ?? record
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = meta.actionTargets[action]
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  // 每次动作都重新读取：别的标签页刚确认的结果不会被本页的旧快照盖掉。
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const row = rows[index]

  // 正常确认只生效各一次：已经办结过的同一动作直接回查原凭据。
  const done = doneOperationFor(key, id, action)
  if (done) {
    return {
      ok: true,
      message: `该动作已办结（${done.id}），沿用原办理结果：${done.progress}`,
      operationId: done.id,
      state: 'done',
    }
  }

  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = row[hold.match_field]
    if (!link || listRows(hold.source).some(source => source[hold.match_field] === link && source.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }

  // 平差执行计算需要整份观测凭据，走可恢复的提交/续办流程。
  if (isReceiptAction(key, action)) {
    return submitAdjustment(key, row, action, target)
  }

  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const negative = NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb))
  const updated: EntryRow = {
    ...row,
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: negative,
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)

  // 撤回导线会把相关未办结的平差提交标为待经办检查（原单与旧证据保留）。
  if (key === 'traverse' && action === '撤回记录') {
    noteTraverseWithdrawal(updated)
  }

  const receipt = receiptForAction(key, updated, action, target)
  return {
    ok: true,
    message: `${meta.entity}已${action}，当前状态「${target}」；凭据 ${receipt.id}`,
    operationId: receipt.id,
    state: 'done',
  }
}

/** 某模块（或全部）可回查的办理单，附带按最新数据算出的进度。 */
export function listOperations(module?: string): OperationView[] {
  return allOperations()
    .filter((op) => (module ? op.module === module : true))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(operationView)
}

/** 某条记录的办理单（最新在前），用于「回查结果」。 */
export function operationsForRow(module: string, rowId: number): OperationView[] {
  return allOperations()
    .filter((op) => op.module === module && op.rowId === rowId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(operationView)
}

/** 某观测项目当前可采纳的整份观测摘要。 */
export function projectBasis(project: string): { version: string; ids: number[]; count: number } {
  const adopted = adoptedObservations(project)
  return { version: basisVersion(project), ids: adopted.map((row) => Number(row.id)), count: adopted.length }
}

/** 未办结的平差提交（有则说明需要恢复或等待经办检查）。 */
export function pendingAdjustment(): OperationView | undefined {
  return allOperations()
    .filter((op) => op.module === 'calc' && op.state !== 'done')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(operationView)[0]
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `﻿${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
