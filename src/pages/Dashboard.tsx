import { useEffect, useRef, useState, useCallback, useMemo, Fragment } from 'react'
import {alertKey,positionKey,schedule,distance} from '../utils/portfolio'
import dayjs from 'dayjs'
import { Card, Row, Col, Button, Popover, Switch, Segmented } from 'antd'
import {
  ClockCircleOutlined, ReloadOutlined
} from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import { usePositionStore } from '../stores/positionStore'
import { useAlertSettingsStore } from '../stores/alertSettingsStore'
import { useMarketStore } from '../stores/marketStore'
import { formatMoney } from '../utils/format'
import { computeAlerts, groupAlertEntries, type AlertItem, type AlertEntry } from '../utils/alerts'
import type { PositionData } from '../utils/calc'

interface IndexQuoteData {
  code: string
  name: string
  price: number
  change: number
  changePct: number
  open: number
  high: number
  low: number
  prevClose: number
  volume: number
  amount: number
  updateTime: string
}

const STRUCTURE_LABEL: Record<string, string> = { snowball: '雪球', phoenix: '凤凰' }
export default function Dashboard() {
  const { positions, fetchAll } = usePositionStore()
  const { latestPrices, fetchBatchLatest, hydrateSnapshot } = useMarketStore()
  const navigate = useNavigate()
  const [quotes, setQuotes] = useState<Record<string, IndexQuoteData>>({})
  const [quoteLoading, setQuoteLoading] = useState(false)
  // 总览卡片显示的标的（来自标的管理页的置顶选择）
  const [watchCodes, setWatchCodes] = useState<string[]>([])

  // 自动刷新设置：开关、间隔（秒，最小 10s）、剩余倒计时
  const [autoRefresh, setAutoRefresh] = useState(false)
  const [intervalSec, setIntervalSec] = useState(30)
  const [remaining, setRemaining] = useState(30)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const autoSettingsKey = 'dashboard.autoRefresh'

  // 读取系统已存储的所有标的最新价快照（不调用实时接口），初始化全局 latestPrices
  const loadPrices = useCallback(async () => {
    try {
      const codes = await window.api.prices.getCodes()
      const items = codes
        .filter((c) => typeof c.latestPrice === 'number')
        .map((c) => ({ code: c.code, date: c.date, price: c.latestPrice as number }))
      hydrateSnapshot(items)
    } catch {
      // 无存储数据时保持为空
    }
  }, [hydrateSnapshot])

  useEffect(() => {
    fetchAll()
    loadWatchlist()
    loadPrices()
  }, [])

  const loadWatchlist = useCallback(async () => {
    try {
      const codes = await window.api.prices.getWatchlist()
      setWatchCodes(codes)
    } catch {
      setWatchCodes([])
    }
  }, [])

  // 已敲入仍是存续合约：保证金/名义本金/个数不受敲入状态影响（敲出/到期才算了结）
  const activePositions = positions.filter((p) => p.status === 'active' || p.status === 'knocked_in')
  const activeNotional = activePositions.reduce((sum, p) => sum + (p.notional || 0), 0)
  const totalNotional = positions.reduce((sum, p) => sum + (p.notional || 0), 0)
  const activeMargin = activePositions.reduce((sum, p) => sum + (p.notional || 0) * ((p.margin_ratio ?? p.margin_rate) || 0), 0)
  const totalMargin = positions.reduce((sum, p) => sum + (p.notional || 0) * ((p.margin_ratio ?? p.margin_rate) || 0), 0)
  const activeContracts = activePositions.length
  const totalContracts = positions.length

  // 已敲入合约专项统计（敲入不影响存续口径，此卡单独呈现其名义本金与保证金）
  const knockedInPositions = positions.filter((p) => p.status === 'knocked_in')
  const knockedInNotional = knockedInPositions.reduce((sum, p) => sum + (p.notional ?? 0), 0)
  const knockedInMargin = knockedInPositions.reduce((sum, p) => sum + (p.notional ?? 0) * ((p.margin_ratio ?? p.margin_rate) || 0), 0)

  // 已了结收益 = 雪球了结收益 + 凤凰派息收益 + 凤凰了结收益
  const isSettled = (p: PositionData) => p.status === 'knocked_out' || p.status === 'matured'
  const parseCouponReceived = (raw?: string): number[] => {
    if (!raw) return []
    try {
      const arr = JSON.parse(raw)
      if (Array.isArray(arr)) return arr.map((x) => Number(x) || 0)
    } catch { /* ignore */ }
    return []
  }
  const snowballSettledGain = positions
    .filter((p) => p.structure_type === 'snowball' && isSettled(p))
    .reduce((s, p) => s + (p.termination_payoff || 0), 0)
  const phoenixSettledGain = positions
    .filter((p) => p.structure_type === 'phoenix' && isSettled(p))
    .reduce((s, p) => s + (p.termination_payoff || 0), 0)
  const phoenixCouponGain = positions
    .filter((p) => p.structure_type === 'phoenix')
    .reduce((s, p) => s + parseCouponReceived(p.coupon_received).reduce((a, x) => a + x, 0), 0)
  const totalSettledGain = snowballSettledGain + phoenixSettledGain + phoenixCouponGain

  // 手动获取所有指数行情（点击刷新按钮才会调用实时行情接口）
  const fetchQuotes = useCallback(async () => {
    if (watchCodes.length === 0) {
      setQuotes({})
      return
    }
    setQuoteLoading(true)
    try {
      const results: Record<string, IndexQuoteData> = {}
      const today = new Date().toISOString().split('T')[0]
      for (const code of watchCodes) {
        const data = await window.api.market.fetchIndexQuote(code).catch(()=>null)
        if (!data) continue
        results[code] = data
        // 自动保存到本地，使实时行情在页面重开后仍保留（与 fetchRemotePrice 同源逻辑）
        window.api.prices
          .upsert({
            underlying_code: code,
            price: data.price,
            date: today,
            source: 'auto',
            open: data.open,
            high: data.high,
            low: data.low,
            volume: data.volume
          })
          .catch(() => {
            /* 落库失败不影响卡片展示 */
          })
      }
      // 合并而非整体替换：个别标的实时接口偶发失败时，已展示的卡片不被清空
      setQuotes((prev) => ({ ...prev, ...results }))
    } finally {
      setQuoteLoading(false)
    }
  }, [watchCodes])

  // 刷新合约预警的标的最新价：拉取所有存续合约标的的实时行情，统一写入全局 latestPrices（与详情页同源）
  const refreshAlertPrices = useCallback(async () => {
    const codes = new Set<string>()
    for (const p of positions) {
      if (p.status === 'knocked_out' || p.status === 'matured') continue
      if (p.underlying_code) codes.add(p.underlying_code)
    }
    if (codes.size === 0) return
    await fetchBatchLatest(Array.from(codes))
  }, [positions, fetchBatchLatest])

  // 统一刷新动作（手动/自动共用）：实时行情 + 合约预警最新价，并重置倒计时
  const doRefresh = useCallback(async () => {
    await fetchQuotes()
    await refreshAlertPrices()
    setRemaining(intervalSec)
  }, [fetchQuotes, refreshAlertPrices, intervalSec])

  // 读取持久化的自动刷新设置
  useEffect(() => {
    try {
      const saved = localStorage.getItem(autoSettingsKey)
      if (saved) {
        const parsed = JSON.parse(saved)
        if (typeof parsed.autoRefresh === 'boolean') setAutoRefresh(parsed.autoRefresh)
        if (typeof parsed.intervalSec === 'number' && parsed.intervalSec >= 10) {
          setIntervalSec(parsed.intervalSec)
        }
      }
    } catch {
      /* ignore */
    }
  }, [])

  // 持久化自动刷新设置（跳过挂载时的首次写入，避免用初始默认值覆盖已保存的值）
  const firstPersist = useRef(true)
  useEffect(() => {
    if (firstPersist.current) {
      firstPersist.current = false
      return
    }
    try {
      localStorage.setItem(autoSettingsKey, JSON.stringify({ autoRefresh, intervalSec }))
    } catch {
      /* ignore */
    }
  }, [autoRefresh, intervalSec, autoSettingsKey])

  // 用 ref 持有最新回调与间隔，避免倒计时定时器频繁重建
  const doRefreshRef = useRef(doRefresh)
  useEffect(() => {
    doRefreshRef.current = doRefresh
  }, [doRefresh])
  const intervalRef = useRef(intervalSec)
  useEffect(() => {
    intervalRef.current = intervalSec
  }, [intervalSec])

  // 倒计时与自动刷新：每秒递减，归零时触发刷新并重新计时
  useEffect(() => {
    if (!autoRefresh) {
      setRemaining(intervalSec)
      return
    }
    setRemaining(intervalSec)
    const timer = setInterval(() => {
      setRemaining((r) => {
        if (r <= 1) {
          doRefreshRef.current()
          return intervalRef.current
        }
        return r - 1
      })
    }, 1000)
    return () => clearInterval(timer)
  }, [autoRefresh, intervalSec])

  // 打开页面时仅读取系统已存储的行情快照，不调用实时行情接口
  const loadStoredQuotes = useCallback(async () => {
    if (watchCodes.length === 0) {
      setQuotes({})
      return
    }
    setQuoteLoading(true)
    try {
      const codesInfo = await window.api.prices.getCodes()
      const prevMap: Record<string, number> = {}
      codesInfo.forEach((c) => {
        if (prevMap[c.code] == null && c.prevPrice != null) prevMap[c.code] = c.prevPrice
      })
      const results: Record<string, IndexQuoteData> = {}
      await Promise.all(
        watchCodes.map(async (code) => {
          const rec = await window.api.prices.getLatest(code)
          if (!rec) return
          const prevClose = prevMap[code] ?? rec.price
          const change = rec.price - prevClose
          const changePct = prevClose ? (change / prevClose) * 100 : 0
          results[code] = {
            code,
            name: code,
            price: rec.price,
            change,
            changePct,
            open: rec.open ?? rec.price,
            high: rec.high ?? rec.price,
            low: rec.low ?? rec.price,
            prevClose,
            volume: rec.volume ?? 0,
            amount: 0,
            updateTime: rec.date || ''
          }
        })
      )
      setQuotes(results)
    } catch {
      // 无存储数据时保持为空
    } finally {
      setQuoteLoading(false)
    }
  }, [watchCodes])

  // 打开页面读取系统存储的行情快照；实时刷新需手动点击
  useEffect(() => {
    loadStoredQuotes()
  }, [loadStoredQuotes])

  // 合约预警：基于最新价（刷新后为实时价）判定并计算，筛选满足临近敲出/派息观察或逼近敲入线的合约
  const alertCfg = useAlertSettingsStore()
  const alerts = useMemo<AlertItem[]>(
    () => computeAlerts(positions, latestPrices, alertCfg),
    [positions, latestPrices, alertCfg]
  )

  const [filter, setFilter] = useState('当前')
  const [masked, setMasked] = useState(false)
  const today = dayjs().format('YYYY-MM-DD')
  const [history, setHistory] = useState<{day: string; items: Record<string,AlertItem>}>({ day:today,items:{} })
  useEffect(() => {
    setHistory(old => {
      const items = old.day === today ? {...old.items} : {}
      for (const a of alerts) items[alertKey(a)] = a
      return {day:today,items}
    })
  }, [alerts,today])
  const { quoteInfo, failed } = useMarketStore()
  const unavailable = activePositions.filter(p => !latestPrices[p.underlying_code || ''] || failed[p.underlying_code || ''])
  const released = history.day !== today ? [] : Object.values(history.items).filter(a =>
    !alerts.some(x => alertKey(x) === alertKey(a)) && !failed[a.code] && latestPrices[a.code] &&
    activePositions.some(p => positionKey(p) === alertKey(a)))
  // 合约提醒：拆为单事件条目，按类型分组（敲入→敲出→派息）、组内日期由近到远（groupAlertEntries）
  const alertGroups = useMemo(
    () => groupAlertEntries(filter === '已解除' ? released : alerts, today),
    [filter, released, alerts, today]
  )
  const visibleEntries = useMemo(
    () => filter === '当前' || filter === '已解除'
      ? alertGroups.flatMap(g => g.entries)
      : (alertGroups.find(g => g.kind === filter)?.entries ?? []),
    [alertGroups, filter]
  )
  const renderEntry = (e: AlertEntry) => <button className="risk-line" key={alertKey(e.item)+':'+e.reason.label} onClick={()=>navigate('/positions/'+e.item.structureType+'/'+e.item.id,{state:{from:'/'}})}>
    <span><b>{e.item.title}</b><small>{STRUCTURE_LABEL[e.item.structureType]} · {e.item.code}</small></span>
    <span>{e.item.cur.toFixed(2)}<small>{filter==='已解除' ? '触发时价格' : failed[e.item.code] ? '更新失败 · 旧价' : quoteInfo[e.item.code]?.startsWith('缓存') ? '缓存价' : quoteInfo[e.item.code]?.startsWith('手动') ? '手动录入' : '参考价'}</small></span>
    <span><span className="risk-reason">
      <span className={e.reason.tone}>{e.reason.label}</span>
      <span>{e.reason.date === today ? '今天 · ' : ''}{e.reason.date}</span><b>{distance(e.item.cur,e.reason.level,e.reason.label.includes('敲入'))}</b>
    </span></span><span>›</span>
  </button>
  const events = activePositions.flatMap(p => schedule(p)).filter(e => e.date === today)
  const go = (search: string) => navigate('/positions?' + search)
  return (
    <div className="desk">
      <div className="desk-head">
        <h2>投资总览</h2>
        <Button type="text" onClick={() => setMasked(!masked)}>{masked ? '显示金额' : '隐藏金额'}</Button>
        <span className="grow"/>
        <Button icon={<ReloadOutlined/>} loading={quoteLoading} onClick={doRefresh}>刷新行情</Button>
      </div>
      <div className="metrics">
        {[
          ['存续名义本金',formatMoney(activeNotional),'累计 '+formatMoney(totalNotional),'status=active'],
          ['占用保证金',formatMoney(activeMargin),'累计 '+formatMoney(totalMargin),'view=资金'],
          ['存续合约',activeContracts+' 笔','累计 '+totalContracts+' 笔','status=active'],
          ['其中已敲入',knockedInPositions.length+' 笔','本金 '+formatMoney(knockedInNotional),'status=ki'],
          ['已实现收益',formatMoney(totalSettledGain),'含已收派息 · 待结算 '+positions.filter(p=>isSettled(p)&&p.termination_payoff==null).length+' 笔','status=all&view=资金']
        ].map(([label,number,sub,path],index) => <button key={label} onClick={() => go(path)}>
          <span>{label}</span><strong>{masked && ![2,3].includes(index) ? '••••' : number}</strong>
          <small>{masked && [0,1,3].includes(index) ? '••••' : sub}</small>
        </button>)}
      </div>
      {/* 宽基指数行情 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <h3 style={{ margin: 0, fontSize: 16 }}>市场行情</h3>
        {autoRefresh && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div
              style={{
                width: 90,
                height: 4,
                borderRadius: 2,
                background: 'rgba(255,255,255,0.12)',
                overflow: 'hidden'
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${(remaining / intervalSec) * 100}%`,
                  background: '#38bdf8',
                  transition: 'width 1s linear'
                }}
              />
            </div>
            <span style={{ fontSize: 11, opacity: 0.6, fontVariantNumeric: 'tabular-nums', minWidth: 28 }}>
              {remaining}s
            </span>
          </div>
        )}
        <div style={{ flex: 1 }} />
        <Popover
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          trigger="click"
          placement="bottomRight"
          content={
            <div style={{ width: 220 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontWeight: 600 }}>自动刷新</span>
                <Switch checked={autoRefresh} onChange={(v) => setAutoRefresh(v)} />
              </div>
              <Segmented
                block
                value={intervalSec}
                onChange={(v) => setIntervalSec(v as number)}
                options={[
                  { label: '10秒', value: 10 },
                  { label: '30秒', value: 30 },
                  { label: '1分', value: 60 },
                  { label: '5分', value: 300 }
                ]}
              />
            </div>
          }
        >
          <Button
            type="text"
            size="small"
            icon={<ClockCircleOutlined style={{ color: autoRefresh ? '#38bdf8' : undefined }} />}
            style={{ opacity: autoRefresh ? 1 : 0.5 }}
          />
        </Popover>
        <Button
          type="text"
          size="small"
          icon={<ReloadOutlined spin={quoteLoading} />}
          onClick={() => doRefresh()}
          style={{ opacity: 0.5 }}
        />
      </div>
      <Row gutter={[12, 12]} style={{ marginBottom: 22 }}>
        {watchCodes.length === 0 ? (
          <Col span={24}>
            <div style={{ fontSize: 12, opacity: 0.4, padding: '12px 0' }}>
              暂未在「标的管理」中收藏任何标的。前往标的管理页，点击标的操作列的「收藏」即可将其添加到此处。
            </div>
          </Col>
        ) : (
          watchCodes.map((code) => {
            const q = quotes[code]
            const up = q ? q.change >= 0 : true
            const color = q ? (up ? '#ef4444' : '#22c55e') : undefined

            return (
              <Col span={6} key={code}>
                <Card className="glass-card index-card" variant="borderless">
                  <div style={{ marginBottom: 8 }}>
                    <button className="quote-link" onClick={()=>go('q='+encodeURIComponent(code))}>{q?.name || code} · {activePositions.filter(p=>p.underlying_code===code).length} 笔</button>
                    <small>{q?.updateTime || '暂无行情'}</small>
                  </div>
                {q ? (
                  <>
                    <div style={{ fontSize: 20, fontWeight: 700, color, letterSpacing: '-0.02em', marginBottom: 4 }}>
                      {q.price.toFixed(2)}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, fontWeight: 500, color }}>
                        {up ? '+' : ''}{q.change.toFixed(2)}
                      </span>
                      <span style={{
                        fontSize: 11,
                        fontWeight: 500,
                        color,
                        background: up ? 'rgba(239,68,68,0.07)' : 'rgba(34,197,94,0.07)',
                        padding: '1px 5px',
                        borderRadius: 3
                      }}>
                        {up ? '+' : ''}{q.changePct.toFixed(2)}%
                      </span>
                    </div>
                    <div style={{ marginTop: 8, display: 'flex', gap: 12, fontSize: 11, opacity: 0.5 }}>
                      <span>高 {q.high.toFixed(2)}</span>
                      <span>低 {q.low.toFixed(2)}</span>
                    </div>
                  </>
                ) : (
                  <div style={{ fontSize: 12, opacity: 0.35, padding: '8px 0' }}>
                    {quoteLoading ? '加载中...' : '--'}
                  </div>
                )}
              </Card>
            </Col>
            )
          })
        )}
      </Row>
      <div className="desk-head"><h3>今日关注</h3><span>{today}</span><span className="grow"/>
        <Button type="link" onClick={()=>navigate('/events')}>事件日历 →</Button>
      </div>
      <div className="focus-strip">
        {['敲出','派息'].map(kind => <button key={kind} onClick={()=>go('today='+kind)}>{kind}观察 <b>{events.filter(e=>e.kind===kind).length}</b></button>)}
        <button onClick={()=>go('risk=敲入')}>敲入预警 <b>{alerts.filter(a=>a.reasons.some(r=>r.label.includes('敲入'))).length}</b></button>
        <button onClick={()=>go('risk=行情异常')}>缺价或更新失败 <b>{unavailable.length}</b></button>
        <button onClick={()=>navigate('/contract-check')}>合约检查 →</button>
      </div>
      <section className="risk-panel" id="risk">
        <div className="desk-head"><h3>合约提醒 · {alerts.length}</h3><span className="grow"/>
          <Segmented value={filter} options={['当前','敲入','敲出','派息','已解除']} onChange={setFilter}/>
          <Button type="link" onClick={()=>navigate('/settings/alerts')}>预警设置</Button>
        </div>
        <p className="subtle">已取得价格 {activePositions.filter(p=>latestPrices[p.underlying_code || '']).length} / {activeContracts} 笔 · 缓存或盘中价格仅供观察，登记前请核对收盘价。已解除仅统计本次查看期间。</p>
        {!visibleEntries.length && <p className="empty-note">{!positions.length ? '暂无持仓，请新增合约或导入 CSV' : '当前筛选下没有预警记录'}</p>}
        {filter === '当前' && alertGroups.map(g => <Fragment key={g.kind}>
          <div className="risk-group-head">{g.kind} · {g.entries.length}</div>
          {g.entries.map(renderEntry)}
        </Fragment>)}
        {filter !== '当前' && visibleEntries.map(renderEntry)}
      </section>

    </div>
  )
}
