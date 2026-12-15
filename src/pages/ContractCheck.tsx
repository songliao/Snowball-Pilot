import { ledger, positionKey } from '../utils/portfolio'
import { findOmissions, type Omission } from '../utils/contractCheck'
import { useState, useEffect, useCallback, useMemo } from 'react'
import { Card, Button, Table, Tag, message, Empty, Spin, Modal, Input, DatePicker, InputNumber, Descriptions, Alert } from 'antd'
import { SearchOutlined, EyeOutlined, ExclamationCircleOutlined, EditOutlined, CheckCircleOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import dayjs from 'dayjs'
import { usePositionStore } from '../stores/positionStore'
import { useThemeStore } from '../stores/themeStore'
import { STATUS_MAP } from '../utils/format'
import type { PositionData, PriceData } from '../utils/calc'

type RemarkItem = Omit<Omission, 'type'> & (
  | { type: 'false_ko' | 'false_coupon' | 'false_ki' }
  | { type: 'ki_date'; markedDate: string }
)
type MissedItem = Omission | RemarkItem

function isOmission(item: MissedItem): item is Omission {
  return item.type === 'ko' || item.type === 'ki' || item.type === 'coupon'
}

const STRUCTURE_LABEL: Record<string, string> = { snowball: '雪球', phoenix: '凤凰' }

const EVENT_LABEL: Record<string, string> = {
  ko: '遗漏敲出',
  coupon: '遗漏派息',
  ki: '遗漏敲入',
  false_ko: '误记敲出',
  false_ki: '误记敲入',
  ki_date: '敲入日期不符',
  false_coupon: '误记派息',
}

// 安全解析可能双重编码的 JSON 字段（与 calc.ts 的 parseJsonField 保持一致）
function parseField(raw?: string): any {
  if (!raw) return null
  let v: any = raw
  for (let i = 0; i < 3; i++) {
    if (typeof v === 'string') {
      try { v = JSON.parse(v) } catch { break }
    } else break
  }
  return v
}

const fmtCny = (n: number) =>
  `¥${n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// 生成检查内容摘要，预填到备注，便于正式操作时参考
function buildCheckSummary(item: RemarkItem): string {
  const pos = item.position
  const lines = [
    `合约检查 · ${pos.contract_no || '—'}`,
    `结构：${STRUCTURE_LABEL[pos.structure_type || ''] || pos.structure_type || '—'}（${pos.underlying_code || '—'}）`,
    `事件：${EVENT_LABEL[item.type] || item.type}`,
    `观察日：${dayjs(item.date).format('YYYY-MM-DD')}`,
    `障碍价：${item.barrierPrice.toFixed(2)}（${item.barrier.toFixed(2)}%）`,
    `当日收盘价：${item.closePrice.toFixed(2)}`,
  ]
  if (pos.notional != null) lines.push(`名义本金：${pos.notional.toLocaleString('zh-CN')}`)

  // 金额：敲入事件给出最大亏损，派息事件给出派息金额，敲出事件给出敲出票息金额
  if (item.type === 'false_ki' || item.type === 'ki_date') {
    if (pos.notional != null) {
      const lossPct = (pos.max_loss_pct ?? 0) * 100
      const loss = pos.notional * (pos.max_loss_pct ?? 0)
      lines.push(`最大亏损：${fmtCny(loss)}（名义本金 × 最大亏损 ${lossPct.toFixed(2)}%）`)
    }
    if (item.type === 'ki_date') {
      lines.push(`敲入标记日：${item.markedDate || '（空）'}`)
      lines.push(`实际跌破日：${dayjs(item.date).format('YYYY-MM-DD')}（按行情与观察方式判定）`)
    }
  } else if (item.type === 'false_coupon' && pos.coupon_rate != null) {
    const div = 1 - (pos.income_dividend_pct ?? 0)
    const amount = pos.notional != null ? pos.notional * pos.coupon_rate * div : null
    const rateStr = `${(pos.coupon_rate * 100).toFixed(2)}%`
    if (amount != null) {
      const divStr = div !== 1 ? ` ×(1-收益分红 ${((pos.income_dividend_pct ?? 0) * 100).toFixed(2)}%)` : ''
      lines.push(`派息金额：${fmtCny(amount)}（名义本金 × 派息率 ${rateStr}${divStr}）`)
    } else {
      lines.push(`派息率：${rateStr}`)
    }
  }

  if (item.type === 'false_ko') {
    try {
      const koDates = parseField(pos.knock_out_dates)
      const koCoupons = parseField(pos.knock_out_coupons)
      if (Array.isArray(koDates) && Array.isArray(koCoupons)) {
        const idx = koDates.findIndex(
          (d: string) => dayjs(d).startOf('day').isSame(dayjs(item.date).startOf('day'))
        )
        const koRate = idx >= 0 ? koCoupons[idx] : koCoupons[koCoupons.length - 1]
        if (typeof koRate === 'number') {
          if (pos.notional != null && pos.trade_start_date) {
            const years = Math.max(dayjs(item.date).diff(dayjs(pos.trade_start_date), 'day') / 365, 0)
            const amount = pos.notional * koRate * (years || 1)
            lines.push(
              `敲出票息金额：${fmtCny(amount)}（名义本金 × 票息率 ${(koRate * 100).toFixed(2)}%${
                years ? ` × 持有 ${years.toFixed(2)} 年` : ''
              }）`
            )
          } else {
            lines.push(`敲出票息率：${(koRate * 100).toFixed(2)}%`)
          }
        }
      }
    } catch { /* 忽略金额解析异常，金额仅作备注参考 */ }
  }

  return lines.join('\n')
}

// 模块级持久状态
let savedResults: MissedItem[] = []
let savedCoverage: string[] = []
let savedChecked = false
let savedDataAsOf: string | null = null

export default function ContractCheck() {
  const navigate = useNavigate()
  const { fetchAll } = usePositionStore()
  const isDark = useThemeStore((s) => s.mode === 'dark')
  const [checking, setChecking] = useState(false)
  const [results, setResults] = useState<MissedItem[]>(savedResults)
  const [checked, setChecked] = useState(savedChecked)
  const [dataAsOf, setDataAsOf] = useState<string | null>(savedDataAsOf)
  const [verifyTarget, setVerifyTarget] = useState<Omission | null>(null)
  const [remarkTarget, setRemarkTarget] = useState<PositionData | null>(null)
  const [remarkValue, setRemarkValue] = useState('')
  const [remarkSaving, setRemarkSaving] = useState(false)

  const setResultsAndSave = (v: MissedItem[]) => { savedResults = v; setResults(v) }
  const setCheckedAndSave = (v: boolean) => { savedChecked = v; setChecked(v) }
  const setDataAsOfAndSave = (v: string | null) => { savedDataAsOf = v; setDataAsOf(v) }

  const [coverage, setCoverage] = useState<string[]>(savedCoverage)
  const gaps = new Set<string>()
  function findClosePrice(sortedPrices: PriceData[], target: dayjs.Dayjs): number | null {
    for (const sp of sortedPrices) {
      if (dayjs(sp.date).startOf('day').isSame(target)) return sp.price
    }
    gaps.add((sortedPrices[0]?.underlying_code || "") + " " + target.format("YYYY-MM-DD"))
    return null
  }

  const runCheck = useCallback(async (quiet = false) => {
    gaps.clear()
    savedCoverage = []
    setCoverage([])
    setChecking(true)
    setCheckedAndSave(false)
    setResultsAndSave([])

    try {
      await fetchAll()
      const all = usePositionStore.getState().positions
      const today = dayjs().startOf('day')
      const todayText = today.format('YYYY-MM-DD')

      if (!all.length) {
        message.info('没有合约')
        setCheckedAndSave(true)
        setChecking(false)
        return
      }

      const priceCache = new Map<string, PriceData[]>()
      let dataAsOfDay: dayjs.Dayjs | null = null
      const getPrices = async (code?: string): Promise<PriceData[]> => {
        if (!code) return []
        if (priceCache.has(code)) return priceCache.get(code)!
        try {
          const data = await window.api.prices.getByCode(code)
          const sorted = [...(data || [])].filter((p) => p.price != null && p.date).sort((a, b) => a.date.localeCompare(b.date))
          // 跟踪价格数据最新日期，用于「数据截止日期」提示
          for (const p of sorted) {
            const d = dayjs(p.date)
            if (!dataAsOfDay || d.isAfter(dataAsOfDay)) dataAsOfDay = d
          }
          priceCache.set(code, sorted)
          return sorted
        } catch { priceCache.set(code, []); return [] }
      }

      const missed: MissedItem[] = []

      // 敲入观察日收盘序列（升序、≤ 今天）：
      // - 到期观察：仅合约到期日（最后一个敲出观察日）；
      // - 每日观察：起息日（缺失则不限）以来已入库的每个行情日。
      const kiCloseSeries = (p: PositionData, sorted: PriceData[]): { date: string; closePrice: number }[] => {
        let kiKoDates: string[] = []
        try { kiKoDates = p.knock_out_dates ? JSON.parse(p.knock_out_dates) : [] } catch { /* skip */ }
        const rows: { date: string; closePrice: number }[] = []
        if (p.knock_in_observation === 'maturity') {
          const maturity = kiKoDates.length ? kiKoDates[kiKoDates.length - 1] : null
          if (!maturity) return rows
          const md = dayjs(maturity).startOf('day')
          if (md.isAfter(today)) return rows
          const close = findClosePrice(sorted, md)
          if (close != null) rows.push({ date: maturity, closePrice: close })
          return rows
        }
        const start = p.trade_start_date ? dayjs(p.trade_start_date).startOf('day') : null
        for (const sp of sorted) {
          const d = dayjs(sp.date).startOf('day')
          if (d.isAfter(today)) continue
          if (start && d.isBefore(start)) continue
          rows.push({ date: sp.date, closePrice: sp.price })
        }
        return rows
      }

      for (const pos of all) {
        const initialPrice = pos.initial_price
        if (initialPrice == null) continue
        const sortedPrices = await getPrices(pos.underlying_code)
        if (!sortedPrices.length) continue

        missed.push(...findOmissions(pos, sortedPrices, todayText, gaps))

        // 误记敲出：已敲出合约，但所有敲出观察日收盘价均未达标
        if (pos.status === 'knocked_out') {
          let koDates: string[] = [], koBarriers: number[] = []
          try {
            koDates = pos.knock_out_dates ? JSON.parse(pos.knock_out_dates) : []
            koBarriers = pos.knock_out_barriers ? JSON.parse(pos.knock_out_barriers) : []
          } catch { /* skip */ }

          if (koDates.length > 0) {
            let anyMet = false
            let complete = true
            let latestRef: { date: string; barrier: number; barrierPrice: number; closePrice: number } | null = null

            for (let i = 0; i < koDates.length; i++) {
              const koDate = dayjs(koDates[i]).startOf('day')
              // 含今天：收盘后今日敲出观察日即可参与误记核验
              if (!koDate.isValid() || koDate.isAfter(today)) continue
              const barrierPct = koBarriers[i] ?? koBarriers[koBarriers.length - 1]
              if (barrierPct == null) continue
              const barrierPrice = initialPrice * barrierPct / 100
              const closePrice = findClosePrice(sortedPrices, koDate)
              if (closePrice == null) { complete=false; continue }

              if (!latestRef || dayjs(koDates[i]).isAfter(dayjs(latestRef.date))) {
                latestRef = { date: koDates[i], barrier: barrierPct, barrierPrice, closePrice }
              }

              if (closePrice >= barrierPrice) {
                anyMet = true
                break
              }
            }

            if (complete && !anyMet && latestRef) {
              missed.push({ type: 'false_ko', position: pos, ...latestRef })
            }
          }
        }

        // 误记敲入 / 敲入日期核对（已标记敲入）：
        // 观察期内没有任何一日收盘 ≤ 障碍价 → 误记敲入；
        // 有跌破时核对敲入日期标记与实际跌破日是否一致（到期观察只认到期日）
        if (pos.status === 'knocked_in') {
          const kiBarrier = pos.knock_in_barrier
          if (kiBarrier != null && kiBarrier > 0) {
            const kiPrice = initialPrice * kiBarrier
            const series = kiCloseSeries(pos, sortedPrices)
            const firstHit = series.find((c) => c.closePrice <= kiPrice)
            if (!firstHit) {
              if (series.length > 0) {
                const latest = series[series.length - 1]
                missed.push({ type: 'false_ki', position: pos, date: latest.date, barrier: kiBarrier * 100, barrierPrice: kiPrice, closePrice: latest.closePrice })
              }
            } else {
              const marked = (pos.knock_in_date || '').trim()
              if (marked !== firstHit.date) {
                missed.push({ type: 'ki_date', position: pos, date: firstHit.date, barrier: kiBarrier * 100, barrierPrice: kiPrice, closePrice: firstHit.closePrice, markedDate: marked })
              }
            }
          }
        }

        // 误记派息：已记录派息但当日收盘价未达 barrier
        if (pos.structure_type === 'phoenix') {
          const couponBarrier = pos.coupon_barrier
          if (couponBarrier == null) continue
          const rows = ledger(pos)
          if (!rows) { gaps.add((pos.contract_no || pos.id) + " 派息待核"); continue }
          const paymentDates = rows.map(r => r.observation)
          for (const dateStr of paymentDates) {
            const pd = dayjs(dateStr).startOf('day')
            // 含今天：收盘后今日派息日即可参与误记核验
            if (!pd.isValid() || pd.isAfter(today)) continue
            const closePrice = findClosePrice(sortedPrices, pd)
            if (closePrice == null) continue
            const barrierPrice = initialPrice * couponBarrier
            if (closePrice < barrierPrice) {
              missed.push({
                type: 'false_coupon',
                position: pos,
                date: dateStr,
                barrier: couponBarrier * 100,
                barrierPrice,
                closePrice,
              })
            }
          }
        }
      }

      for (const p of all) if (!priceCache.get(p.underlying_code || '')?.length) gaps.add(p.underlying_code || '缺少标的')
      savedCoverage = [...gaps]
      setCoverage(savedCoverage)
      setResultsAndSave(missed)
      setCheckedAndSave(true)
      // 以全表最新行情日期为权威截止日期（优先），缺失时回退到本次检查覆盖到的价格日期
      const globalLatest = await window.api.prices.getLatestDate()
      setDataAsOfAndSave(globalLatest || (dataAsOfDay ? dayjs(dataAsOfDay).format('YYYY-MM-DD') : null))

      if (quiet) return
      if (missed.length === 0) {
        message.info(gaps.size ? '部分记录待核对' : '已检查数据未发现异常')
      } else {
        const koCount = missed.filter((m) => m.type === 'ko').length
        const cpCount = missed.filter((m) => m.type === 'coupon').length
        const kiCount = missed.filter((m) => m.type === 'ki').length
        const fkoCount = missed.filter((m) => m.type === 'false_ko').length
        const fkiCount = missed.filter((m) => m.type === 'false_ki').length
        const kdCount = missed.filter((m) => m.type === 'ki_date').length
        const fcpCount = missed.filter((m) => m.type === 'false_coupon').length
        const parts: string[] = []
        if (koCount) parts.push(`${koCount} 个遗漏敲出`)
        if (cpCount) parts.push(`${cpCount} 个遗漏派息`)
        if (kiCount) parts.push(`${kiCount} 个遗漏敲入`)
        if (fkoCount) parts.push(`${fkoCount} 个误记敲出`)
        if (fkiCount) parts.push(`${fkiCount} 个误记敲入`)
        if (kdCount) parts.push(`${kdCount} 个敲入日期不符`)
        if (fcpCount) parts.push(`${fcpCount} 个误记派息`)
        message.warning(`发现 ${parts.join('、')}`)
      }
    } catch (e) {
      message.error(quiet ? '标记已保存，刷新失败，请重新检查' : '检查过程出错，请重试')
      console.error(e)
    } finally {
      setChecking(false)
    }
  }, [fetchAll])

  // 进页面即加载数据截止日期，无需先跑检查
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const d = await window.api.prices.getLatestDate()
        if (!cancelled && d) setDataAsOfAndSave(d)
      } catch { /* 忽略：检查时可重新计算 */ }
    })()
    return () => { cancelled = true }
  }, [])

  // 点击「备注」：先弹窗让用户查看/补充，确认后再写入该合约 notes。
  // 预填检查内容（已有备注则追加去重），用户可在此基础上补充自己的备注。
  const openRemark = (item: RemarkItem) => {
    const pos = item.position
    const existing = (pos.notes || '').trim()
    const summary = buildCheckSummary(item)
    const value =
      existing && !existing.includes(summary.trim())
        ? `${existing}\n\n${summary}`
        : (existing || summary)
    setRemarkTarget(pos)
    setRemarkValue(value)
  }

  const saveRemark = async () => {
    if (!remarkTarget?.id) return
    setRemarkSaving(true)
    try {
      // 必须带上 structure_type，否则主进程默认落到 snowball 表，凤凰合约会写空（0 行受影响）
      const ok = await usePositionStore.getState().update(remarkTarget.id, {
        notes: remarkValue,
        structure_type: remarkTarget.structure_type,
      })
      if (ok) {
        // 同步本地 results 中该项的 notes，避免同会话再次点击重复追加
        setResultsAndSave(
          results.map((m) =>
            m.position.id === remarkTarget.id && m.position.structure_type === remarkTarget.structure_type
              ? { ...m, position: { ...m.position, notes: remarkValue } }
              : m
          )
        )
        message.success(`已写入合约 ${remarkTarget.contract_no || '#' + remarkTarget.id} 备注`)
        setRemarkTarget(null)
      } else {
        message.error('备注写入失败')
      }
    } catch (e) {
      console.error(e)
      message.error('备注写入失败')
    } finally {
      setRemarkSaving(false)
    }
  }

  const columns = [
    {
      title: '合约编号',
      key: 'contractNo',
      width: 130,
      render: (_: any, r: MissedItem) => (
        <span style={{ fontWeight: 600, fontFamily: 'monospace' }}>{r.position.contract_no || '—'}</span>
      )
    },
    {
      title: '结构类型',
      key: 'structure',
      width: 75,
      render: (_: any, r: MissedItem) => {
        const t = r.position.structure_type || ''
        return <Tag className={`structure-tag structure-tag--${t}`}>{STRUCTURE_LABEL[t] || t}</Tag>
      }
    },
    {
      title: '标的',
      key: 'code',
      width: 100,
      render: (_: any, r: MissedItem) => r.position.underlying_code || '—'
    },
    {
      title: '期初价',
      key: 'initial',
      width: 85,
      render: (_: any, r: MissedItem) => r.position.initial_price?.toFixed(2) ?? '—'
    },
    {
      title: '观察日',
      dataIndex: 'date',
      key: 'date',
      width: 110,
      render: (v: string) => dayjs(v).format('YYYY-MM-DD')
    },
    {
      title: '障碍价',
      key: 'barrier',
      width: 110,
      render: (_: any, r: MissedItem) => (
        <span>
          <span style={{ fontSize: 11, opacity: 0.5, marginRight: 4 }}>
            {r.type === 'ko' || r.type === 'false_ko' ? '敲出' : r.type === 'ki' || r.type === 'false_ki' || r.type === 'ki_date' ? '敲入' : '派息'}
          </span>
          {r.barrierPrice.toFixed(2)}
          <span style={{ fontSize: 11, opacity: 0.4, marginLeft: 4 }}>{r.barrier.toFixed(2)}%</span>
        </span>
      )
    },
    {
      title: '当日收盘价',
      dataIndex: 'closePrice',
      key: 'close',
      width: 95,
      // 注意 antd Table render 签名是 (value, record, index)：第二个参数才是行记录，
      // 此前写成三参 (v, _, r) 导致 r 实际是 index，误记行的红色标注从未生效
      render: (v: number, r: MissedItem) => {
        const isFalse = r.type === 'false_ko' || r.type === 'false_ki' || r.type === 'ki_date' || r.type === 'false_coupon'
        return (
          <span style={{ color: isFalse ? '#ef4444' : '#22c55e', fontWeight: 600 }}>{v.toFixed(2)}</span>
        )
      }
    },
    {
      title: '合约状态',
      key: 'status',
      width: 85,
      render: (_: any, r: MissedItem) => {
        const s = r.position.status || ''
        const info = STATUS_MAP[s]
        return (
          <div>
            <Tag className={`status-tag status-tag--${s}`}>{info?.label || s}</Tag>
            {/* 敲入日期不符：状态标签下方补一行标记日期 */}
            {r.type === 'ki_date' && (
              <div style={{ fontSize: 11, opacity: 0.65, marginTop: 2 }}>
                标记 {r.markedDate || '（空）'}
              </div>
            )}
          </div>
        )
      }
    },
    {
      title: '操作',
      key: 'action',
      width: 150,
      render: (_: any, r: MissedItem) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <Button
            type="text" size="small" className="icon-btn" title="查看合约"
            onClick={() => navigate(`/positions/${r.position.structure_type}/${r.position.id}`, { state: { from: '/contract-check' } })}
          >
            <span className="nav-icon-circle"><EyeOutlined /></span>
          </Button>
          {isOmission(r) ? (
            <Button type="link" size="small" icon={<CheckCircleOutlined />} onClick={() => setVerifyTarget(r)}>
              核验并标记
            </Button>
          ) : (
            <Button
              type="text" size="small" className="icon-btn" title="备注：查看/补充后写入"
              onClick={() => openRemark(r)}
            >
              <span className="nav-icon-circle"><EditOutlined /></span>
            </Button>
          )}
        </div>
      )
    }
  ]

  const koResults = useMemo(() => results.filter((r) => r.type === 'ko'), [results])
  const couponResults = useMemo(() => results.filter((r) => r.type === 'coupon'), [results])
  const kiResults = useMemo(() => results.filter((r) => r.type === 'ki'), [results])
  const falseKoResults = useMemo(() => results.filter((r) => r.type === 'false_ko'), [results])
  const falseKiResults = useMemo(() => results.filter((r) => r.type === 'false_ki'), [results])
  const kiDateResults = useMemo(() => results.filter((r) => r.type === 'ki_date'), [results])
  const falseCouponResults = useMemo(() => results.filter((r) => r.type === 'false_coupon'), [results])

  const mutedText = isDark ? 'rgba(244,244,245,0.5)' : 'rgba(30,30,34,0.5)'

  return (
    <div>
      <div className="page-header" style={{ marginBottom: 8 }}>
        <h2>合约检查</h2>
      </div>
      <div style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Button
          className="toolbar-btn"
          icon={<span className="nav-icon-circle nav-icon-circle--add"><SearchOutlined /></span>}
          loading={checking}
          onClick={() => runCheck()}
        >
          开始检查
        </Button>
        {dataAsOf && (
          <span style={{ fontSize: 12, color: mutedText }}>
            价格数据截至 <b style={{ color: isDark ? 'rgba(244,244,245,0.85)' : 'rgba(30,30,34,0.85)' }}>{dataAsOf}</b>
            {dayjs(dataAsOf).isSame(dayjs(), 'day')
              ? '（今日已入库，含今日观察日）'
              : '（今日数据未入库，缺失观察日单独列出）'}
          </span>
        )}
      </div>

      {!!coverage.length && <p role="status">行情不足或记录待核 · {coverage.join('、')}　<Button onClick={() => navigate('/instruments')}>补充行情</Button></p>}
      {!checked && !checking ? (
        <Card className="glass-card" variant="borderless">
          <Empty
            description={
              <span style={{ color: mutedText }}>
                点击「开始检查」扫描所有合约，<br />
                自动比对历史价格与障碍价，发现遗漏/误记的敲出、敲入与派息信号
              </span>
            }
          />
        </Card>
      ) : checking ? (
        <Card className="glass-card" variant="borderless" style={{ textAlign: 'center', padding: 40 }}>
          <Spin size="large" />
          <p style={{ marginTop: 16, color: mutedText }}>正在检查合约...</p>
        </Card>
      ) : results.length === 0 ? (
        <Card className="glass-card" variant="borderless">
          <Empty
            image={<ExclamationCircleOutlined style={{ fontSize: 48, color: '#22c55e' }} />}
            description="可核对的数据中未发现异常"
          />
        </Card>
      ) : (
        <>
          {koResults.length > 0 && (
            <Card className="glass-card" variant="borderless" style={{ marginBottom: 16 }}>
              <div style={{ marginBottom: 12, fontSize: 13, color: mutedText }}>
                <Tag color="green" style={{ marginRight: 8 }}>遗漏敲出</Tag>
                共 <span style={{ color: '#ef4444', fontWeight: 600 }}>{koResults.length}</span> 条：
                以下观察日标的价格达到敲出障碍价但未标记敲出
              </div>
              <Table
                dataSource={koResults}
                columns={columns}
                rowKey={(r) => `ko-${r.position.structure_type}-${r.position.id}-${r.date}`}
                size="middle"
                pagination={false}
                scroll={{ x: 940 }}
              />
            </Card>
          )}
          {kiResults.length > 0 && (
            <Card className="glass-card" variant="borderless" style={{ marginBottom: 16 }}>
              <div style={{ marginBottom: 12, fontSize: 13, color: mutedText }}>
                <Tag color="volcano" style={{ marginRight: 8 }}>遗漏敲入</Tag>
                共 <span style={{ color: '#ef4444', fontWeight: 600 }}>{kiResults.length}</span> 条：
                以下观察日收盘价触及或低于敲入障碍价，但未标记敲入
              </div>
              <Table
                dataSource={kiResults}
                columns={columns}
                rowKey={(r) => `ki-${r.position.structure_type}-${r.position.id}-${r.date}`}
                size="middle"
                pagination={false}
                scroll={{ x: 940 }}
              />
            </Card>
          )}
          {couponResults.length > 0 && (
            <Card className="glass-card" variant="borderless" style={{ marginBottom: 16 }}>
              <div style={{ marginBottom: 12, fontSize: 13, color: mutedText }}>
                <Tag color="blue" style={{ marginRight: 8 }}>遗漏派息</Tag>
                共 <span style={{ color: '#ef4444', fontWeight: 600 }}>{couponResults.length}</span> 条：
                以下观察日标的价格达到派息障碍价但未记录派息
              </div>
              <Table
                dataSource={couponResults}
                columns={columns}
                rowKey={(r) => `cp-${r.position.structure_type}-${r.position.id}-${r.date}`}
                size="middle"
                pagination={false}
                scroll={{ x: 940 }}
              />
            </Card>
          )}
          {falseKoResults.length > 0 && (
            <Card className="glass-card" variant="borderless" style={{ marginBottom: 16 }}>
              <div style={{ marginBottom: 12, fontSize: 13, color: mutedText }}>
                <Tag color="red" style={{ marginRight: 8 }}>误记敲出</Tag>
                共 <span style={{ color: '#ef4444', fontWeight: 600 }}>{falseKoResults.length}</span> 条：
                以下合约已标记为敲出，但所有敲出观察日收盘价均未达到障碍价
              </div>
              <Table
                dataSource={falseKoResults}
                columns={columns}
                rowKey={(r) => `fko-${r.position.structure_type}-${r.position.id}-${r.date}`}
                size="middle"
                pagination={false}
                scroll={{ x: 940 }}
              />
            </Card>
          )}
          {falseKiResults.length > 0 && (
            <Card className="glass-card" variant="borderless" style={{ marginBottom: 16 }}>
              <div style={{ marginBottom: 12, fontSize: 13, color: mutedText }}>
                <Tag color="purple" style={{ marginRight: 8 }}>误记敲入</Tag>
                共 <span style={{ color: '#ef4444', fontWeight: 600 }}>{falseKiResults.length}</span> 条：
                以下合约已标记为敲入，但观察期内收盘价均未跌破敲入障碍价
              </div>
              <Table
                dataSource={falseKiResults}
                columns={columns}
                rowKey={(r) => `fki-${r.position.structure_type}-${r.position.id}-${r.date}`}
                size="middle"
                pagination={false}
                scroll={{ x: 940 }}
              />
            </Card>
          )}
          {kiDateResults.length > 0 && (
            <Card className="glass-card" variant="borderless" style={{ marginBottom: 16 }}>
              <div style={{ marginBottom: 12, fontSize: 13, color: mutedText }}>
                <Tag color="gold" style={{ marginRight: 8 }}>敲入日期不符</Tag>
                共 <span style={{ color: '#ef4444', fontWeight: 600 }}>{kiDateResults.length}</span> 条：
                以下已敲入合约的敲入日期标记与实际跌破障碍价的观察日不一致
              </div>
              <Table
                dataSource={kiDateResults}
                columns={columns}
                rowKey={(r) => `kid-${r.position.structure_type}-${r.position.id}-${r.date}`}
                size="middle"
                pagination={false}
                scroll={{ x: 940 }}
              />
            </Card>
          )}
          {falseCouponResults.length > 0 && (
            <Card className="glass-card" variant="borderless">
              <div style={{ marginBottom: 12, fontSize: 13, color: mutedText }}>
                <Tag color="orange" style={{ marginRight: 8 }}>误记派息</Tag>
                共 <span style={{ color: '#ef4444', fontWeight: 600 }}>{falseCouponResults.length}</span> 条：
                以下派息日已记录派息，但当日收盘价未达到派息障碍价
              </div>
              <Table
                dataSource={falseCouponResults}
                columns={columns}
                rowKey={(r) => `fcp-${r.position.structure_type}-${r.position.id}-${r.date}`}
                size="middle"
                pagination={false}
                scroll={{ x: 940 }}
              />
            </Card>
          )}
        </>
      )}

      {verifyTarget && (
        <VerificationModal
          issue={verifyTarget}
          pending={verifyTarget.type === 'ko' ? results.filter(r =>
            isOmission(r) && positionKey(r.position) === positionKey(verifyTarget.position) &&
            r !== verifyTarget && r.date <= verifyTarget.date
          ).sort((a, b) => a.date.localeCompare(b.date)) : []}
          onCancel={() => setVerifyTarget(null)}
          onSaved={() => {
            setVerifyTarget(null)
            void runCheck(true)
          }}
        />
      )}

      <Modal
        className="solid-modal"
        title={`备注 · ${remarkTarget?.contract_no || '—'}`}
        open={!!remarkTarget}
        onCancel={() => setRemarkTarget(null)}
        onOk={saveRemark}
        confirmLoading={remarkSaving}
        okText="保存"
        cancelText="取消"
      >
        <Input.TextArea
          rows={6}
          value={remarkValue}
          onChange={(e) => setRemarkValue(e.target.value)}
          placeholder="检查内容已预填，可查看并补充你自己的备注，保存后写入合约"
        />
      </Modal>
    </div>
  )
}

const MARK_ACTION = { ki: '标记敲入', ko: '标记敲出', coupon: '登记派息' }

function VerificationModal({ issue, pending, onCancel, onSaved }: {
  issue: Omission
  pending: MissedItem[]
  onCancel: () => void
  onSaved: () => void
}) {
  const { position: pos, type, date, barrierPrice, closePrice } = issue
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [amount, setAmount] = useState<number | null>(null)
  const [payment, setPayment] = useState<dayjs.Dayjs | null>(dayjs())
  const coupon = type === 'coupon'
  const payable = coupon && pos.notional && pos.coupon_rate
    ? pos.notional * pos.coupon_rate * (1 - (pos.income_dividend_pct ?? 0)) : null
  const invalid = coupon && (amount == null || amount < 0 || !payment ||
    payment.isBefore(date, 'day') || payment.isAfter(dayjs(), 'day'))

  const confirm = async () => {
    if (saving || invalid) return
    setSaving(true)
    try {
      const failure = await window.api.positions.verifyOmission({
        issue, amount, payment: coupon ? payment?.format('YYYY-MM-DD') : undefined
      })
      if (failure) {
        setError(failure)
        setSaving(false)
        return
      }
      message.success(`${pos.contract_no || pos.product_name || pos.underlying_code} · ${date} 已${MARK_ACTION[type]}`)
      onSaved()
    } catch {
      setError('登记失败，请重试')
      setSaving(false)
    }
  }

  return (
    <Modal
      className="solid-modal" open title={`核验并标记 · ${EVENT_LABEL[type]}`}
      onCancel={onCancel} onOk={confirm} okText={`确认${MARK_ACTION[type]}`} cancelText="取消"
      confirmLoading={saving} okButtonProps={{ disabled: invalid || saving }} cancelButtonProps={{ disabled: saving }}
      closable={!saving} keyboard={!saving} mask={{ closable: false }}
    >
      <Descriptions column={1} size="small" style={{ marginBlock: 16 }}>
        <Descriptions.Item label="合约">{pos.contract_no || pos.product_name || '—'} · {STRUCTURE_LABEL[pos.structure_type || '']} · {pos.underlying_code}</Descriptions.Item>
        <Descriptions.Item label="观察日">{date}</Descriptions.Item>
        <Descriptions.Item label="收盘价与障碍价">
          <b>{closePrice.toFixed(2)} {type === 'ki' ? '≤' : '≥'} {barrierPrice.toFixed(2)}</b>（{issue.barrier.toFixed(2)}%）
        </Descriptions.Item>
        {!coupon && <Descriptions.Item label="合约状态">
          {STATUS_MAP[pos.status || '']?.label} → {type === 'ki' ? '已敲入' : '已敲出'}（{date}）
        </Descriptions.Item>}
        {payable != null && <Descriptions.Item label="预计派息">{fmtCny(payable)}</Descriptions.Item>}
      </Descriptions>
      {pending.length > 0 && (
        <Alert type="warning" showIcon title="建议先核对以下遗漏，敲出了结后将停止检查该合约的遗漏"
          description={<div style={{ maxHeight: 96, overflowY: 'auto' }}>
            {pending.map(r => <div key={r.type + r.date}>{r.date} · {EVENT_LABEL[r.type]}</div>)}
          </div>} />
      )}
      {coupon && (
        <>
          <label htmlFor="payment-day">实际到账日</label>
          <DatePicker id="payment-day" value={payment} onChange={setPayment} allowClear={false}
            disabledDate={d => d.isBefore(date, 'day') || d.isAfter(dayjs(), 'day')}
            style={{ width: '100%', marginBlock: '6px 14px' }} />
        </>
      )}
      {type !== 'ki' && (
        <div style={{ marginTop: 12 }}>
          <label htmlFor="verified-amount">{coupon ? '实际到账金额（元）' : '实际净收益（元）'}</label>
          <InputNumber id="verified-amount" value={amount} onChange={setAmount} precision={2}
            min={coupon ? 0 : undefined} style={{ width: '100%', marginTop: 6 }}
            placeholder={coupon ? '请按实际到账金额填写' : '亏损填负数，待结算留空'} />
        </div>
      )}
      {error && <Alert role="alert" type="error" showIcon title={error} style={{ marginTop: 12 }} />}
    </Modal>
  )
}
