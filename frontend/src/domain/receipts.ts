import type { ActionResult, EntryRow, OperationRecord, OperationView, ProjectProgress } from '@/data/types'
import { allOperations, listRows, saveRows, updateOperations } from '@/data/local-store'
import {
  adoptedObservations,
  basisVersion,
  buildEvidence,
  hasUnconfirmedObservations,
  liveObservationProgress,
  traverseProjectForCalc,
} from '@/domain/observations'

/** 需要「受理凭据 + 整份证据」的业务动作。 */
const RECEIPT_ACTIONS: Record<string, string> = {
  calc: '执行计算',
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function persist(record: OperationRecord): void {
  updateOperations((current) => {
    const index = current.findIndex((op) => op.id === record.id)
    if (index < 0) return [...current, record]
    const next = [...current]
    next[index] = record
    return next
  })
}

/** 办理单对应的观测项目：平差单看 CALC→TRAV，导线单看自身项目。 */
export function recordProject(record: OperationRecord): string {
  if (record.project) return record.project
  if (record.evidence) return record.evidence.project
  return ''
}

function projectFor(module: string, row: EntryRow): string {
  if (module === 'calc') return traverseProjectForCalc(String(row['项目编号']))
  if (module === 'traverse') return String(row['测站编号'] || row['登记编号'])
  return ''
}

/** 同一行已有的未办结办理单；重入/恢复时必须继续这一张。 */
export function openOperationFor(module: string, rowId: number): OperationRecord | undefined {
  return allOperations()
    .filter((op) => op.module === module && op.rowId === rowId && op.state !== 'done')
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))[0]
}

/** 已办结的办理单（同一模块、同一行、同一动作）。 */
export function doneOperationFor(module: string, rowId: number, action?: string): OperationRecord | undefined {
  return allOperations()
    .filter((op) => op.module === module && op.rowId === rowId && op.state === 'done' && (action ? op.action === action : true))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
}

/** 最近一次针对某行/某动作的办理单，不论状态。 */
export function latestOperationFor(module: string, rowId: number, action?: string): OperationRecord | undefined {
  return allOperations()
    .filter((op) => op.module === module && op.rowId === rowId && (action ? op.action === action : true))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
}

function patchRowStatus(module: string, rowId: number, target: string): void {
  const rows = listRows(module)
  const index = rows.findIndex((row) => Number(row.id) === rowId)
  if (index < 0) return
  const next = [...rows]
  next[index] = {
    ...next[index],
    status: target,
    pending: target !== '已确认' && target !== '已撤回',
    abnormal: false,
  }
  saveRows(module, next)
}

/** 办理单按最新数据算出的进度视图。 */
export function operationView(record: OperationRecord): OperationView {
  const project = recordProject(record)
  const liveProgress = project ? liveObservationProgress(project) : record.progress
  return {
    ...record,
    liveProgress,
  }
}

/** 项目当前是否已具备可办结的整份观测。 */
export function projectProgress(project: string): ProjectProgress {
  const adopted = adoptedObservations(project)
  return {
    project,
    version: basisVersion(project),
    adoptedCount: adopted.length,
    adoptedIds: adopted.map((row) => Number(row.id)),
    angleSum: adopted.reduce((sum, row) => sum + (parseFloat(String(row['水平角'])) || 0), 0),
    pending: hasUnconfirmedObservations(project),
    progress: liveObservationProgress(project),
  }
}

function complete(progress: ProjectProgress): boolean {
  return progress.adoptedCount > 0 && !progress.pending
}

/**
 * 平差「执行计算」：一次提交只对应一张办理单。
 * - 已办结：直接回查原凭据，不再重复生效；
 * - 有未办结的原单：继续这一张。整份观测齐全 => 实际办结并采纳新整份结果；
 *   仍不齐全 / 导线被撤回造成冲突 => 维持原单等待经办检查，并出示最新实际进度；
 * - 首次提交：创建办理单；观测不全时保持 pending，可从项目进度继续。
 */
