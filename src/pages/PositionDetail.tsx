import { useEffect, useState, useMemo } from 'react'
import { useParams, useNavigate, useLocation } from 'react-router-dom'
import {
  Tabs, Select, Card, Tag, Button, Space, message, Row, Col, Popconfirm, Modal, DatePicker, InputNumber, Spin, Result
} from 'antd'
import {
  ArrowLeftOutlined, EditOutlined, SyncOutlined,
  WarningOutlined, DollarOutlined, ClockCircleOutlined, RollbackOutlined,
  PlusOutlined, GiftOutlined, BarChartOutlined, ProfileOutlined, CheckOutlined,
  CopyOutlined
} from '@ant-design/icons'
import dayjs from 'dayjs'
import { usePositionStore } from '../stores/positionStore'
import { useMarketStore } from '../stores/marketStore'
import { computeKnockOutProfit, type PositionData } from '../utils/calc'
import { makeContractText } from '../utils/contractParser'
import { formatDate, STATUS_MAP } from '../utils/format'
import PositionForm from './PositionForm'
import { ledger, encodeLedger, distance } from '../utils/portfolio'
import ObservationPlan from '../components/ObservationPlan'
import PositionDiagram from '../components/PositionDiagram'

function parseJsonArray<T>(s: string | null | undefined): T[] {
  if (!s) return []
  try {
    const v = JSON.parse(s)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

// 复制单笔合约为两端互通的要素文本：iOS / 桌面端各自的「导入交易」均可粘贴解析回填
function copyContract(pos: PositionData) {
  const text = makeContractText(pos)
  // Electron 渲染层可能非安全上下文（navigator.clipboard 不可用），textarea + execCommand 兜底
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  const ok = document.execCommand('copy')
  document.body.removeChild(textarea)
  if (ok) {
    message.success('已复制合约文本，可在另一端「导入交易」中粘贴')
  } else {
    message.error('复制失败，请手动复制')
  }
}

export default function PositionDetail() {
  const { id, type } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const { current, fetchById, updateStatus, update, events, fetchEvents, addEvent } = usePositionStore()
  const { quoteInfo, failed, latestPrices, prices, fetchLatestPrice, fetchRemotePrice, fetchPriceHistory } = useMarketStore()
  const [kiModalOpen, setKiModalOpen] = useState(false)
  const [kiDate, setKiDate] = useState<dayjs.Dayjs | null>(dayjs())
  const [panel,setPanel] = useState('plan')
  const [endModalOpen, setEndModalOpen] = useState(false)
  const [endAction, setEndAction] = useState<'knocked_out' | 'matured'>('knocked_out')
  const [endDate, setEndDate] = useState<dayjs.Dayjs | null>(dayjs())
  const [endPayoff, setEndPayoff] = useState<number | null>(null)
  const [couponModalOpen, setCouponModalOpen] = useState(false)
  const [couponDate, setCouponDate] = useState<dayjs.Dayjs | null>(dayjs())
  const [period, setPeriod] = useState<string>()
  const [couponAmount, setCouponAmount] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!id) return
    setLoading(true)
    setError(null)
    fetchById(Number(id), type)
      .then(() => setLoading(false))
      .catch((e: unknown) => {
        setLoading(false)
        setError(e instanceof Error ? e.message : String(e))
      })
  }, [id, type])

  useEffect(() => {
    if (current?.underlying_code) {
      fetchLatestPrice(current.underlying_code)
      fetchPriceHistory(current.underlying_code)
      if(current.id) fetchEvents(current.id,current.structure_type)
    }
  }, [current])

  const priceSeries = useMemo(
    () => (current?.underlying_code ? prices[current.underlying_code] || [] : []),
    [current, prices]
  )
  const tradingDays = useMemo(() => new Set(priceSeries.map((p) => dayjs(p.date).format('YYYY-MM-DD'))), [priceSeries])

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 300, flexDirection: 'column', gap: 16 }}>
        <Spin size="large" />
        <span style={{ color: 'rgba(0,0,0,0.45)', fontSize: 14 }}>加载中...</span>
      </div>
    )
  }

  if (error || !current) {
    return (
      <Result
        status="error"
        title="加载失败"
        subTitle={error || '未找到该持仓数据'}
        extra={
          <Button type="primary" onClick={() => navigate(-1)}>
            返回
          </Button>
        }
      />
    )
  }

  const pos = { ...current, underlying_code: current.underlying_code || "", structure_type: current.structure_type || "snowball", status: current.status || "active" }
  const today = dayjs().startOf('day')
  const currentPrice = latestPrices[pos.underlying_code]
  const disabledDate = (d: dayjs.Dayjs) => d.isAfter(today, 'day') || !tradingDays.has(d.format('YYYY-MM-DD'))
  const changePct = (() => {
    if (priceSeries.length >= 2) {
      const last = priceSeries[priceSeries.length - 1]
      const prev = priceSeries[priceSeries.length - 2]
      if (prev.price) return ((last.price - prev.price) / prev.price) * 100
    }
    return null
  })()
  const up = changePct != null ? changePct >= 0 : true
  const color = up ? '#ef4444' : '#22c55e'
  const koDates = parseJsonArray<string>(pos.knock_out_dates)
  const koBarriers = parseJsonArray<number>(pos.knock_out_barriers)
  const koCoupons = parseJsonArray<number>(pos.knock_out_coupons)
  // 今天及之后（含今天）最近的敲出观察日，及其对应障碍价与票息；过去的观察日不计入
  let nearestKoIdx = -1
  let nearestKoDiff = Infinity
  koDates.forEach((d, i) => {
    const date = dayjs(d).startOf('day')
    if (date.isBefore(today)) return
    const diff = date.diff(today, 'day')
    if (diff < nearestKoDiff) {
      nearestKoDiff = diff
      nearestKoIdx = i
    }
  })
  const nearestKoDate = nearestKoIdx >= 0 ? koDates[nearestKoIdx] : null
  const nearestKoBarrier = nearestKoIdx >= 0 ? koBarriers[nearestKoIdx] : null
  const nearestKoCoupon = nearestKoIdx >= 0 ? koCoupons[nearestKoIdx] : null
  const nearestKoBarrierPrice =
    nearestKoBarrier != null && pos.initial_price
      ? pos.initial_price * (nearestKoBarrier / 100)
      : null
  // 剩余自然日（不含当天）：从明天起到最近敲出观察日的天数
  const koRemainingDays =
    nearestKoDate != null
      ? Math.max(0, dayjs(nearestKoDate).startOf('day').diff(dayjs().startOf('day'), 'day'))
      : null
  // 点位差距：敲出观察点位 / 现价 - 1；负=已在敲出线上，正=还需的涨幅
  const koGapPct =
    nearestKoBarrierPrice != null && currentPrice
      ? (nearestKoBarrierPrice / currentPrice - 1) * 100
      : null
  // 敲出收益 = 票息 + 返息 - 交易费用
  const koProfit =
    pos.notional != null && nearestKoDate
      ? computeKnockOutProfit({
          notional: pos.notional,
          couponPct: nearestKoCoupon ?? 0,
          tradeStartDate: pos.trade_start_date || "",
          koObservationDate: dayjs(nearestKoDate).format('YYYY-MM-DD'),
          accrualBasis: pos.accrual_basis === "one" ? "one" : "both",
          accrualSettleTplus: pos.accrual_settle_tplus ?? 0,
          rebateAnnualPct: pos.rebate_annual_pct ?? 0,
          rebateAbsFrontPct: pos.rebate_absolute_front_pct ?? 0,
          rebateAbsBackPct: pos.rebate_absolute_back_pct ?? 0,
          absFeePct: pos.abs_fee_pct ?? 0,
          annualFeePct: pos.annual_fee_pct ?? 0,
          incomeDividendPct: pos.income_dividend_pct ?? 0
        })
      : null
  const statusInfo = STATUS_MAP[pos.status] || { label: pos.status, color: 'default' }

  // 凤凰：最近派息观察日，及其对应障碍价与派息率
  const isPhoenix = pos.structure_type === 'phoenix'
  const couponDates = parseJsonArray<string>(pos.coupon_dates)
  let nearestCpnIdx = -1
  let nearestCpnDiff = Infinity
  couponDates.forEach((d, i) => {
    const date = dayjs(d).startOf('day')
    if (date.isBefore(today)) return
    const diff = date.diff(today, 'day')
    if (diff < nearestCpnDiff) {
      nearestCpnDiff = diff
      nearestCpnIdx = i
    }
  })
  const nearestCpnDate = nearestCpnIdx >= 0 ? couponDates[nearestCpnIdx] : null
  const couponBarrierPrice =
    pos.coupon_barrier != null && pos.initial_price
      ? pos.initial_price * pos.coupon_barrier
      : null
  const cpnRemainingDays =
    nearestCpnDate != null
      ? Math.max(0, dayjs(nearestCpnDate).startOf('day').diff(dayjs().startOf('day'), 'day'))
      : null
  const cpnGapPct =
    couponBarrierPrice != null && currentPrice
      ? (couponBarrierPrice / currentPrice - 1) * 100
      : null
  const couponRatePct = pos.coupon_rate != null ? pos.coupon_rate * 100 : null
  const couponEstAmount =
    pos.notional != null && pos.coupon_rate != null ? pos.notional * pos.coupon_rate : null
  // 预计派息收益（仅下一期）：派息金额 - 当期交易费用
  // 派息金额 = 派息率 × 名义本金；当期交易费用 = 派息金额 × 收益分红
  const cpnGrossAmount = couponEstAmount
  const couponFee = couponEstAmount != null ? couponEstAmount * (pos.income_dividend_pct ?? 0) : null
  const couponNet = couponEstAmount != null ? couponEstAmount * (1 - (pos.income_dividend_pct ?? 0)) : null
  // 敲入预警：敲入障碍价格、观察方式、观察日、自然日天数、距离敲入距离
  const kiBarrierPct = pos.knock_in_barrier
  const kiBarrierPrice =
    kiBarrierPct != null && pos.initial_price
      ? pos.initial_price * kiBarrierPct
      : null
  const kiObserveMode = pos.knock_in_observation // 'daily' 每日 / 'maturity' 到期
  // 合约到期日 = 最后一个敲出观察日（无论敲入观察方式）
  const maturityDate = koDates.length ? koDates[koDates.length - 1] : null
  // 到期观察的敲入观察日 = 到期日；每日观察无固定观察日（不展示）
  const kiObserveDate = kiObserveMode === 'maturity' ? maturityDate : null
  // 剩余自然日：从今天到合约到期日的自然日天数（每日/到期观察都展示）
  const kiNatDays = maturityDate != null
    ? dayjs(maturityDate).startOf('day').diff(dayjs().startOf('day'), 'day')
    : null
  // 距离敲入距离 = 敲入障碍价格 / 现价 - 1（负=尚未敲入，正=已敲入）
  const kiGapPct =
    kiBarrierPrice != null && currentPrice
      ? (kiBarrierPrice / currentPrice - 1) * 100
      : null
  // 指标卡片列宽：按卡片数铺满整行（雪球 3 张 lg=8，凤凰 4 张 lg=6），两行均无空隙
  const metricColProps = isPhoenix
    ? { xs: 24, sm: 12, md: 8, lg: 6 }
    : { xs: 24, sm: 12, lg: 8 }
  const handleStatusChange = async (status: string, kiDateStr?: string) => {
    await updateStatus(
      pos.id!,
      status,
      pos.structure_type,
      status === 'knocked_in' ? true : undefined,
      kiDateStr
    )
    message.success('状态已更新')
    fetchById(pos.id!, pos.structure_type)
  }

  async function record(event_type:string,event_date:string,description:string) {
    try { await addEvent({position_id:pos.id!,structure_type:pos.structure_type,event_type,event_date,description}) }
    catch { message.warning('合约已保存，事件日志写入失败') }
  }
  const handleKiConfirm = async () => {
    const dateStr = kiDate ? kiDate.format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD')
    await handleStatusChange('knocked_in', dateStr)
    await record("knock_in",dateStr,"敲入登记")
    setKiModalOpen(false)
  }

  const handleRevokeKnockIn = async () => {
    await updateStatus(pos.id!, 'active', pos.structure_type, false)
    await record('note',today.format('YYYY-MM-DD'),'撤销敲入')
    message.success('已撤回敲入状态')
    fetchById(pos.id!, pos.structure_type)
  }

  const handleRevokeEnd = async () => {
    // 撤销了结：恢复为敲入前（或存续）状态，保留敲入状态与敲入日期，仅清除了结日期/收益
    const prevStatus = pos.is_ki ? 'knocked_in' : 'active'
    await updateStatus(pos.id!, prevStatus, pos.structure_type, undefined, undefined, null, null)
    await record('note',today.format('YYYY-MM-DD'),'撤销了结')
    message.success('已撤销了结')
    fetchById(pos.id!, pos.structure_type)
  }

  const handleEndConfirm = async () => {
    const dateStr = endDate ? endDate.format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD')
    await updateStatus(
      pos.id!,
      endAction,
      pos.structure_type,
      undefined,
      undefined,
      dateStr,
      endPayoff
    )
    await record(endAction==="matured"?"maturity":"knock_out",dateStr,(endAction==="matured"?"到期":"敲出")+"了结 · "+(endPayoff==null?"待结算":endPayoff+" 元"))
    setEndModalOpen(false)
    message.success('状态已更新')
    fetchById(pos.id!, pos.structure_type)
  }

  const receipts = ledger(pos)
  const handleCouponConfirm = async () => {
    const payment = couponDate?.format('YYYY-MM-DD')
    if (!receipts || !period || !payment || payment < period || couponAmount == null || couponAmount < 0)
      return message.warning('请核对观察期、实际到账日期及金额')
    const rows = receipts.filter(r => r.observation !== period)
    rows.push({ observation: period, payment, amount: couponAmount.toFixed(2) })
    await update(pos.id!, { structure_type: pos.structure_type, ...encodeLedger(rows) })
    await record('dividend', payment, period + ' 期派息 ' + couponAmount.toFixed(2) + ' 元')
    setCouponModalOpen(false)
    message.success('已记录派息')
    await fetchById(pos.id!, pos.structure_type)
  }

  const handleFetchPrice = async () => {
    const price = await fetchRemotePrice(pos.underlying_code)
    if (price) {
      message.success(`已获取最新价格：${price.toFixed(2)}`)
    } else {
      message.error('获取行情失败，请手动录入')
    }
  }

  return (
    <div style={{ marginTop: -16 }}>
      {/* Header */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 16, marginBottom: 24 }}>
        <Space align="center" size={12}>
          <Button
            type="text"
            icon={<ArrowLeftOutlined />}
            onClick={() => navigate((location.state as { from?: string })?.from || '/positions')}
            style={{ width: 32, height: 32, padding: 0, borderRadius: 6 }}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 18, fontWeight: 600 }}>{pos.contract_no} · {pos.product_name || pos.underlying_code}</span>
            <Tag className={`status-tag status-tag--${pos.status}`}>{statusInfo.label}</Tag>
            <Tag className={`structure-tag structure-tag--${pos.structure_type || 'snowball'}`}>
              {pos.structure_type === 'phoenix' ? '凤凰' : '雪球'}
            </Tag>
            {!!pos.is_ki && pos.status !== 'knocked_in' && (
              <Tag className="status-tag status-tag--knocked_in">
                敲入于{pos.knock_in_date ? formatDate(pos.knock_in_date) : ''}
              </Tag>
            )}
          </div>
        </Space>
        <Space wrap>
          <Button
            className="action-btn"
            icon={<span className="nav-icon-circle nav-icon-circle--diagram">{panel==='graph' ? <ProfileOutlined /> : <BarChartOutlined />}</span>}
            onClick={() => {setPanel(panel==='graph'?'terms':'graph');requestAnimationFrame(()=>document.getElementById('detail-tabs')?.scrollIntoView({block:'start'}))}}
          >
            {panel==='graph' ? '合约详情' : '点位图示'}
          </Button>
          {/* 敲入 / 已敲入：互斥，共用同一个位置槽，保证后续按钮位置固定 */}
          {pos.status === 'active' && !pos.is_ki && (
            <Button
              className="action-btn"
              icon={<span className="nav-icon-circle nav-icon-circle--ki"><WarningOutlined /></span>}
              onClick={() => {
                setKiDate(dayjs())
                setKiModalOpen(true)
              }}
            >
              标记敲入
            </Button>
          )}
          {pos.status === 'knocked_in' && (
            <Popconfirm
              title="确认撤销敲入？"
              description="将清空敲入状态与敲入日期"
              onConfirm={handleRevokeKnockIn}
              okText="确认撤销"
              cancelText="取消"
            >
              <Button className="action-btn action-btn--kied" icon={<span className="nav-icon-circle nav-icon-circle--kied"><RollbackOutlined /></span>}>
                敲入于{pos.knock_in_date ? formatDate(pos.knock_in_date) : ''}
              </Button>
            </Popconfirm>
          )}
          {pos.structure_type === 'phoenix' && (
            <Button
              className="action-btn"
              icon={<span className="nav-icon-circle nav-icon-circle--coupon"><GiftOutlined /></span>}
              onClick={() => { setPeriod(undefined); setCouponDate(dayjs()); setCouponAmount(null); setCouponModalOpen(true) }}
            >
              记录派息
            </Button>
          )}
          {(pos.status === 'active' || pos.status === 'knocked_in') && (
            <Button
              className="action-btn"
              icon={<span className="nav-icon-circle nav-icon-circle--ko"><DollarOutlined /></span>}
              onClick={() => {
                setEndAction('knocked_out')
                setEndDate(dayjs())
                setEndPayoff(null)
                setEndModalOpen(true)
              }}
            >
              标记敲出
            </Button>
          )}
          {(pos.status === 'active' || pos.status === 'knocked_in') && (
            <Button
              className="action-btn"
              icon={<span className="nav-icon-circle nav-icon-circle--maturity"><ClockCircleOutlined /></span>}
              onClick={() => {
                setEndAction('matured')
                setEndDate(dayjs())
                setEndPayoff(null)
                setEndModalOpen(true)
              }}
            >
              标记到期
            </Button>
          )}
          {(pos.status === 'knocked_out' || pos.status === 'matured') && (
            <Popconfirm
              title="确认撤销了结？"
              description="将恢复至敲入/存续状态，并清除了结日期与收益"
              onConfirm={handleRevokeEnd}
              okText="确认撤销"
              cancelText="取消"
            >
              <Button
                className="action-btn"
                icon={<span className="nav-icon-circle"><RollbackOutlined /></span>}
              >
                撤销{pos.status === 'knocked_out' ? '敲出' : '到期'}
              </Button>
            </Popconfirm>
          )}
          <Button className="action-btn" icon={<span className="nav-icon-circle nav-icon-circle--edit"><EditOutlined /></span>} onClick={() => navigate(`/positions/${pos.structure_type}/${pos.id}/edit`, { state: { from: `/positions/${pos.structure_type}/${pos.id}` } })}>
            编辑合约
          </Button>
          <Button className="action-btn" icon={<span className="nav-icon-circle nav-icon-circle--diagram"><CopyOutlined /></span>} onClick={() => copyContract(pos)}>
            复制合约
          </Button>
        </Space>
      </div>

      <p className="subtle">{pos.broker} · 名义本金 {pos.notional?.toLocaleString()} 元 · 起息 {pos.trade_start_date}</p>
      {/* Metrics */}
      {(pos.status !== 'knocked_out' && pos.status !== 'matured') && (
      <>
      <p className="subtle">{failed[pos.underlying_code || ""]?"更新失败 · ":""}{quoteInfo[pos.underlying_code || ""] || "暂无行情"} · 障碍位置仅供参考，登记前请核对观察结果。</p>
      {/* 行情：单独一行，按钮样式 */}
      <Row style={{ marginBottom: 16, maxWidth: 1480, marginRight: 'auto' }}>
        <Col>
          <Card className="glass-card quote-pill" variant="borderless">
            <div style={{ display: 'flex', alignItems: 'center', gap: 20, padding: '2px 6px' }}>
              <span style={{ fontSize: 13, fontWeight: 600, opacity: 0.85 }}>{pos.underlying || pos.underlying_code}</span>
              {currentPrice != null ? (
                <>
                  <span style={{ fontSize: 20, fontWeight: 700, color, letterSpacing: '-0.02em' }}>
                    {currentPrice.toFixed(2)}
                  </span>
                  <span style={{
                    fontSize: 12,
                    fontWeight: 500,
                    color,
                    background: up ? 'rgba(239,68,68,0.07)' : 'rgba(34,197,94,0.07)',
                    padding: '1px 6px',
                    borderRadius: 4
                  }}>
                    {changePct != null ? `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%` : '—'}
                  </span>
                  <span style={{ fontSize: 12, opacity: 0.5 }}>
                    期初 {pos.initial_price?.toFixed(2) ?? '—'}
                  </span>
                </>
              ) : (
                <span style={{ fontSize: 12, opacity: 0.35 }}>未录入</span>
              )}
              <Button size="small" type="text" icon={<SyncOutlined />} onClick={handleFetchPrice} style={{ fontSize: 12, opacity: 0.5, marginLeft: 'auto' }} />
            </div>
          </Card>
        </Col>
      </Row>
      <Row gutter={[16, 16]} align="stretch" style={{ marginBottom: 24, maxWidth: 1480, marginRight: 'auto' }}>
        <Col {...metricColProps}>
          <Card className="stat-card glass-card" variant="borderless" style={{ height: '100%' }}>
            <div style={{ fontSize: 13, opacity: 0.55, marginBottom: 10, fontWeight: 500 }}>最近敲出观察</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 8px' }}>
              <div>
                <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>观察日期</div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>
                  {nearestKoDate ? formatDate(nearestKoDate) : '—'}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>剩余自然日</div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>
                  {koRemainingDays != null ? `${koRemainingDays} 天` : '—'}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>观察点位</div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>
                  {nearestKoBarrierPrice != null ? nearestKoBarrierPrice.toFixed(2) : '—'}
                  {nearestKoBarrier != null && (
                    <span style={{ fontSize: 11, opacity: 0.4, marginLeft: 4 }}>{nearestKoBarrier}%</span>
                  )}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>
                  相对障碍位置
                </div>
                <div
                  style={{
                    fontWeight: 600,
                    fontSize: 15,
                    color: koGapPct == null ? undefined : koGapPct < 0 ? '#22c55e' : '#ef4444',
                  }}
                >
                  {distance(currentPrice,nearestKoBarrierPrice ?? undefined,false)}
                </div>
              </div>
            </div>
          </Card>
        </Col>
        {isPhoenix ? (
        <>
        <Col {...metricColProps}>
          <Card className="stat-card glass-card" variant="borderless" style={{ height: '100%' }}>
            <div style={{ fontSize: 13, opacity: 0.55, marginBottom: 10, fontWeight: 500 }}>最近派息观察</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 8px' }}>
              <div>
                <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>观察日期</div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>
                  {nearestCpnDate ? formatDate(nearestCpnDate) : '—'}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>剩余自然日</div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>
                  {cpnRemainingDays != null ? `${cpnRemainingDays} 天` : '—'}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>观察点位</div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>
                  {couponBarrierPrice != null ? couponBarrierPrice.toFixed(2) : '—'}
                  {pos.coupon_barrier != null && (
                    <span style={{ fontSize: 11, opacity: 0.4, marginLeft: 4 }}>{Math.round(pos.coupon_barrier * 100)}%</span>
                  )}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>
                  相对障碍位置
                </div>
                <div
                  style={{
                    fontWeight: 600,
                    fontSize: 15,
                    color: cpnGapPct == null ? undefined : cpnGapPct < 0 ? '#22c55e' : '#ef4444',
                  }}
                >
                  {distance(currentPrice,couponBarrierPrice ?? undefined,false)}
                </div>
              </div>
            </div>
          </Card>
        </Col>
        <Col {...metricColProps}>
          <Card className="stat-card glass-card" variant="borderless" style={{ height: '100%' }}>
            <div style={{ fontSize: 13, opacity: 0.55, marginBottom: 10, fontWeight: 500 }}>预计派息收益</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>
              {couponNet != null
                ? `¥${couponNet.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
                : '—'}
            </div>
            {(cpnGrossAmount != null || couponFee != null) && (
              <div style={{ fontSize: 12, opacity: 0.6, marginTop: 10, lineHeight: 1.6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>派息金额</span>
                  <span>
                    ¥{(cpnGrossAmount ?? 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 })}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>当期交易费用</span>
                  <span>
                    -¥{(couponFee ?? 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 })}
                  </span>
                </div>
                {couponRatePct != null && (
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>派息率</span>
                    <span>{couponRatePct.toFixed(4)}%</span>
                  </div>
                )}
              </div>
            )}
          </Card>
        </Col>
        </>
        ) : (
        <Col {...metricColProps}>
          <Card className="stat-card glass-card" variant="borderless" style={{ height: '100%' }}>
            <div style={{ fontSize: 13, opacity: 0.55, marginBottom: 10, fontWeight: 500 }}>敲出收益估算</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>
              {koProfit != null
                ? `¥${koProfit.net.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
                : '—'}
            </div>
            {koProfit != null && (
              <div style={{ fontSize: 12, opacity: 0.6, marginTop: 10, lineHeight: 1.6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>敲出票息</span>
                  <span>+¥{koProfit.coupon.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>返息</span>
                  <span>
                    +¥{koProfit.rebate.total.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>交易费用</span>
                  <span>
                    -¥{koProfit.fees.total.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}
                  </span>
                </div>
                <div style={{ marginTop: 4, opacity: 0.7 }}>
                  存续 {koProfit.holdingDays} 天 · 本金
                  ¥{(pos.notional ?? 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 })}
                </div>
              </div>
            )}
          </Card>
        </Col>
        )}
        {!pos.is_ki && (
        <Col {...metricColProps}>
          <Card className="stat-card glass-card" variant="borderless" style={{ height: '100%' }}>
            <div style={{ fontSize: 13, opacity: 0.55, marginBottom: 10, fontWeight: 500 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 18, height: 18, marginRight: 6, borderRadius: '50%', background: '#ef4444', color: '#fff', fontSize: 11 }}>
                <WarningOutlined />
              </span>
              敲入预警
              <span style={{ fontSize: 11, opacity: 0.6, marginLeft: 8, fontWeight: 400 }}>
                {kiObserveMode === 'daily' ? '每日观察' : kiObserveMode === 'maturity' ? '到期观察' : ''}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 8px' }}>
              {kiObserveMode !== 'daily' && (
                <div>
                  <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>敲入观察日</div>
                  <div style={{ fontWeight: 600, fontSize: 15 }}>
                    {kiObserveDate ? formatDate(kiObserveDate) : '—'}
                  </div>
                </div>
              )}
              {kiNatDays != null && (
                <div style={{ gridColumn: kiObserveDate ? undefined : '1 / -1' }}>
                  <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>剩余自然日</div>
                  <div style={{ fontWeight: 600, fontSize: 15 }}>
                    {kiNatDays != null ? `${kiNatDays} 天` : '—'}
                  </div>
                </div>
              )}
              <div>
                <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>观察点位</div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>
                  {kiBarrierPrice != null ? kiBarrierPrice.toFixed(2) : '—'}
                  {kiBarrierPct != null && (
                    <span style={{ fontSize: 11, opacity: 0.4, marginLeft: 4 }}>{(kiBarrierPct * 100).toFixed(2)}%</span>
                  )}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>
                  相对障碍位置
                </div>
                <div
                  style={{
                    fontWeight: 600,
                    fontSize: 15,
                    color: kiGapPct == null ? undefined : kiGapPct < 0 ? '#22c55e' : '#ef4444',
                  }}
                >
                  {distance(currentPrice,kiBarrierPrice ?? undefined,true)}
                </div>
              </div>
            </div>
          </Card>
        </Col>
        )}
      </Row>
      </>
      )}

      {(pos.status === 'knocked_out' || pos.status === 'matured') && (
        <Card className="stat-card glass-card" variant="borderless" style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 13, opacity: 0.55, marginBottom: 10, fontWeight: 500 }}>
            {pos.status === 'knocked_out' ? '敲出了结' : '到期了结'}
          </div>
          <Row gutter={32}>
            <Col>
              <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>了结日期</div>
              <div style={{ fontWeight: 600, fontSize: 15 }}>
                {pos.termination_date ? formatDate(pos.termination_date) : '—'}
              </div>
            </Col>
            <Col>
              <div style={{ fontSize: 12, opacity: 0.5, marginBottom: 2 }}>了结收益</div>
              <div style={{ fontWeight: 600, fontSize: 15 }}>
                {pos.termination_payoff != null
                  ? `¥${Number(pos.termination_payoff).toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
                  : '—'}
              </div>
            </Col>
          </Row>
        </Card>
      )}

      <div id="detail-tabs" style={{scrollMarginTop:50}}>
        <Tabs activeKey={panel} onChange={setPanel} items={[
          {key:'plan',label:'观察计划',children:<ObservationPlan position={pos}/>},
          {key:'graph',label:'点位图示',children:<PositionDiagram pos={pos} currentPrice={currentPrice} priceHistory={priceSeries}/>},
          {key:'cash',label:'收益与费用',children:<section className="desk risk-panel">
            <p>已收派息　{receipts ? receipts.reduce((sum,row)=>sum+Number(row.amount),0).toFixed(2)+' 元':'历史记录待核对'}</p>
            <p>了结净收益　{pos.termination_payoff==null?'待结算':pos.termination_payoff+' 元'}</p>
            <p>绝对费用 {((pos.abs_fee_pct||0)*100).toFixed(2)}%　年化费用 {((pos.annual_fee_pct||0)*100).toFixed(2)}%　收益分红 {((pos.income_dividend_pct||0)*100).toFixed(2)}%</p>
          </section>},
          {key:'events',label:'事件记录',children:<section className="desk risk-panel">
            {!events.length && '暂无操作记录'}
            {events.map(e=><p key={e.id}>{e.event_date}　{e.description||e.event_type}</p>)}
          </section>},
          {key:'terms',label:'完整条款',children:<PositionForm readOnly bare/>}
        ]}/>
      </div>

      <Modal
        title={(pos.contract_no||pos.product_name)+" · 存续 → 已敲入"}
        open={kiModalOpen}
        onCancel={() => setKiModalOpen(false)}
        destroyOnClose
        footer={
          <Space>
            <Button className="toolbar-btn" icon={<span className="nav-icon-circle"><RollbackOutlined /></span>} onClick={() => setKiModalOpen(false)}>取消</Button>
            <Button className="toolbar-btn" icon={<span className="nav-icon-circle nav-icon-circle--refresh"><CheckOutlined /></span>} onClick={() => handleKiConfirm().catch(() => message.error("登记失败，请重试"))}>确认</Button>
          </Space>
        }
      >
        <div style={{ marginBottom: 8, opacity: 0.6 }}>请选择敲入日期：</div>
        <DatePicker
          value={kiDate}
          onChange={(d) => setKiDate(d)}
          style={{ width: '100%' }}
          allowClear={false}
          disabledDate={disabledDate}
        />
      </Modal>

      <Modal
        title={endAction === 'knocked_out' ? '标记为已敲出' : '标记为已到期'}
        open={endModalOpen}
        onCancel={() => setEndModalOpen(false)}
        destroyOnClose
        footer={
          <Space>
            <Button className="toolbar-btn" icon={<span className="nav-icon-circle"><RollbackOutlined /></span>} onClick={() => setEndModalOpen(false)}>取消</Button>
            <Button className="toolbar-btn" icon={<span className="nav-icon-circle nav-icon-circle--refresh"><CheckOutlined /></span>} onClick={() => handleEndConfirm().catch(() => message.error("了结失败，请重试"))}>确认</Button>
          </Space>
        }
      >
        <p>{pos.contract_no} · {statusInfo.label} → {endAction==='matured'?'已到期':'已敲出'} · {endPayoff==null?'待结算':endPayoff+' 元'}</p>
        <div>请选择了结日期</div>
        <DatePicker
          value={endDate}
          onChange={(d) => setEndDate(d)}
          style={{ width: '100%', marginBottom: 16 }}
          allowClear={false}
          disabledDate={disabledDate}
        />
        <div style={{ marginBottom: 8, opacity: 0.6 }}>实际净收益（亏损填负数，待结算留空）：</div>
        <InputNumber
          value={endPayoff}
          onChange={(v) => setEndPayoff(v)}
          style={{ width: '100%' }}
          precision={2}
          step={1000}
          formatter={(val) => `${val}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
          parser={(val) => val?.replace(/,/g, "") as any}
          addonAfter="元"
        />
      </Modal>

      <Modal
        title="记录派息"
        open={couponModalOpen}
        onCancel={() => setCouponModalOpen(false)}
        destroyOnClose
        footer={
          <Space>
            <Button className="toolbar-btn" icon={<span className="nav-icon-circle"><RollbackOutlined /></span>} onClick={() => setCouponModalOpen(false)}>取消</Button>
            <Button className="toolbar-btn" icon={<span className="nav-icon-circle nav-icon-circle--refresh"><CheckOutlined /></span>} onClick={() => handleCouponConfirm().catch(() => message.error("派息保存失败，请重试"))}>保存</Button>
          </Space>
        }
      >
        {!receipts && <p role="alert">旧记录无法与观察期可靠配对，已保留原数据。请先核对导出记录。</p>}
        <Select style={{width:'100%', marginBottom:16}} placeholder="选择派息观察期" value={period}
          disabled={!receipts} options={parseJsonArray<string>(pos.coupon_dates).filter(d => d <= dayjs().format('YYYY-MM-DD')).map(value => {
            const row = receipts?.find(r => r.observation === value)
            return { value, label: value + (row ? ' · 修改已收 ' + row.amount + ' 元' : ' · 未登记') }
          })} onChange={value => {
            const row = receipts?.find(r => r.observation === value)
            setPeriod(value)
            setCouponAmount(row ? Number(row.amount) : null)
            setCouponDate(row?.payment ? dayjs(row.payment) : dayjs())
          }}/>
        <div>实际到账日</div>
        <DatePicker
          value={couponDate}
          onChange={setCouponDate}
          style={{ width: '100%' }}
          allowClear={false}
          disabledDate={d => d.isAfter(dayjs(), 'day') || (!!period && d.isBefore(period, 'day'))}
        />
        <div style={{ marginBottom: 8, opacity: 0.6, marginTop: 16 }}>派息金额（元）：</div>
        <InputNumber
          value={couponAmount}
          onChange={(v) => setCouponAmount(v)}
          style={{ width: '100%' }}
          min={0}
          precision={2}
          step={100}
          formatter={(val) => `${val}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
          parser={(val) => val?.replace(/,/g, "") as any}
          addonAfter="元"
          placeholder="实际派发金额"
        />
      </Modal>
  </div>
)
}
