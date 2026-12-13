import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { DatePicker, InputNumber, Button, Drawer, Dropdown, Input, Modal, Select, Segmented, Table, Tag, message, Checkbox, Popover } from 'antd'
import type { TableProps } from 'antd'
import dayjs from 'dayjs'
import { usePositionStore } from '../stores/positionStore'
import { useMarketStore } from '../stores/marketStore'
import { useAlertSettingsStore } from '../stores/alertSettingsStore'
import { computeAlerts } from '../utils/alerts'
import { formatMoney, STATUS_MAP } from '../utils/format'
import { cushionBucket, alertKey, positionKey, settled, schedule, distance } from '../utils/portfolio'
import type { PositionData } from '../types/position'
import ObservationPlan from '../components/ObservationPlan'

export default function Positions() {
  const {positions,loading,fetchAll,remove} = usePositionStore()
  const {latestPrices,quoteInfo,failed,fetchLatestPrice,fetchBatchLatest} = useMarketStore()
  const config = useAlertSettingsStore()
  const navigate = useNavigate()
  const [params,setParams] = useSearchParams()
  const [menu,setMenu] = useState<{x:number;y:number;p:PositionData}>()
  const [selected,setSelected] = useState('')
  const [,setDeletingId] = useState<number|null>(null)
  const [compact,setCompact] = useState(localStorage.getItem('compact')==='true')
  const [widths,setWidths] = useState<Record<string,number>>(()=>JSON.parse(localStorage.getItem('portfolioWidths')||'{}'))
  const [layout,setLayout] = useState<Record<string,string[]>>(()=>JSON.parse(localStorage.getItem('portfolioOrder')||'{}'))
  const [hidden,setHidden] = useState<string[]>(() => (localStorage.getItem('hiddenCols')||'').split(',').filter(Boolean))
  const [refreshing,setRefreshing] = useState(false)
  const [sort,setSort] = useState(localStorage.getItem('portfolioSort') || 'next:ascend')
  const [field,order] = sort.split(':')
  const current = positions.find(p=>positionKey(p)===selected)
  const q = params.get('q') || ''
  const status = params.get('status') || 'active'
  const kind = params.get('type') || '全部'
  const view = params.get('view') || '盯市'
  const risk = params.get('risk') || '全部风险'
  const when = params.get('today') || '全部日期'
  const rangeStart = params.get('start')
  const rangeEnd = params.get('end')
  const today = dayjs().format('YYYY-MM-DD')
  function change(key:string,value:string) {
    const next = new URLSearchParams(params)
    value ? next.set(key,value) : next.delete(key)
    if(key!=='page') {next.delete('page');setSelected('')}
    if(key==='today') {next.delete('start');next.delete('end')}
    setParams(next,{replace:true})
  }
  useEffect(()=>{fetchAll()},[fetchAll])
  const codes = useMemo(()=>Array.from(new Set(positions.map(p=>p.underlying_code || '').filter(Boolean))),[positions])
  useEffect(()=>{codes.forEach(code=>void fetchLatestPrice(code))},[codes,fetchLatestPrice])
  const alerts = computeAlerts(positions, latestPrices, config)
  const price = (p:PositionData) => latestPrices[p.underlying_code || '']
  const info = (p:PositionData) => (failed[p.underlying_code || '']?'更新失败 · ':'')+(quoteInfo[p.underlying_code || '']||'暂无行情')
  const ki = (p:PositionData) => Number(p.initial_price)*Number(p.knock_in_barrier)
  const plans = useMemo(()=>new Map(positions.map(p=>[positionKey(p),schedule(p)])),[positions])
  const plan = (p:PositionData)=>plans.get(positionKey(p)) || []
  const rows = positions.filter(p=>{
    if(params.has('cushion') && params.get('cushion')!==cushionBucket(p,price(p)))return false
    if(params.has('broker') && params.get('broker')!==(p.broker||'未填写'))return false
    if(status==='active' && settled(p) || status==='ki' && p.status!=='knocked_in' || status==='settled' && !settled(p)) return false
    if(kind!=='全部' && p.structure_type!==kind) return false
    if(![p.broker,p.product_name,p.contract_no,p.underlying,p.underlying_code].join(' ').toLowerCase().includes(q.trim().toLowerCase())) return false
    if(risk==='行情异常') { if(price(p) && !failed[p.underlying_code||'']) return false }
    else if(risk!=='全部风险' && !alerts.some(a=>alertKey(a)===positionKey(p) && a.reasons.some(r=>r.label.includes(risk)))) return false
    if(when==='自定义')return !settled(p) && plan(p).some(e=>(!rangeStart||e.date>=rangeStart)&&(!rangeEnd||e.date<=rangeEnd))
    if(when==='本月')return !settled(p) && plan(p).some(e=>e.date>=today && e.date.slice(0,7)===today.slice(0,7))
    return when==='全部日期' || !settled(p) && plan(p).some(e=>when==='7天内'
      ? e.date>=today && e.date<=dayjs().add(6,'day').format('YYYY-MM-DD')
      : e.date===today && (when==='今天'||e.kind===when))
  })
  const nextEvent = (p:PositionData) => settled(p) ? undefined : plan(p).find(e=>e.date>=today)
  const detail = (p:PositionData,edit=false) => navigate('/positions/'+p.structure_type+'/'+p.id+(edit?'/edit':''),{state:{from:'/positions?'+params}})
  useEffect(()=>{
    const keydown = (e:KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase()==='f') {
        e.preventDefault()
        document.getElementById('position-search')?.focus()
      }
    }
    window.addEventListener('keydown',keydown)
    return ()=>window.removeEventListener('keydown',keydown)
  },[])
  const handleDelete = async (id: number, structureType: string) => {
    setDeletingId(id)
    try {
      await remove(id, structureType)
      message.success('已删除持仓')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      message.error(
        msg.includes('No handler')
          ? '删除失败：主进程未生效，请完全退出并重启本应用后重试'
          : `删除失败：${msg}`
      )
    } finally {
      setDeletingId(null)
    }
  }

  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)

  const handleExport = async () => {
    setExporting(true)
    try {
      const r = await window.api.positions.exportCsv()
      if (r.canceled) return
      if (r.ok) message.success(`已导出 ${r.count} 条持仓：${r.path}`)
      else message.error(`导出失败：${r.error || '未知错误'}`)
    } catch (err) {
      message.error(`导出失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setExporting(false)
    }
  }

  const handleImport = async () => {
    setImporting(true)
    try {
      const r = await window.api.positions.importCsv()
      if (r.canceled) return
      if (r.ok) {
        message.success(`成功导入 ${r.imported} 条持仓${r.failed ? `，${r.failed} 条失败` : ''}`)
        fetchAll()
      } else {
        message.error(`导入失败：${r.error || '未知错误'}`)
      }
    } catch (err) {
      message.error(`导入失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setImporting(false)
    }
  }

  type Column = NonNullable<TableProps<PositionData>['columns']>[number]
  const column = (key:string,title:string,width:number,display:(p:PositionData)=>React.ReactNode,
    value?:(p:PositionData)=>string|number|undefined):Column => ({
      key,title,width:widths[key]||width,align:['notional','price','margin','payoff'].includes(key)?'right':'left',render:(_,p)=>display(p),
      sorter:value ? (a,b) => {
        const x=value(a),y=value(b)
        if(x==null || y==null) return ((x==null?1:0)-(y==null?1:0))*(order==='descend'?-1:1)
        return x<y?-1:x>y?1:0
      }:undefined,
      sortOrder:field===key ? (order==='ascend'?'ascend':'descend') : null
    })
  const columns:Column[] = [
    {...column('contract','合约 / 标的',178,p=><><b>{p.contract_no || p.product_name || positionKey(p)}</b>
      <small>{p.structure_type==='phoenix'?'凤凰':'雪球'} · {p.underlying_code}</small></>,p=>p.contract_no),fixed:'left'},
    column('notional','名义本金',126,p=>formatMoney(p.notional||0),p=>p.notional),
    column('price','现价',155,p=><>{price(p)?.toFixed(2)||'—'}<small>{info(p)}</small></>,price),
    column('ki','敲入距离',140,p=>settled(p)?'—':p.status==='knocked_in'?'已敲入':distance(price(p),ki(p),true),
      p=>price(p)&&ki(p)&&!settled(p)&&!p.is_ki?1-ki(p)/price(p):undefined),
    column('next','下一观察',148,p=>{
      const e=nextEvent(p)
      return e?<>{e.date.slice(5)} · {e.kind}<small>{distance(price(p),e.level)}</small></>:'—'
    },p=>nextEvent(p)?.date),
    column('margin','保证金',124,p=>formatMoney((p.notional||0)*(p.margin_ratio||0)),p=>(p.notional||0)*(p.margin_ratio||0)),
    column('payoff','了结净收益',132,p=>!settled(p)?'—':p.termination_payoff==null?'待结算':formatMoney(p.termination_payoff),p=>settled(p)?p.termination_payoff??undefined:undefined),
    column('broker','交易对手',142,p=>p.broker||'—',p=>p.broker),
    column('start','起息日',130,p=>p.trade_start_date,p=>p.trade_start_date),
    column('end','最后敲出观察日',164,p=>plan(p).filter(e=>e.kind==='敲出').at(-1)?.date,p=>plan(p).filter(e=>e.kind==='敲出').at(-1)?.date),
    column('status','状态',100,p=><Tag color={STATUS_MAP[p.status||'']?.color}>{STATUS_MAP[p.status||'']?.label||'待核'}</Tag>),
    column('more','',60,p=><Dropdown menu={{items:[{key:'detail',label:'完整详情'},{key:'edit',label:'编辑合约'},{key:'delete',label:'删除',danger:true}],
      onClick:({key,domEvent})=>{
        domEvent.stopPropagation()
        if(key!=='delete') return detail(p,key==='edit')
        Modal.confirm({title:'永久删除 '+(p.contract_no||positionKey(p))+' 及其事件记录？',okText:'删除',okButtonProps:{danger:true},
          onOk:()=>handleDelete(p.id!,p.structure_type!)})
      }}} trigger={['click']}><Button aria-label="更多操作" onClick={e=>e.stopPropagation()} type="text">•••</Button></Dropdown>)
  ]
  const choices = view==='资金'?['notional','margin','payoff','broker']:view==='条款'?['broker','start','end','notional']:['notional','price','ki','next']
  const ordered = [...new Set([...(layout[view]||[]),...choices])].filter(key=>choices.includes(key))
  const findCol = (key:string)=>columns.find(c=>c.key===key)!
  const visible = ['contract',...ordered.filter(k=>!hidden.includes(k)),'status','more'].map(findCol)
  function reorder(index:number,step:number){
    const next=[...ordered]
    next.splice(index+step,0,...next.splice(index,1))
    const updated={...layout,[view]:next}
    setLayout(updated)
    localStorage.setItem('portfolioOrder',JSON.stringify(updated))
  }
  const [sortCol] = visible.filter(c=>c.key===field)
  const sorted = [...rows]
  if(typeof sortCol?.sorter==='function') sorted.sort(sortCol.sorter)
  if(sortCol && order==='descend') sorted.reverse()
  const page = Math.min(Number(params.get('page'))||1,Math.ceil(rows.length/15)||1)
  function move(step:number) {
    const index=sorted.findIndex(p=>positionKey(p)===selected)+step
    if(!sorted[index]) return
    setSelected(positionKey(sorted[index]))
    change('page',String(Math.floor(index/15)+1))
  }
  useEffect(()=>{
    const keyboard=(e:KeyboardEvent)=>{
      if((e.target as HTMLElement).closest('input,textarea,button,.ant-select,.ant-modal'))return
      if(e.key==='Escape'){setMenu(undefined);setSelected('')}
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        e.preventDefault()
        if(!current && sorted.length)setSelected(positionKey(sorted[(page-1)*15]))
        else move(e.key==='ArrowDown'?1:-1)
      }
      if(!current)return
      if(e.key==='Enter')detail(current)
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='e'){e.preventDefault();detail(current,true)}
    }
    const close=()=>setMenu(undefined)
    window.addEventListener('keydown',keyboard)
    window.addEventListener('click',close)
    return ()=>{window.removeEventListener('keydown',keyboard);window.removeEventListener('click',close)}
  })
  const picker=(key:string,value:string,options:string[])=><Select aria-label={key==='risk'?'风险筛选':'观察日期'} value={value}
    style={{minWidth:120}} onChange={v=>change(key,v)} options={options.map(v=>({value:v,label:['敲出','派息'].includes(v)&&key==='today'?'今日'+v:v}))}/>
  return <div className="desk">
    <div className="desk-head"><h2>持仓管理</h2><span>{rows.length} / {positions.length} 笔</span><span className="grow"/>
      <Button loading={refreshing} onClick={async()=>{setRefreshing(true);try{await fetchBatchLatest(codes)}finally{setRefreshing(false)}}}>刷新行情</Button>
      <Button loading={importing} onClick={handleImport}>导入 CSV</Button>
      <Button loading={exporting} onClick={handleExport}>导出全部</Button>
      <Dropdown menu={{items:[{key:'snowball',label:'新增雪球'},{key:'phoenix',label:'新增凤凰'}],onClick:({key})=>navigate('/positions/new?type='+key)}} trigger={['click']}>
        <Button type="primary">新增合约 ▾</Button>
      </Dropdown>
    </div>
    <section className="risk-panel">
      <div className="desk-head">
        <Input id="position-search" autoFocus={params.has('focus')} style={{flex:'1 1 220px'}} allowClear placeholder="合约编号、标的、名称或交易对手" value={q} onChange={e=>change('q',e.target.value)}/>
        <Segmented value={kind} onChange={v=>change('type',v)} options={[{label:'全部',value:'全部'},{label:'雪球',value:'snowball'},{label:'凤凰',value:'phoenix'}]}/>
        <Segmented value={status} onChange={v=>change('status',v)} options={['active','ki','settled','all'].map((value,i)=>({value,label:['存续','已敲入','已了结','全部'][i]}))}/>
      </div>
      <div className="desk-head">
        {['broker','cushion'].filter(key=>params.has(key)).map(key=><Tag key={key} closable onClose={()=>change(key,'')}>{params.get(key)}</Tag>)}
        {picker('risk',risk,['全部风险','敲入','敲出','派息','行情异常'])}
        {picker('today',when,['全部日期','今天','7天内','本月','自定义','敲出','派息'])}
        {when==='自定义' && <DatePicker.RangePicker value={rangeStart&&rangeEnd?[dayjs(rangeStart),dayjs(rangeEnd)]:null} onChange={dates=>{
          const next=new URLSearchParams(params)
          if(dates){next.set('start',dates[0]!.format('YYYY-MM-DD'));next.set('end',dates[1]!.format('YYYY-MM-DD'))}
          else {next.delete('start');next.delete('end')}
          next.delete('page')
          setParams(next,{replace:true})
        }}/>}
        <Button type="text" onClick={()=>setParams({},{replace:true})}>重置</Button><span className="grow"/>
        <Segmented value={view} options={['盯市','资金','条款']} onChange={v=>change('view',v)}/>
        <Popover trigger="click" content={<div className="column-options">
          <Checkbox checked={compact} onChange={e=>{setCompact(e.target.checked); localStorage.setItem('compact',String(e.target.checked))}}>紧凑行距</Checkbox>
          {ordered.map(findCol).map((c,index)=><div className="column-choice" key={c.key}><Checkbox checked={!hidden.includes(String(c.key))} onChange={e=>{
            const next=e.target.checked?hidden.filter(x=>x!==c.key):[...hidden,String(c.key)]
            setHidden(next);localStorage.setItem('hiddenCols',next.join(','))
          }}>{String(c.title)}</Checkbox>
            <InputNumber size="small" min={95} max={400} step={10} aria-label={String(c.title)+'宽度'} value={Number(c.width)} onChange={width=>{
              if(!width)return
              const next={...widths,[String(c.key)]:width}
              setWidths(next);localStorage.setItem('portfolioWidths',JSON.stringify(next))
            }}/>
            <Button size="small" aria-label="左移" disabled={!index} onClick={()=>reorder(index,-1)}>←</Button>
            <Button size="small" aria-label="右移" disabled={index===ordered.length-1} onClick={()=>reorder(index,1)}>→</Button>
          </div>)}</div>}><Button>显示设置</Button></Popover>
      </div>
      <Table<PositionData> rowKey={positionKey} loading={loading} size={compact?'small':'middle'} columns={visible}
        dataSource={rows} scroll={{x:visible.reduce((sum,col)=>sum+Number(col.width),0),y:'calc(100vh - 380px)'}} pagination={{current:page,pageSize:15,showSizeChanger:false,hideOnSinglePage:true}}
        locale={{emptyText:positions.length?'没有符合条件的合约，请调整筛选或重置':'暂无持仓，请新增合约或导入 CSV'}}
        onChange={(pagination,_,sorter,extra)=>{
          change('page',String(pagination.current||1))
          if(extra.action==='sort'&&!Array.isArray(sorter)){
            const next=sorter.order?sorter.columnKey+':'+sorter.order:''
            setSort(next);localStorage.setItem('portfolioSort',next)
          }
        }}
        rowClassName={p=>positionKey(p)===selected?'chosen':''}
        onRow={p=>({tabIndex:0,onContextMenu:e=>{
          e.preventDefault()
          setMenu({x:Math.min(window.innerWidth-175,e.clientX),y:Math.min(window.innerHeight-150,e.clientY),p})
        },style:{cursor:'pointer'},onClick:()=>setSelected(positionKey(p)),onDoubleClick:()=>detail(p),
          onKeyDown:e=>{if(e.key==='Enter'&&e.target===e.currentTarget) {e.stopPropagation();detail(p)}}})}/>
    </section>
    {menu && <div className="review-pane" style={{position:'fixed',left:menu.x,top:menu.y,zIndex:1100,padding:6,gap:2}}>
      <Button type="text" onClick={()=>setSelected(positionKey(menu.p))}>快速预览</Button>
      <Button type="text" onClick={()=>detail(menu.p)}>查看完整详情</Button>
      <Button type="text" onClick={()=>detail(menu.p,true)}>编辑合约</Button>
    </div>}
    <Drawer open={!!current} mask={false} width="min(440px,45vw)" onClose={()=>setSelected('')}
      title={current?.contract_no||current?.product_name||'合约预览'} extra={<><Button onClick={()=>move(-1)}>上一笔</Button><Button onClick={()=>move(1)}>下一笔</Button></>}>
      {current && <div className="desk">
        <div className="desk-head"><Button type="primary" onClick={()=>detail(current)}>完整详情</Button><Button onClick={()=>detail(current,true)}>编辑合约</Button></div>
        <h3>{current.underlying_code} · {price(current)?.toFixed(2)||'—'}</h3><small>{info(current)}</small>
        <p>{current.broker} · 名义本金 {formatMoney(current.notional||0)}</p>
        <p>敲入线 {ki(current)>0?ki(current).toFixed(2):'—'} · {distance(price(current),ki(current),true)}</p>
        <Button onClick={()=>navigate('/positions/new?type='+current.structure_type+'&copy='+current.id)}>复制条款新建</Button>
        <ObservationPlan position={current}/>
      </div>}
    </Drawer>
  </div>
}