export function submitAdjustment(module: string, row: EntryRow, action: string, target: string): ActionResult {
  const rowId = Number(row.id)
  const project = projectFor(module, row)
  const done = doneOperationFor(module, rowId, action)
  if (done) {
    return {
      ok: true,
      message: `该次平差已办结（${done.id}），沿用实际采纳的整份观测：${done.evidence?.summary ?? done.progress}`,
      operationId: done.id,
      state: 'done',
    }
  }

  const existing = openOperationFor(module, rowId)
  const progress = projectProgress(project)
  const evidence = buildEvidence(project)

  if (existing) {
    if (complete(progress)) {
      const finished: OperationRecord = {
        ...existing,
        state: 'done',
        progress: `提交恢复：已办结，${evidence.summary}`,
        message: `提交恢复实际办结，采纳新整份结果（原提交依据 ${existing.originVersion ?? '—'}）`,
        resultStatus: target,
        evidence,
        evidenceVersion: evidence.version,
        attempts: existing.attempts + 1,
        updatedAt: new Date().toISOString(),
      }
      persist(finished)
      patchRowStatus(module, rowId, target)
      return {
        ok: true,
        message: `提交已恢复办结（${finished.id}），${evidence.summary}`,
        operationId: finished.id,
        state: 'done',
      }
    }
    // 还不能办结：继续同一张单，同步最新实际进度；原单与旧证据都保留。
    const waiting: OperationRecord = {
      ...existing,
      state: existing.state === 'review' ? 'review' : 'pending',
      progress: `未办结：${progress.progress}；本次提交依据 ${existing.originVersion ?? '—'}`,
      message: '本次提交尚未取得结果，重新进入可继续办理',
      attempts: existing.attempts + 1,
      updatedAt: new Date().toISOString(),
    }
    persist(waiting)
    return {
      ok: true,
      message: `本次平差提交（${waiting.id}）尚未办结：${progress.progress}；可刷新后继续`,
      operationId: waiting.id,
      state: waiting.state,
      pending: true,
    }
  }

  // 首次提交。
  const operation: OperationRecord = {
    id: newId('OP'),
    submissionId: newId('SUB'),
    module,
    rowId,
    action,
    project,
    state: 'pending',
    progress: `提交已受理：${progress.progress}`,
    originVersion: progress.version,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    attempts: 1,
  }

  if (complete(progress)) {
    const finished: OperationRecord = {
      ...operation,
      state: 'done',
      progress: `已办结，${evidence.summary}`,
      resultStatus: target,
      evidence,
      evidenceVersion: evidence.version,
    }
    persist(finished)
    patchRowStatus(module, rowId, target)
    return {
      ok: true,
      message: `平差已办结（${finished.id}），${evidence.summary}`,
      operationId: finished.id,
      state: 'done',
    }
  }

  persist(operation)
  return {
    ok: true,
    message: `平差提交已受理（${operation.id}），${progress.progress}；尚未取得完整签发结果，可刷新继续查看`,
    operationId: operation.id,
    state: 'pending',
    pending: true,
  }
}

/** 撤回导线时，把相关的未办结平差单记为待经办检查。 */
export function noteTraverseWithdrawal(row: EntryRow): void {
  const project = String(row['测站编号'] || row['登记编号'])
  updateOperations((current) => current.map((op) => {
    if (op.module !== 'calc' || op.state === 'done') return op
    if (!recordProject(op).includes(project)) return op
    return {
      ...op,
      state: 'review',
      progress: `待经办检查：${project} 的导线已被撤回，原提交依据 ${op.originVersion ?? '—'}`,
      message: '导线撤回与平差确认冲突，原平差提交还没有结果',
      updatedAt: new Date().toISOString(),
    }
  }))
}

/** 报告提交时采用的同一份实际受理的完整平差凭据（按项目优先，其次最近办结）。 */
export function completedAdjustmentReceipt(project?: string): OperationRecord | undefined {
  const done = allOperations()
    .filter((op) => op.module === 'calc' && op.state === 'done' && !!op.evidence)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  if (project) {
    const matched = done.find((op) => recordProject(op).includes(project))
    if (matched) return matched
  }
  return done[0]
}

export function isReceiptAction(module: string, action: string): boolean {
  return RECEIPT_ACTIONS[module] === action
}

/** 某模块当前未办结的办理单（最新在前）。 */
export function openOperations(module?: string): OperationRecord[] {
  return allOperations()
    .filter((op) => op.state !== 'done' && (module ? op.module === module : true))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}
