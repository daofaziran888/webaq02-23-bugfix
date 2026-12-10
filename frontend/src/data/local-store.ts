import { SEED_ROWS } from './seed'
import type { EntryRow, OperationRecord } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
// 读取永远回落到 localStorage 的最新内容，写入前重新读取再合并，
// 多个标签页先后办理时不会用旧快照覆盖别人的结果。
const STORAGE_KEY = 'survey-field-desk:entries'
const OPERATIONS_KEY = 'survey-field-desk:operations'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function safeParse<T>(raw: string | null): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

// 无浏览器环境（单元测试）时用进程内存储顶替 localStorage。
let memoryEntries: Record<string, EntryRow[]> | null = null
let memoryOperations: OperationRecord[] = []

function hasLocalStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (!hasLocalStorage()) {
    if (memoryEntries === null) memoryEntries = clone(SEED_ROWS)
    return memoryEntries
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  const parsed = safeParse<Record<string, EntryRow[]>>(raw)
  if (!parsed) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  return { ...fallback, ...parsed }
}

export function allRows(): Record<string, EntryRow[]> {
  return readStorage()
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

/** 落盘前重新读取，只替换当前模块；其它模块/其它标签页刚写入的行保持不动。 */
export function saveRows(key: string, rows: EntryRow[]): void {
  const latest = readStorage()
  const next = { ...latest, [key]: rows }
  if (!hasLocalStorage()) {
    memoryEntries = next
    return
  }
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}

// ----- 办理单（受理凭据）持久化 -----

export function allOperations(): OperationRecord[] {
  if (!hasLocalStorage()) return memoryOperations
  return safeParse<OperationRecord[]>(window.localStorage.getItem(OPERATIONS_KEY)) ?? []
}

export function saveOperations(operations: OperationRecord[]): void {
  if (!hasLocalStorage()) {
    memoryOperations = operations
    return
  }
  window.localStorage.setItem(OPERATIONS_KEY, JSON.stringify(operations))
}

/** 重新读取最新办理单、更新后再整批落盘；多个标签页的凭据不会被旧快照抹掉。 */
export function updateOperations(
  updater: (current: OperationRecord[]) => OperationRecord[],
): OperationRecord[] {
  const next = updater(allOperations())
  saveOperations(next)
  return next
}

export function operationsKey(): string {
  return OPERATIONS_KEY
}
