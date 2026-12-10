/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type OperationState = 'pending' | 'review' | 'done'

export type ActionResult = {
  ok: boolean
  message: string
  /** 本次动作对应的办理单号。 */
  operationId?: string
  /** 办理单当前状态；pending/review 表示尚未办结。 */
  state?: OperationState
  /** 动作已受理但没有取得最终结果，重新进入时可继续办理。 */
  pending?: boolean
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}

/** 一次办理实际采纳的整份观测快照，用来回查与旧报告留存依据。 */
export type EvidenceSnapshot = {
  /** 观测所属项目，例如 TRAV-035。 */
  project: string
  /** 整份观测的版本摘要；采纳内容任何变化都会得到新版本。 */
  version: string
  /** 被采纳的导线记录编号。 */
  observationIds: number[]
  observationCount: number
  /** 快照内水平角累计；只按这一份快照计算，不和别的版本拼接。 */
  angleSum: number
  summary: string
  rows: EntryRow[]
  capturedAt: string
}

/** 可回查的办理单 / 受理凭据。只追加状态，不删除历史结果。 */
export type OperationRecord = {
  id: string
  submissionId: string
  module: string
  rowId: number
  action: string
  state: OperationState
  progress: string
  resultStatus?: string
  /** 观测项目，例如 TRAV-035。 */
  project?: string
  /** 创建本次提交时看到的整份观测版本。 */
  originVersion?: string
  /** 实际办结时采纳的整份观测；旧报告的凭据也指向这里。 */
  evidence?: EvidenceSnapshot
  evidenceVersion?: string
  /** 测绘报告确认时采用的平差办理单号。 */
  calcReceiptId?: string
  message?: string
  attempts: number
  startedAt: string
  updatedAt: string
}

/** 页面展示用的办理单视图：附带按最新数据算出的进度。 */
export type OperationView = OperationRecord & {
  liveProgress: string
}

/** 某观测项目当前的整份观测进度。 */
export type ProjectProgress = {
  project: string
  version: string
  adoptedCount: number
  adoptedIds: number[]
  angleSum: number
  pending: boolean
  progress: string
}
