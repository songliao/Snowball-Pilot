import dayjs from 'dayjs'
import type { PositionData, PriceData } from '../types/position'
import { ledger } from './portfolio'

export interface Omission {
  type: 'ko' | 'ki' | 'coupon'
  position: PositionData
  date: string
  barrier: number
  barrierPrice: number
  closePrice: number
}

export interface Verification {
  issue: Omission
  amount: number | null
  payment?: string
}

function array(raw?: string): unknown[] {
  try {
    const values = JSON.parse(raw || '[]')
    return Array.isArray(values) ? values : []
  } catch { return [] }
}

export function validDay(date: unknown): date is string {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && dayjs(date).format('YYYY-MM-DD') === date
}

type Close = Pick<PriceData, 'date' | 'price'>

// 扫描和确认时复用同一套判定。行情按日期升序，敲入只取首次触及日。
export function findOmissions(
  pos: PositionData, sorted: Close[], today: string, gaps?: Set<string>
): Omission[] {
  const initial = pos.initial_price
  if ((pos.status !== 'active' && pos.status !== 'knocked_in') || !initial || initial <= 0) return []
  const result: Omission[] = []
  const closes = new Map<string, number>()
  for (const { date, price } of sorted) {
    if (date <= today && Number.isFinite(price) && price > 0) closes.set(date, price)
  }
  const check = (type: Omission['type'], date: unknown, barrier: number, barrierPrice: number) => {
    if (!validDay(date) || date > today || !Number.isFinite(barrierPrice) || barrierPrice < 0) return
    const closePrice = closes.get(date)
    if (closePrice == null) {
      gaps?.add((pos.underlying_code || '') + ' ' + date)
    } else if (type === 'ki' ? closePrice <= barrierPrice : closePrice >= barrierPrice) {
      result.push({ type, position: pos, date, barrier, barrierPrice, closePrice })
    }
  }

  const dates = array(pos.knock_out_dates)
  const barriers = array(pos.knock_out_barriers)
  dates.forEach((date, index) => {
    const pct = barriers[index] ?? barriers[barriers.length - 1]
    if (typeof pct === 'number' || (typeof pct === 'string' && pct.trim())) {
      check('ko', date, Number(pct), initial * Number(pct) / 100)
    }
  })

  if (pos.status === 'active' && !pos.is_ki && pos.knock_in_barrier) {
    const price = initial * pos.knock_in_barrier
    const date = pos.knock_in_observation === 'maturity'
      ? dates[dates.length - 1]
      : sorted.find(row => row.date >= (pos.trade_start_date || '') && row.price > 0 && row.price <= price)?.date
    check('ki', date, pos.knock_in_barrier * 100, price)
  }

  if (pos.structure_type === 'phoenix' && pos.coupon_barrier != null) {
    const rows = ledger(pos)
    if (!rows) {
      gaps?.add((pos.contract_no || pos.id) + ' 派息待核')
    } else {
      const paid = new Set(rows.map(r => r.observation))
      for (const date of array(pos.coupon_dates)) {
        if (typeof date === 'string' && !paid.has(date)) {
          check('coupon', date, pos.coupon_barrier * 100, initial * pos.coupon_barrier)
        }
      }
    }
  }
  return result
}
