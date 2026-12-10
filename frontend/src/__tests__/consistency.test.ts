import { describe, it, expect, beforeEach } from 'vitest'

import { saveRows, saveOperations } from '../data/local-store'
import { createEntry, listEntries, runAction, operationsForRow } from '../api/local-service'
import { adoptedObservations } from '../domain/observations'

// 用进程内存储模拟 localStorage，直接从数据层验证多标签页先后办理时的持久化一致性。

function resetAll() {
  saveRows('traverse', [])
  saveRows('calc', [])
  saveRows('report', [])
  saveOperations([])
}

function traverseRow(id: number, project: string, angle: string, status: string, version = 'v1'): any {
  return {
    id, status, pending: status !== '已确认', abnormal: false,
    '测站编号': project, '前视点': `P${id}`, '水平角': angle,
    '登记编号': project, '负责人': '张', '生效版本': version, '附注': '',
  }
}

function calcRow(id: number, project: string, method: string, precision: string, status: string): any {
  return {
    id, status, pending: status !== '已确认', abnormal: false,
    '项目编号': project, '平差方法': method, '闭合精度': precision,
    '登记编号': project, '负责人': '李', '生效版本': 'v1', '附注': '',
  }
}

/**
 * 模拟两个标签页：两个页面同时打开、各读过一次快照，之后按顺序分别提交。
 * 旧实现会：后提交的页面用自己那份旧快照整体覆盖，把先提交页面的结果抹掉。
 */
describe('跨标签页先后提交的持久化一致性', () => {
  beforeEach(() => {
    resetAll()
    saveRows('traverse', [
      traverseRow(1, 'TRAV-035', '100.5', '待确认'),
      traverseRow(2, 'TRAV-036', '80.5', '待确认'),
    ])
    saveRows('calc', [calcRow(1, 'CALC-035', '导线网', '0.02', '待确认')])
  })

  it('先后确认导线与平差，两次结果都在，重开不丢', () => {
    // 两个页面都在打开时读过快照，模拟「同时打开」。
    listEntries('traverse')
    listEntries('calc')

    expect(runAction('traverse', 1, '记录导线').ok).toBe(true)
    expect(runAction('calc', 1, '执行计算').ok).toBe(true)

    // 重开导线：TRAV-035 仍是已确认，没有被平差页的旧快照带回去。
    const traverse = listEntries('traverse').items
    expect(traverse.find((r) => r.id === 1)?.status).toBe('已确认')
    expect(traverse.find((r) => r.id === 2)?.status).toBe('待确认')
    const calc = listEntries('calc').items
    expect(calc.find((r) => r.id === 1)?.status).toBe('已确认')

    // 两个业务各有可回查的办理单。
    expect(operationsForRow('traverse', 1)).toHaveLength(1)
    expect(operationsForRow('calc', 1)).toHaveLength(1)
    expect(operationsForRow('traverse', 1)[0].state).toBe('done')
    expect(operationsForRow('calc', 1)[0].state).toBe('done')
  })

  it('同一动作重复确认只生效一次，沿用原凭据', () => {
    expect(runAction('traverse', 1, '记录导线').ok).toBe(true)
    const first = operationsForRow('traverse', 1)
    expect(first).toHaveLength(1)

    const again = runAction('traverse', 1, '记录导线')
    expect(again.ok).toBe(true)
    expect(again.operationId).toBe(first[0].id)
    expect(operationsForRow('traverse', 1)).toHaveLength(1)
  })

  it('刷新任一标签页仍能从实际办理结果确认哪次观测被采纳', () => {
    runAction('traverse', 1, '记录导线')
    const calc = runAction('calc', 1, '执行计算')
    expect(calc.ok).toBe(true)
    expect(calc.state).toBe('done')
    const receipts = operationsForRow('calc', 1)
    expect(receipts[0].evidence?.observationIds).toEqual([1])
    expect(receipts[0].evidenceVersion).toBeTruthy()
    // 回查视图带的是当前落盘的进度。
    expect(receipts[0].liveProgress).toContain('TRAV-035')
    // 另一项目的观测没有被拼进来。
    expect(receipts[0].evidence?.observationIds).not.toContain(2)
  })
})

