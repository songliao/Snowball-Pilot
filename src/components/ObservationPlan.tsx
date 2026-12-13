import { useState } from 'react'
import dayjs from 'dayjs'
import { Button } from 'antd'
import { schedule, ledger, settled } from '../utils/portfolio'
import type { PositionData } from '../types/position'

export default function ObservationPlan({position:p}:{position:PositionData}) {
  const [expanded,setExpanded] = useState(false)
  const today = dayjs().format('YYYY-MM-DD')
  const receipts = ledger(p)
  const all = schedule(p).filter(e=>!settled(p)||!p.termination_date||e.date<=p.termination_date)
  const rows = expanded || settled(p) ? all : all.filter(e=>e.date>=today)
  return <section className="desk risk-panel">
    <div className="desk-head"><h3>观察计划</h3><span className="grow"/>
      {!settled(p) && <Button size="small" onClick={()=>setExpanded(!expanded)}>{expanded?'仅看后续':'含历史'}</Button>}
    </div>
    {receipts===null && <p role="alert">旧派息记录待核对，暂不按期展示。</p>}
    {!rows.length && <p className="subtle">没有对应观察期</p>}
    {rows.map((e,i)=>{
      const row = e.kind==='派息' && receipts?.find(r=>r.observation===e.date)
      return <div key={i} className="plan-line">
        <span>{e.date}</span><span>{e.kind}</span><b>{e.level>0?e.level.toFixed(2):'—'}</b>
        <small>{row?'已收 '+row.amount+' 元 · '+(row.payment||'到账日待核'):e.date===today?'今日观察':e.date>today?'待观察':'已过观察日'}</small>
      </div>
    })}
  </section>
}
