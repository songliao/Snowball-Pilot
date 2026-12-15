import dayjs from 'dayjs'
import { findOmissions, validDay, type Verification } from '../../src/utils/contractCheck'
import { encodeLedger, ledger } from '../../src/utils/portfolio'
import type { PositionData, PriceData } from '../../src/types/position'
import { execute, getDatabase, queryAll, queryOne } from './index'
import { colsForType, tableForType } from './schema'

// 同步执行，避免核验和写入之间被其他 IPC 操作打断。持仓和事件必须同时成功。
export function verifyOmission({ issue, amount, payment }: Verification): string | null {
  const { id, structure_type: structure } = issue.position
  const stale = '合约或行情已变化，请重新检查后再标记'
  if (!id || (structure !== 'snowball' && structure !== 'phoenix')) return stale
  const table = tableForType(structure)
  const pos = queryOne<PositionData>(`SELECT *, ? AS structure_type FROM ${table} WHERE id = ?`, [structure, id])
  if (!pos || !colsForType(structure).every(field => {
    const key = field as keyof PositionData
    return pos[key] === issue.position[key]
  })) return stale
  const today = dayjs().format('YYYY-MM-DD')
  const prices = queryAll<Pick<PriceData, 'date' | 'price'>>(
    'SELECT date, price FROM price_history WHERE underlying_code = ? ORDER BY date', [pos.underlying_code]
  )
  const match = findOmissions(pos, prices, today).find(row =>
    row.type === issue.type && row.date === issue.date && row.closePrice === issue.closePrice &&
    row.barrierPrice === issue.barrierPrice && row.barrier === issue.barrier)
  if (!match) return stale

  const { type, date } = match
  let fields: string
  let values: unknown[]
  let event: [string, string, string]
  if (type === 'ki') {
    fields = "status = 'knocked_in', is_ki = 1, knock_in_date = ?"
    values = [date]
    event = ['knock_in', date, '敲入登记']
  } else if (type === 'ko') {
    if (amount !== null && !Number.isFinite(amount)) return '请核对实际净收益'
    fields = "status = 'knocked_out', termination_date = ?, termination_payoff = ?"
    values = [date, amount]
    event = ['knock_out', date, '敲出了结 · ' + (amount === null ? '待结算' : amount.toFixed(2) + ' 元')]
  } else {
    const rows = ledger(pos)
    if (!rows || !validDay(payment) || payment < date || payment > today ||
        amount == null || !Number.isFinite(amount) || amount < 0) return '请核对实际到账日期及金额'
    const paid = amount.toFixed(2)
    const data = encodeLedger([...rows, { observation: date, payment, amount: paid }])
    fields = 'coupon_observations = ?, coupon_payment_dates = ?, coupon_received = ?'
    values = [data.coupon_observations, data.coupon_payment_dates, data.coupon_received]
    event = ['dividend', payment, date + ' 期派息 ' + paid + ' 元']
  }

  const db = getDatabase()
  db.run('BEGIN')
  try {
    execute(`UPDATE ${table} SET ${fields}, updated_at = datetime('now','localtime') WHERE id = ?`, [...values, id])
    execute('INSERT INTO events (position_id, structure_type, event_type, event_date, description) VALUES (?, ?, ?, ?, ?)',
      [id, structure, event[0], event[1], '合约检查 · ' + event[2]])
    db.run('COMMIT')
    return null
  } catch (error) {
    db.run('ROLLBACK')
    throw error
  }
}
