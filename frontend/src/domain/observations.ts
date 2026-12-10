import type { EntryRow, EvidenceSnapshot } from '@/data/types'
import { listRows } from '@/data/local-store'

/** 平差项目编号 CALC-035 对应的导线观测项目。 */
export function traverseProjectForCalc(projectId: string): string {
  return String(projectId).replace(/^CALC-/, 'TRAV-')
}

/** 某项目下全部导线记录（含已撤回的历史记录）。 */
export function observationsForProject(project: string): EntryRow[] {
  const calc = String(project).replace(/^TRAV-/, 'CALC-')
  return listRows('traverse').filter((row) =>
    String(row['测站编号']).includes(project) ||
    String(row['登记编号']).includes(project) ||
    String(row['登记编号']).includes(calc) ||
    String(row['测站编号']).includes(calc),
  )
}

/** 观测批次：同一次观测用一个「生效版本」；未标版本视为同一批。 */
export function generationOf(row: EntryRow): string {
  return String(row['生效版本'] || '未标版本')
}

/** 仍在观测序列里的行：撤回的观测不再参与任何一次平差。 */
export function activeObservations(project: string): EntryRow[] {
  return observationsForProject(project).filter((row) => row.status !== '已撤回')
}

/**
 * 当前的整份观测批次：取最近写入的那一批（生效版本）。
 * 新一批观测一旦出现，旧批次整体退出，绝不把新旧观测拼成一次累计。
 */
export function currentGeneration(project: string): EntryRow[] {
  const active = activeObservations(project)
  if (!active.length) return []
  const batches = new Map<string, EntryRow[]>()
  for (const row of active) {
    const key = generationOf(row)
    if (!batches.has(key)) batches.set(key, [])
    batches.get(key)!.push(row)
  }
  let newest: EntryRow[] = []
  let newestId = -1
  for (const rows of batches.values()) {
    const maxId = Math.max(...rows.map((row) => Number(row.id)))
    if (maxId > newestId) {
      newestId = maxId
      newest = rows
    }
  }
  return newest.slice().sort((a, b) => Number(a.id) - Number(b.id))
}

/**
 * 本次可采纳的整份观测：当前批次里已确认的记录。
 * 旧批次整体退出，因此不会和新观测拼成一次累计。
 */
export function adoptedObservations(project: string): EntryRow[] {
  return currentGeneration(project)
    .filter((row) => row.status === '已确认')
    .slice()
    .sort((a, b) => Number(a.id) - Number(b.id))
}

function angleOf(row: EntryRow): number | null {
  const value = parseFloat(String(row['水平角']))
  return Number.isNaN(value) ? null : value
}

/** 一组观测的内容摘要；状态也算进去，撤回/确认都会换版本。 */
export function observationVersion(rows: EntryRow[]): string {
  const basis = rows
    .slice()
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((row) => [row.id, row.status, generationOf(row), row['测站编号'], row['前视点'], row['水平角']].join('|'))
    .join(';')
  // 简易稳定摘要，避免引入加密依赖。
  let hash = 0x811c9dc5
  for (let i = 0; i < basis.length; i += 1) {
    hash ^= basis.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `${rows.length}-${hash.toString(16).padStart(8, '0')}`
}

/** 提交时看到的基础观测版本（含待确认/撤回状态），用于发现换入的依据。 */
export function basisVersion(project: string): string {
  return observationVersion(observationsForProject(project))
}

/** 当前批次是否还有没确认完的观测（撤回的除外）。 */
export function hasUnconfirmedObservations(project: string): boolean {
  return currentGeneration(project).some((row) => row.status !== '已确认')
}

export function buildEvidence(project: string): EvidenceSnapshot {
  const rows = adoptedObservations(project)
  const angleSum = rows.reduce((sum, row) => sum + (angleOf(row) ?? 0), 0)
  const version = observationVersion(rows)
  const versions = [...new Set(rows.map((row) => generationOf(row)))]
  return {
    project,
    version,
    observationIds: rows.map((row) => Number(row.id)),
    observationCount: rows.length,
    angleSum,
    summary: rows.length
      ? `采纳 ${project} 整份观测 ${rows.length} 条（观测编号 ${rows.map((row) => row.id).join('、')}，生效版本 ${versions.join('/')}），水平角累计 ${angleSum.toFixed(1)}°`
      : `${project} 尚无已确认的完整观测`,
    rows,
    capturedAt: new Date().toISOString(),
  }
}

/** 最新实际办理进度：按当前落盘的导线状态重新计算，不受哪个标签页先打开影响。 */
export function liveObservationProgress(project: string): string {
  const all = observationsForProject(project)
  const current = currentGeneration(project)
  const confirmed = adoptedObservations(project)
  const pending = current.filter((row) => row.status === '待确认')
  const withdrawn = all.filter((row) => row.status === '已撤回')
  if (!all.length) return `${project} 暂无导线的观测记录`
  const batch = current.length ? generationOf(current[0]) : '—'
  const parts = [`${project} 当前批次 ${batch} 共 ${current.length} 条观测`, `已确认 ${confirmed.length} 条`]
  if (pending.length) parts.push(`待确认 ${pending.length} 条`)
  if (withdrawn.length) parts.push(`已撤回 ${withdrawn.length} 条`)
  return parts.join('，')
}
