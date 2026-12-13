import type { PositionData } from '../types/position'

export const positionKey = (p: PositionData) => (p.structure_type || 'snowball') + ':' + p.id
export const alertKey = (a: { structureType: string; id: number }) => a.structureType + ':' + a.id
export const settled = (p: PositionData) => ['knocked_out','matured'].includes(p.status || '')

function values(raw?: string): string[] {
  const data = JSON.parse(raw || '[]')
  if (!Array.isArray(data)) throw Error()
  return data.map(v => String(v).trim())
}

export type Receipt = { observation: string; payment: string; amount: string }

// Only a matching observation or an explicit period is safe to associate with a payment.
export function ledger(p: PositionData): Receipt[] | null {
  try {
    const dates = values(p.coupon_dates)
    const payments = values(p.coupon_payment_dates)
    const periods = values(p.coupon_observations)
    const amounts = values(p.coupon_received)
    const indexed = dates.filter((_, i) => amounts[i])
    const sparse = !periods.length && amounts.length === dates.length &&
      (!payments.length || payments.length === indexed.length && payments.every((v,i) => v === indexed[i]))
    const keys = periods.length ? periods : sparse ? indexed : payments
    const paid = sparse ? amounts.filter(Boolean) : amounts
    if (new Set(keys).size !== keys.length || keys.length !== paid.length ||
        (!sparse && keys.length !== payments.length)) return null
    const rows = keys.map((observation, i) => ({ observation, payment: payments[i] || '', amount: paid[i] }))
    return rows.every(r => dates.includes(r.observation) && r.amount && Number.isFinite(+r.amount) && +r.amount >= 0 &&
      (!r.payment || r.payment >= r.observation)) ? rows : null
  } catch { return null }
}

export function encodeLedger(rows: Receipt[]) {
  const sorted = [...rows].sort((a,b) => a.observation.localeCompare(b.observation))
  return {
    coupon_observations: JSON.stringify(sorted.map(r => r.observation)),
    coupon_payment_dates: JSON.stringify(sorted.map(r => r.payment)),
    coupon_received: JSON.stringify(sorted.map(r => r.amount))
  }
}

export function schedule(p: PositionData) {
  const safe = (raw?: string) => { try { return values(raw) } catch { return [] } }
  const bars = safe(p.knock_out_barriers)
  return [
    ...safe(p.knock_out_dates).map((date,i) => ({ date, kind: '敲出', level: Number(p.initial_price) * Number(bars[i]) / 100 })),
    ...safe(p.coupon_dates).map(date => ({ date, kind: '派息', level: Number(p.initial_price) * Number(p.coupon_barrier) }))
  ].sort((a,b) => a.date.localeCompare(b.date))
}

export function distance(price?: number, level?: number, ki = false) {
  if (!price || price <= 0 || !level || level <= 0) return '—'
  const gap = (level / price - 1) * 100
  const pct = Math.abs(gap).toFixed(2) + '%'
  if (gap === 0) return '恰在障碍线'
  return gap > 0 ? (ki ? '低于 ' : '还需上涨 ') + pct : (ki ? '安全垫 ' : '高于 ') + pct
}

export function cushionBucket(p: PositionData, price?: number) {
  if (p.status === 'knocked_in') return '已敲入'
  if (!price || !p.initial_price || !p.knock_in_barrier) return '缺少数据'
  const cushion = 1 - p.initial_price * p.knock_in_barrier / price
  return cushion <= 0 ? '触及或低于障碍' : cushion <= .05 + Number.EPSILON ? '0–5%' : cushion <= .1 + Number.EPSILON ? '5–10%' : '10%以上'
}