describe('撤回导线与平差确认的冲突', () => {
  beforeEach(() => {
    resetAll()
    saveRows('traverse', [traverseRow(1, 'TRAV-035', '100.5', '待确认')])
    saveRows('calc', [calcRow(1, 'CALC-035', '导线网', '0.02', '待确认')])
  })

  it('平差受理但未取得结果时，冲突保留原单并等待经办检查', () => {
    // 首次提交：尚无已确认观测，只受理但不办结。
    const submit = runAction('calc', 1, '执行计算')
    expect(submit.ok).toBe(true)
    expect(submit.state).toBe('pending')
    const operationId = submit.operationId!
    expect(operationsForRow('calc', 1)).toHaveLength(1)

    // 撤回导线（另一页），原平差单被标为待经办检查，原单不删除。
    runAction('traverse', 1, '撤回记录')
    const op = operationsForRow('calc', 1)[0]
    expect(op.id).toBe(operationId)
    expect(op.state).toBe('review')
    expect(op.progress).toContain('待经办检查')
  })

  it('恢复前又确认完整新观测：同一次提交实际办结并采纳新整份结果', () => {
    const firstSubmit = runAction('calc', 1, '执行计算')
    expect(firstSubmit.state).toBe('pending')
    const operationId = firstSubmit.operationId!

    // 撤回旧观测，登记并确认同一项目的完整新一批观测（新版本）。
    runAction('traverse', 1, '撤回记录')
    createEntry('traverse', {
      '测站编号': 'TRAV-035', '前视点': 'P9', '水平角': '95.5', '登记编号': 'TRAV-035',
      '负责人': '王', '生效版本': 'v2', '附注': '',
    })
    const newRow = listEntries('traverse').items.find((r) => r['水平角'] === '95.5')!
    expect(runAction('traverse', newRow.id as number, '记录导线').ok).toBe(true)

    // 再次发起仍是同一张提交；此次已办结，采纳新整份结果。
    const retry = runAction('calc', 1, '执行计算')
    expect(retry.ok).toBe(true)
    expect(retry.state).toBe('done')
    expect(retry.operationId).toBe(operationId)

    const receipt = operationsForRow('calc', 1)[0]
    expect(receipt.id).toBe(operationId)
    expect(receipt.state).toBe('done')
    // 只采纳新批次，已撤回的旧观测不参与，不拼成累计。
    expect(adoptedObservations('TRAV-035').map((r) => Number(r.id))).toEqual([Number(newRow.id)])
    expect(receipt.evidence?.angleSum).toBeCloseTo(95.5, 1)
    expect(receipt.evidence?.observationIds).toEqual([Number(newRow.id)])
  })

  it('重新进入平差找到同一笔未办确认，并同步最新实际进度', () => {
    const submit = runAction('calc', 1, '执行计算')
    expect(submit.state).toBe('pending')
    const firstView = operationsForRow('calc', 1)[0]
    expect(firstView.liveProgress).toContain('待确认 1 条')

    // 另一页确认了观测：重进时是同一张单，进度已更新。
    runAction('traverse', 1, '记录导线')
    const reopened = operationsForRow('calc', 1)[0]
    expect(reopened.id).toBe(firstView.id)
    expect(reopened.state).toBe('pending')
    expect(reopened.liveProgress).toContain('已确认 1 条')
    expect(reopened.liveProgress).not.toContain('待确认')
  })

  it('报告提交时采用同一份实际受理的完整平差凭据', () => {
    runAction('traverse', 1, '记录导线')
    const calc = runAction('calc', 1, '执行计算')
    expect(calc.state).toBe('done')
    const calcReceipt = operationsForRow('calc', 1)[0]

    createEntry('report', {
      '项目名称': 'TRAV-035', '完成日期': '2026-12-09', '提交单位': '测绘院',
      '登记编号': 'REPT-035', '负责人': '赵', '生效版本': 'v1', '附注': '',
    })
    const reportId = listEntries('report').items[0].id as number
    runAction('report', reportId, '提交报告')

    const reportReceipt = operationsForRow('report', reportId)[0]
    expect(reportReceipt.calcReceiptId).toBe(calcReceipt.id)
    expect(reportReceipt.evidence?.version).toBe(calcReceipt.evidence?.version)
    expect(reportReceipt.evidence?.observationIds).toEqual([1])
  })

  it('旧报告所用的证据在观测变化后仍可回查', () => {
    runAction('traverse', 1, '记录导线')
    const oldCalc = runAction('calc', 1, '执行计算')
    expect(oldCalc.state).toBe('done')
    const oldEvidence = operationsForRow('calc', 1)[0].evidence!

    // 后续观测变化不影响已办结的旧凭据。
    saveRows('traverse', [
      traverseRow(1, 'TRAV-035', '100.5', '已确认'),
      traverseRow(2, 'TRAV-035', '50.0', '已确认'),
    ])
    const again = operationsForRow('calc', 1)[0]
    expect(again.evidence?.version).toBe(oldEvidence.version)
    expect(again.evidence?.observationIds).toEqual([1])
  })
})
