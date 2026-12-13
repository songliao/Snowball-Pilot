import { useState, useEffect, useMemo, type ReactNode } from 'react'
import { useNavigate, useParams, useLocation } from 'react-router-dom'
import {
  Card, Form, Input, InputNumber, DatePicker, Select, Button, Row, Col,
  Space, Typography, message, Tag, Tooltip, Checkbox, theme, Modal, Alert
} from 'antd'
import {
  InfoCircleOutlined,
  RiseOutlined,
  FallOutlined,
  SafetyCertificateOutlined,
  RedoOutlined,
  CalculatorOutlined,
  GiftOutlined,
  EditOutlined,
  CheckOutlined,
  RollbackOutlined,
  FileTextOutlined
} from '@ant-design/icons'
import dayjs from 'dayjs'
import { usePositionStore } from '../stores/positionStore'
import { parseContractText, type ParsedContract } from '../utils/contractParser'

const { Title } = Typography

function SectionHeader({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="bookkeeping-section-divider">
      <span className="bookkeeping-section-title">
        <span className="nav-icon-circle">{icon}</span>
        <span>{children}</span>
      </span>
      <span className="bookkeeping-section-line" />
    </div>
  )
}

const parseJsonArray = <T,>(s?: string): T[] => {
  try {
    const data = s ? JSON.parse(s) : []
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

// 解析用空格/逗号/换行分隔的日期文本，归一化为 YYYY-MM-DD 数组
const parseDateList = (input?: string): string[] => {
  if (!input) return []
  return input
    .split(/[\s,，、]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => {
      const d = dayjs(t)
      return d.isValid() ? d.format('YYYY-MM-DD') : null
    })
    .filter((x): x is string => x !== null)
}

// 解析用空格/逗号/换行分隔的数值文本（可带 % 或不带），返回 number 数组
const parseNumberList = (input?: string): number[] => {
  if (!input) return []
  return input
    .split(/[\s,，、；;]+/)
    .map((t) => t.trim().replace(/[%％]/g, '').trim())
    .filter(Boolean)
    .map(Number)
    .filter((n) => !Number.isNaN(n))
}

const parseStringList = (input?: string): string[] => {
  if (!input) return []
  return input
    .split(/[\s,，、；;]+/)
    .map((t) => t.trim())
    .filter(Boolean)
}

export default function PositionForm({ readOnly = false, bare = false }: { readOnly?: boolean; bare?: boolean }) {
  const { id, type } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const copyId = new URLSearchParams(location.search).get('copy')
  const [form] = Form.useForm()
  const [original,setOriginal] = useState<Awaited<ReturnType<typeof window.api.positions.getById>>>(null)
  const draftKey = 'contract-draft-' + (new URLSearchParams(location.search).get('type') || 'snowball')
  const [draft,setDraft] = useState(()=>!id && !!sessionStorage.getItem(draftKey))
  function storeDraft() {
    if(id || readOnly) return
    const data = form.getFieldsValue()
    sessionStorage.setItem(draftKey,JSON.stringify({...data,trade_start_date:data.trade_start_date?.format('YYYY-MM-DD'),phoenix:isPhoenix}))
  }
  function restoreDraft() {
    const data = JSON.parse(sessionStorage.getItem(draftKey)||'{}')
    form.setFieldsValue({...data,trade_start_date:data.trade_start_date ? dayjs(data.trade_start_date):null})
    setIsPhoenix(!!data.phoenix)
    setDirty(true)
    setDraft(false)
  }
  const [dirty,setDirty] = useState(false)
  const notional = Form.useWatch('notional',form)
  const initial = Form.useWatch('initial_price',form)
  const ki = Form.useWatch('knock_in_barrier',form)
  const marginPct = Form.useWatch('margin_ratio',form)
  const [saving, setSaving] = useState(false)
  const [isPhoenix, setIsPhoenix] = useState(false)
  const isEdit = !!id
  const koDatesCount = parseDateList(Form.useWatch('knock_out_dates', form)).length
  const koBarriersCount = parseNumberList(Form.useWatch('knock_out_barriers', form)).length
  const koCouponsCount = parseNumberList(Form.useWatch('knock_out_coupons', form)).length
  const couponDatesCount = parseDateList(Form.useWatch('coupon_dates', form)).length
  const { token } = theme.useToken()
  const { create, update, current } = usePositionStore()
  const [underlyingOptions, setUnderlyingOptions] = useState<{ label: string; value: string }[]>([])

  // 导入交易：在新增（非编辑）页面内通过「导入交易」按钮展开，粘贴合约文本自动填充
  const isImportMode = new URLSearchParams(location.search).get('import') === '1'
  const [importOpen, setImportOpen] = useState(isImportMode)
  const [contractText, setContractText] = useState('')
  const [importWarnings, setImportWarnings] = useState<string[]>([])

  const handleParseContract = () => {
    const parsed = parseContractText(contractText)
    const values: Record<string, unknown> = { ...parsed }
    delete (values as { warnings?: string[] }).warnings
    // 日期字段需转换为 Dayjs 以适配 DatePicker
    if (parsed.trade_start_date) {
      values.trade_start_date = dayjs(parsed.trade_start_date)
    }
    sessionStorage.setItem(draftKey,JSON.stringify({...values,trade_start_date:parsed.trade_start_date,phoenix:parsed.structureType==='phoenix'}))
    setIsPhoenix(parsed.structureType === 'phoenix')
    form.setFieldsValue(values)
    setDirty(true)
    setDraft(false)
    // 存在未映射字段时保持弹窗展开，让用户看到忽略了什么；全部识别成功则直接关闭
    if ((parsed.warnings?.length ?? 0) > 0) {
      setImportWarnings(parsed.warnings ?? [])
      message.success('已解析并填充表单，未识别的字段见弹窗内提示')
    } else {
      setImportWarnings([])
      setImportOpen(false)
      message.success('已解析并填充字段，请核对后保存')
    }
  }

  useEffect(() => {
    window.api.prices
      .getCodes()
      .then((rows) =>
        setUnderlyingOptions(
          rows.map((r) => ({
            label: r.code,
            value: r.code
          }))
        )
      )
      .catch(() => setUnderlyingOptions([]))
  }, [])

  const currentCode = Form.useWatch('underlying_code', form)
  const underlyingSelectOptions = useMemo(() => {
    if (currentCode && !underlyingOptions.some((o) => o.value === currentCode)) {
      return [{ label: currentCode, value: currentCode }, ...underlyingOptions]
    }
    return underlyingOptions
  }, [underlyingOptions, currentCode])

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    setIsPhoenix(params.get('type') === 'phoenix')
  }, [location.search])

  useEffect(() => {
    if (!id && !copyId) return
    let cancelled = false
    const load = async () => {
      const current = await window.api.positions.getById(Number(id || copyId), type || new URLSearchParams(location.search).get('type') || undefined)
      if(cancelled) return
      if (!current) {
        message.error('未找到该持仓')
        navigate('/positions')
        return
      }
      if(!id) {
        current.contract_no = ''
        current.notes = ''
        current.termination_date = ''
        current.termination_payoff = null
        current.is_ki = false
        current.coupon_received = '[]'
        current.coupon_payment_dates = '[]'
        setDirty(true)
      } else setOriginal(current)
      setIsPhoenix(current.structure_type === 'phoenix')
      const isPhx = current.structure_type === 'phoenix'
      form.setFieldsValue({
        ...current,
        notional: current.notional,
        initial_price: current.initial_price,
        trade_start_date: current.trade_start_date || current.interest_start_date
          ? dayjs(current.trade_start_date || current.interest_start_date)
          : null,
        knock_in_barrier: ((current.knock_in_barrier ?? current.knock_in_pct) ?? 0) * 100,
        coupon_rate: (current.coupon_rate ?? 0) * 100,
        margin_ratio: ((current.margin_ratio ?? current.margin_rate) ?? 0) * 100,
        coupon_barrier: (current.coupon_barrier ?? 0) * 100,
        // 雪球簿记字段
        knock_out_barriers: parseJsonArray<number>(current.knock_out_barriers).join('\n'),
        knock_out_coupons: parseJsonArray<number>(current.knock_out_coupons).join('\n'),
        knock_out_dates: parseJsonArray<string>(current.knock_out_dates).join('\n'),
        knock_out_enhance_participation: (current.knock_out_enhance_participation ?? 0) * 100,
        maturity_coupon: ((isPhx ? current.dividend_coupon : current.maturity_coupon) ?? 0) * 100,
        knock_in_observation: current.knock_in_observation || 'daily',
        knock_in_strike: ((current.knock_in_strike ?? current.knock_in_strike_pct) ?? 100) * 100,
        knock_in_participation: (current.knock_in_participation ?? 100) * 100,
        max_loss_pct: (current.max_loss_pct ?? 0) * 100,
        rebate_annual_pct: (current.rebate_annual_pct ?? 0) * 100,
        rebate_absolute_back_pct: (current.rebate_absolute_back_pct ?? 0) * 100,
        rebate_absolute_front_pct: (current.rebate_absolute_front_pct ?? 0) * 100,
        accrual_basis: current.accrual_basis || 'both',
        accrual_settle_tplus: current.accrual_settle_tplus || 0,
        abs_fee_pct: (current.abs_fee_pct ?? 0) * 100,
        annual_fee_pct: (current.annual_fee_pct ?? 0) * 100,
        income_dividend_pct: (current.income_dividend_pct ?? 0) * 100,
        termination_date: current.termination_date ? dayjs(current.termination_date) : null,
        termination_payoff: current.termination_payoff ?? undefined,
        // 凤凰簿记字段
        coupon_dates: parseJsonArray<string>(current.coupon_dates).join('\n'),
        coupon_received: parseJsonArray<string>(current.coupon_received).join('\n'),
        coupon_payment_dates: parseJsonArray<string>(current.coupon_payment_dates).join('\n'),
        is_ki: !!current.is_ki
      })
    }
    load().catch(()=>message.error("读取合约失败"))
    return ()=>{cancelled=true}
  }, [id, type, copyId, location.search, navigate, form])

  useEffect(()=>{
    if(readOnly) return
    const shortcut = (e:KeyboardEvent) => {
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s') {
        e.preventDefault()
        if(!saving&&!importOpen)form.submit()
      }
    }
    const leave = (e:BeforeUnloadEvent)=>{if(dirty)e.preventDefault()}
    window.addEventListener('keydown',shortcut)
    window.addEventListener('beforeunload',leave)
    return ()=>{window.removeEventListener('keydown',shortcut);window.removeEventListener('beforeunload',leave)}
  },[form,readOnly,dirty,saving,importOpen])

  const handleSubmit = async (values: any) => {
    if (saving || (id && !original)) return
    if (!(values.notional > 0 && values.initial_price > 0)) {message.error('本金和期初价格必须大于零');return}
    const duplicate = usePositionStore.getState().positions.some(p=>p.contract_no && p.contract_no.trim().toLowerCase()===values.contract_no?.trim().toLowerCase()
      && p.structure_type===(isPhoenix?'phoenix':'snowball') && p.id!==Number(id))
    if(duplicate && !window.confirm('已有相同结构及编号的合约，确认继续保存？')) return
    for (const raw of [values.knock_out_dates,...(isPhoenix?[values.coupon_dates]:[])]) {
      const list = parseDateList(raw)
      if(!list.length || list.length !== String(raw).trim().split(/[\s,，、]+/).length || list.some((x,i)=>i>0 && x<=list[i-1])) {
        message.error("观察日期须有效、不重复并按时间递增")
        return
      }
    }
    if (original && isPhoenix && parseJsonArray(original.coupon_received).length &&
        JSON.stringify(parseJsonArray(original.coupon_dates))!==JSON.stringify(parseDateList(values.coupon_dates))) {
      message.error("已登记派息，修改观察期可能导致金额错位，请先核对历史记录")
      return
    }
    setSaving(true)
    try {
      if (isPhoenix) {
        const dates = parseDateList(values.knock_out_dates)
        const barriers = parseNumberList(values.knock_out_barriers)
        const dividendDates = parseDateList(values.coupon_dates)
        if (dates.length !== barriers.length) {
          message.error('敲出观察日、敲出障碍价格的数量必须一致')
          return
        }
        const margin = Number(values.margin_ratio || 0)
        const v = {
          product_name: values.product_name,
          broker: values.broker,
          underlying_code: values.underlying_code,
          notional: Number(values.notional),
          initial_price: Number(values.initial_price || 0),
          trade_start_date: values.trade_start_date ? values.trade_start_date.format('YYYY-MM-DD') : '',
          knock_in_barrier: Number(values.knock_in_barrier || 0) / 100,
          coupon_rate: Number(values.coupon_rate || 0) / 100,
          margin_ratio: margin / 100,
          status: id ? undefined : "active",
          notes: values.notes || '',
          structure_type: 'phoenix',
          coupon_barrier: Number(values.coupon_barrier || 0) / 100,
          contract_no: values.contract_no || '',
          knock_out_dates: JSON.stringify(dates),
          knock_out_barriers: JSON.stringify(barriers),
          knock_out_coupons: '',
          knock_out_enhance_participation: 0,
          knock_in_observation: values.knock_in_observation || 'daily',
          knock_in_strike: Number(values.knock_in_strike ?? 100) / 100,
          knock_in_participation: Number(values.knock_in_participation ?? 100) / 100,
          max_loss_pct:
            values.max_loss_pct != null && values.max_loss_pct !== ''
              ? Number(values.max_loss_pct) / 100
              : margin / 100,
          rebate_annual_pct: Number(values.rebate_annual_pct || 0) / 100,
          rebate_absolute_back_pct: Number(values.rebate_absolute_back_pct || 0) / 100,
          rebate_absolute_front_pct: Number(values.rebate_absolute_front_pct || 0) / 100,
          accrual_basis: values.accrual_basis || 'both',
          accrual_settle_tplus: Number(values.accrual_settle_tplus || 0),
          abs_fee_pct: Number(values.abs_fee_pct || 0) / 100,
          annual_fee_pct: Number(values.annual_fee_pct || 0) / 100,
          income_dividend_pct: Number(values.income_dividend_pct || 0) / 100,
          coupon_dates: JSON.stringify(dividendDates),
          is_ki: id ? undefined : false,
          termination_date: values.termination_date ? values.termination_date.format('YYYY-MM-DD') : '',
          termination_payoff: values.termination_payoff != null && values.termination_payoff !== '' ? Number(values.termination_payoff) : null
        }
        if (id) await update(Number(id), v)
        else await create(v)
      } else {
        const dates = parseDateList(values.knock_out_dates)
        const barriers = parseNumberList(values.knock_out_barriers)
        const coupons = parseNumberList(values.knock_out_coupons)
        if (dates.length !== barriers.length || barriers.length !== coupons.length) {
          message.error('敲出观察日、敲出障碍价格、敲出票息的数量必须一致')
          return
        }
        const margin = Number(values.margin_ratio || 0)
        const v = {
          product_name: values.product_name,
          broker: values.broker,
          underlying_code: values.underlying_code,
          notional: Number(values.notional),
          initial_price: Number(values.initial_price || 0),
          trade_start_date: values.trade_start_date ? values.trade_start_date.format('YYYY-MM-DD') : '',
          knock_in_barrier: Number(values.knock_in_barrier || 0) / 100,
          margin_ratio: margin / 100,
          status: id ? undefined : "active",
          notes: values.notes || '',
          structure_type: 'snowball',
          coupon_barrier: 0,
          coupon_dates: '',
          contract_no: values.contract_no || '',
          knock_out_barriers: JSON.stringify(barriers),
          knock_out_coupons: JSON.stringify(coupons),
          knock_out_dates: JSON.stringify(dates),
          knock_out_enhance_participation: Number(values.knock_out_enhance_participation || 0) / 100,
          maturity_coupon: Number(values.maturity_coupon || 0) / 100,
          knock_in_observation: values.knock_in_observation || 'daily',
          knock_in_strike: Number(values.knock_in_strike ?? 100) / 100,
          knock_in_participation: Number(values.knock_in_participation ?? 100) / 100,
          max_loss_pct:
            values.max_loss_pct != null && values.max_loss_pct !== ''
              ? Number(values.max_loss_pct) / 100
              : margin / 100,
          rebate_annual_pct: Number(values.rebate_annual_pct || 0) / 100,
          rebate_absolute_back_pct: Number(values.rebate_absolute_back_pct || 0) / 100,
          rebate_absolute_front_pct: Number(values.rebate_absolute_front_pct || 0) / 100,
          accrual_basis: values.accrual_basis || 'both',
          accrual_settle_tplus: Number(values.accrual_settle_tplus || 0),
          abs_fee_pct: Number(values.abs_fee_pct || 0) / 100,
          annual_fee_pct: Number(values.annual_fee_pct || 0) / 100,
          income_dividend_pct: Number(values.income_dividend_pct || 0) / 100,
          termination_date: values.termination_date ? values.termination_date.format('YYYY-MM-DD') : '',
          termination_payoff: values.termination_payoff != null && values.termination_payoff !== '' ? Number(values.termination_payoff) : null,
          is_ki: id ? undefined : false
        }
        if (id) await update(Number(id), v)
        else await create(v)
      }
      message.success(id ? '持仓已更新' : '持仓已创建')
      if(!id)sessionStorage.removeItem(draftKey)
      setDirty(false)
      navigate(location.state?.from || '/positions')
    } catch (e) {
      message.error('保存失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSaving(false)
    }
  }

  const label = isPhoenix ? '凤凰' : '雪球'

  // bare（详情页翻面只读）时套用玻璃外框并撑满容器，与普通玻璃卡片风格一致
  const cardClass = bare ? 'bookkeeping-card glass-card bookkeeping-card--bare' : 'bookkeeping-card'

  const formBody = (
    <Card className={cardClass}>
      <Form
        form={form}
        className="bookkeeping-form"
        layout="vertical"
        disabled={readOnly}
        requiredMark={(label, { required }) =>
            required ? (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                {label}
                    <Tooltip title="必填项">
                      <InfoCircleOutlined style={{ color: token.colorTextTertiary, fontSize: 12 }} />
                    </Tooltip>
              </span>
            ) : (
              label
            )
          }
          initialValues={{
            underlying_code: '000905.SH',
            coupon_rate: 15,
            margin_ratio: 0,
            // 雪球默认
            knock_in_barrier: 75,
            knock_in_observation: 'daily',
            knock_in_strike: 100,
            knock_in_participation: 100,
            knock_out_enhance_participation: 0,
            maturity_coupon: 0,
            accrual_basis: 'both',
            accrual_settle_tplus: 0,
            rebate_annual_pct: 0,
            rebate_absolute_back_pct: 0,
            rebate_absolute_front_pct: 0,
            abs_fee_pct: 0,
            annual_fee_pct: 0,
            income_dividend_pct: 0,
            termination_payoff: undefined,
            // 凤凰默认
            coupon_barrier: 80
          }}
          scrollToFirstError
          onValuesChange={()=>{setDirty(true);setDraft(false);storeDraft()}}
          onFinish={handleSubmit}
        >
          {/* 基本信息 */}
          <SectionHeader icon={<InfoCircleOutlined />}>基本信息</SectionHeader>
          <Row gutter={16}>
            <Col xs={24} sm={12} md={8}>
              <Form.Item label="产品名称" name="product_name">
                <Input placeholder="如：中证500雪球第12期" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={8}>
              <Form.Item label="交易对手方" name="broker">
                <Input placeholder="券商 / 交易对手" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={8}>
              <Form.Item label="合约编号" name="contract_no">
                <Input placeholder="如：HT-2024-001" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={8}>
              <Form.Item label="挂钩标的" name="underlying_code" rules={[{ required: true, message: '请选择挂钩标的' }]}>
                <Select
                  showSearch
                  placeholder="选择已存行情的标的"
                  optionFilterProp="label"
                  options={underlyingSelectOptions}
                  notFoundContent="暂无已存行情的标的"
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={8}>
              <Form.Item label="名义本金" name="notional" rules={[{ required: true, message: '请输入名义本金' }]}>
                <InputNumber
                  style={{ width: '100%' }}
                  min={0}
                  step={100000}
                  formatter={(val) => `${val}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
                  parser={(val) => (val ? val.replace(/,/g, '') : '0') as any}
                  addonAfter="元"
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={8}>
              <Form.Item label="起息日" name="trade_start_date" rules={[{ required: true, message: '请选择起息日' }]}>
                <DatePicker style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={8}>
              <Form.Item label="起息价格" name="initial_price" rules={[{ required: true, message: '请输入起息价格' }]}>
                <InputNumber style={{ width: '100%' }} min={0} step={0.01} addonAfter="点" />
              </Form.Item>
            </Col>
          </Row>

          {/* 敲出参数：雪球与凤凰共用观察日与障碍价格；凤凰无敲出票息/增强参与率/红利票息 */}
          <SectionHeader icon={<RiseOutlined />}>敲出参数</SectionHeader>
          <Row gutter={16}>
            <Col xs={24}>
              <Form.Item
                label={<span>敲出观察日<Tag color="blue" style={{ marginLeft: 6 }}>{koDatesCount} 期</Tag></span>}
                name="knock_out_dates"
                tooltip="可一次性输入多个日期，用空格、逗号或换行分隔"
                rules={[{ required: true, message: '请输入敲出观察日' }]}
              >
                <Input.TextArea
                  rows={2}
                  autoSize={{ minRows: 2, maxRows: 5 }}
                  placeholder={'如：2024-03-20 2024-04-20, 2024-05-20\n2024-06-20'}
                />
              </Form.Item>
            </Col>
            <Col xs={24}>
              <Form.Item
                label={<span>敲出障碍价格<Tag color="blue" style={{ marginLeft: 6 }}>{koBarriersCount} 期</Tag></span>}
                name="knock_out_barriers"
                tooltip="可一次性输入多个数值，用空格、逗号或换行分隔；可带 % 或不带"
                rules={[{ required: true, message: '请输入敲出障碍价格' }]}
              >
                <Input.TextArea
                  rows={2}
                  autoSize={{ minRows: 2, maxRows: 5 }}
                  placeholder={'如：103 103 104\n105% 106'}
                />
              </Form.Item>
            </Col>
            {!isPhoenix && (
              <Col xs={24}>
                <Form.Item
                  label={<span>敲出票息<Tag color="blue" style={{ marginLeft: 6 }}>{koCouponsCount} 期</Tag></span>}
                  name="knock_out_coupons"
                  tooltip="可一次性输入多个数值，用空格、逗号或换行分隔；可带 % 或不带"
                  rules={[{ required: true, message: '请输入敲出票息' }]}
                >
                  <Input.TextArea
                    rows={2}
                    autoSize={{ minRows: 2, maxRows: 5 }}
                    placeholder={'如：15 15 16\n18%'}
                  />
                </Form.Item>
              </Col>
            )}
            {!isPhoenix && (
              <Col xs={24} sm={12} md={8}>
                <Form.Item label="敲出增强参与率" name="knock_out_enhance_participation" rules={[{ required: true, message: '请输入敲出增强参与率' }]}>
                  <InputNumber style={{ width: '100%' }} min={0} step={0.5} addonAfter="%" />
                </Form.Item>
              </Col>
            )}
            {!isPhoenix && (
              <Col xs={24} sm={12} md={8}>
                <Form.Item label="红利票息" name="maturity_coupon" rules={[{ required: true, message: '请输入红利票息' }]}>
                  <InputNumber style={{ width: '100%' }} min={0} step={0.5} addonAfter="%" />
                </Form.Item>
              </Col>
            )}
          </Row>

          {isPhoenix && (
            <>
              <SectionHeader icon={<GiftOutlined />}>派息参数</SectionHeader>
              <Row gutter={16}>
                <Col xs={24}>
                  <Form.Item
                    label={<span>派息观察日<Tag color="blue" style={{ marginLeft: 6 }}>{couponDatesCount} 期</Tag></span>}
                    name="coupon_dates"
                    tooltip="可一次性输入多个日期，用空格、逗号或换行分隔"
                    rules={[{ required: true, message: '请输入派息观察日' }]}
                  >
                    <Input.TextArea
                      rows={2}
                      autoSize={{ minRows: 2, maxRows: 5 }}
                      placeholder={'如：2024-03-20 2024-04-20, 2024-05-20\n2024-06-20'}
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={8}>
                  <Form.Item
                    label="派息障碍价格"
                    name="coupon_barrier"
                    tooltip="标的在派息观察日收盘价高于该比例时支付票息"
                    rules={[{ required: true, message: '请输入派息障碍价格' }]}
                  >
                    <InputNumber style={{ width: '100%' }} min={0} step={0.5} addonAfter="%" />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={8}>
                  <Form.Item
                    label="派息率"
                    name="coupon_rate"
                    tooltip="按名义本金的绝对百分比计算"
                    rules={[{ required: true, message: '请输入派息率' }]}
                  >
                    <InputNumber style={{ width: '100%' }} min={0} step={0.5} addonAfter="%" />
                  </Form.Item>
                </Col>
                {isEdit && <Col span={24}>已收派息请在合约详情中按观察期登记。</Col>}
              </Row>
            </>
          )}

              <SectionHeader icon={<FallOutlined />}>敲入参数</SectionHeader>
              <Row gutter={16}>
                <Col xs={24} sm={12} md={8}>
              <Form.Item label="敲入障碍价格" name="knock_in_barrier" rules={[{ required: true, message: '请输入敲入障碍价格' }]}>
                <InputNumber style={{ width: '100%' }} min={0} step={0.5} addonAfter="%" />
              </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={8}>
              <Form.Item label="敲入观察方式" name="knock_in_observation" rules={[{ required: true, message: '请选择敲入观察方式' }]}>
                <Select
                  options={[
                    { label: '每日观察', value: 'daily' },
                    { label: '到期观察', value: 'maturity' }
                  ]}
                />
              </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={8}>
              <Form.Item label="敲入执行价格" name="knock_in_strike" rules={[{ required: true, message: '请输入敲入执行价格' }]}>
                <InputNumber style={{ width: '100%' }} min={0} step={0.5} addonAfter="%" />
              </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={8}>
              <Form.Item label="敲入参与率" name="knock_in_participation" rules={[{ required: true, message: '请输入敲入参与率' }]}>
                <InputNumber style={{ width: '100%' }} min={0} step={0.5} addonAfter="%" />
              </Form.Item>
                </Col>
                {isEdit && !bare && (
                <Col xs={24} sm={12} md={8}>
                  <Form.Item name="is_ki" valuePropName="checked">
                    <Checkbox disabled>已敲入（请在详情页变更）</Checkbox>
                  </Form.Item>
                </Col>
                )}
              </Row>

              <SectionHeader icon={<SafetyCertificateOutlined />}>保证金与最大亏损</SectionHeader>
              <Row gutter={16}>
                <Col xs={24} sm={12} md={8}>
              <Form.Item label="保证金比例" name="margin_ratio" rules={[{ required: true, message: '请输入保证金比例' }]}>
                <InputNumber style={{ width: '100%' }} min={0} step={1} addonAfter="%" />
              </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={8}>
              <Form.Item label="最大亏损" name="max_loss_pct" rules={[{ required: true, message: '请输入最大亏损' }]}>
                <InputNumber style={{ width: '100%' }} min={0} step={1} addonAfter="%" />
              </Form.Item>
                </Col>
              </Row>

              <SectionHeader icon={<RedoOutlined />}>返息</SectionHeader>
              <Row gutter={16}>
                <Col xs={24} sm={12} md={8}>
              <Form.Item label="年化后端返息" name="rebate_annual_pct" rules={[{ required: true, message: '请输入年化后端返息' }]}>
                <InputNumber style={{ width: '100%' }} min={0} step={0.5} addonAfter="%" />
              </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={8}>
              <Form.Item label="绝对后端返息" name="rebate_absolute_back_pct" rules={[{ required: true, message: '请输入绝对后端返息' }]}>
                <InputNumber style={{ width: '100%' }} min={0} step={0.5} addonAfter="%" />
              </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={8}>
              <Form.Item label="绝对前端返息" name="rebate_absolute_front_pct" rules={[{ required: true, message: '请输入绝对前端返息' }]}>
                <InputNumber style={{ width: '100%' }} min={0} step={0.5} addonAfter="%" />
              </Form.Item>
                </Col>
              </Row>

              <SectionHeader icon={<CalculatorOutlined />}>计息规则</SectionHeader>
              <Row gutter={16}>
                <Col xs={24} sm={12} md={8}>
              <Form.Item label="计息规则" name="accrual_basis" rules={[{ required: true, message: '请选择计息规则' }]}>
                <Select
                  options={[
                    { label: '双含', value: 'both' },
                    { label: '单含', value: 'one' }
                  ]}
                />
              </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={8}>
              <Form.Item label="计息结算 T+" name="accrual_settle_tplus" rules={[{ required: true, message: '请输入计息结算 T+' }]}>
                <InputNumber style={{ width: '100%' }} min={0} step={1} precision={0} />
              </Form.Item>
                </Col>
              </Row>

              <SectionHeader icon={<CalculatorOutlined />}>交易费用</SectionHeader>
              <Row gutter={16}>
                <Col xs={24} sm={12} md={8}>
                  <Form.Item
                    label="绝对费用"
                    name="abs_fee_pct"
                    tooltip="按名义本金的百分比"
                    rules={[{ required: true, message: '请输入绝对费用' }]}
                  >
                    <InputNumber style={{ width: '100%' }} min={0} step={0.01} addonAfter="%" />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={8}>
                  <Form.Item
                    label="年化费用"
                    name="annual_fee_pct"
                    tooltip="按名义本金的百分比年化"
                    rules={[{ required: true, message: '请输入年化费用' }]}
                  >
                    <InputNumber style={{ width: '100%' }} min={0} step={0.01} addonAfter="%" />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={8}>
                  <Form.Item
                    label="收益分红"
                    name="income_dividend_pct"
                    tooltip="按派息金额的百分比"
                    rules={[{ required: true, message: '请输入收益分红' }]}
                  >
                    <InputNumber style={{ width: '100%' }} min={0} step={0.01} addonAfter="%" />
                  </Form.Item>
                </Col>
              </Row>

              {isEdit && !bare && ["knocked_out","matured"].includes(original?.status || "") && (
                <>
                  <SectionHeader icon={<CalculatorOutlined />}>终止条款</SectionHeader>
                  <Row gutter={16}>
                    <Col xs={24} sm={12} md={8}>
                      <Form.Item label="终止日期" name="termination_date">
                        <DatePicker style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                    <Col xs={24} sm={12} md={8}>
                      <Form.Item
                        label="了结收益"
                        name="termination_payoff"
                        tooltip="到期或提前终止时的了结收益（绝对金额），存续中可留空"
                      >
                        <InputNumber style={{ width: '100%' }} precision={2} step={1000} placeholder="亏损填负数，待结算留空" addonAfter="元" />
                      </Form.Item>
                    </Col>
                  </Row>
                </>
              )}

          {/* 备注 */}
          <SectionHeader icon={<EditOutlined />}>备注</SectionHeader>
          <Form.Item name="notes">
            <Input.TextArea rows={3} placeholder="可选：备注信息" />
          </Form.Item>
        </Form>
      </Card>
  )

  if (bare) return formBody

  return (
    <div className="page-container">
      <div className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: -10 }}>
          <Title level={5} style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
            {id ? '编辑持仓' : '新增持仓'}
          </Title>
          <Tag className={`structure-tag ${isPhoenix ? 'structure-tag--phoenix' : 'structure-tag--snowball'}`}>{label}</Tag>
        </div>
        <Space style={{ marginTop: 18 }}>
          {readOnly ? (
            <Button className="toolbar-btn" icon={<span className="nav-icon-circle nav-icon-circle--edit"><EditOutlined /></span>} onClick={() => navigate(`/positions/${current?.structure_type}/${id}/edit`, { state: { from: `/positions/${current?.structure_type}/${id}` } })}>
              编辑
            </Button>
          ) : (
            <>
              {!id && (
                <Button
                  className="toolbar-btn"
                  icon={<span className="nav-icon-circle nav-icon-circle--import"><FileTextOutlined /></span>}
                  onClick={() => setImportOpen(true)}
                >
                  导入交易
                </Button>
              )}
              <Button className="toolbar-btn" icon={<span className="nav-icon-circle"><RollbackOutlined /></span>} onClick={() => {if(!dirty || window.confirm("放弃未保存的修改？")) {if(dirty&&!id)sessionStorage.removeItem(draftKey);navigate(-1)}}}>取消</Button>
              <Button className="toolbar-btn" icon={<span className="nav-icon-circle nav-icon-circle--refresh"><CheckOutlined /></span>} loading={saving} onClick={() => form.submit()}>
                保存
              </Button>
            </>
          )}
        </Space>
      </div>
      <Modal
        open={importOpen && !readOnly}
        title="导入交易"
        className="solid-modal"
        width={620}
        okText="解析并填充"
        cancelText="关闭"
        okButtonProps={{ disabled: !contractText.trim() }}
        onOk={handleParseContract}
        onCancel={() => setImportOpen(false)}
        maskClosable
        destroyOnHidden
      >
        <Input.TextArea
          rows={12}
          placeholder={'粘贴券商导出的合约文本（标准要素），例如：\n交易编号: GTZQ-GYZQ-OPT-20260813-01\n结构类型: 早利雪球\n挂钩标的: 中证500\n...\n\n敲出观察日:\n  2026-03-20 2026-04-20'}
          value={contractText}
          onChange={(e) => setContractText(e.target.value)}
        />
        {importWarnings.length > 0 && (
          <Alert
            style={{ marginTop: 12 }}
            type="warning"
            showIcon
            message="表单已填充，以下字段未映射（无对应控件，已忽略）"
            description={importWarnings.join('、')}
          />
        )}
      </Modal>
      {!id && draft && <Alert type="info" style={{marginBottom:12}} message="有未完成的本次会话草稿" action={<Space>
        <Button size="small" onClick={restoreDraft}>恢复</Button>
        <Button size="small" onClick={()=>{sessionStorage.removeItem(draftKey);setDraft(false)}}>丢弃</Button>
      </Space>}/>}
      <div className="review-grid">
        {formBody}
        <aside className="review-pane">
          <b>录入核对 · {label}</b>
          <span>名义本金（元）</span><strong>{Number(notional||0).toLocaleString()}</strong>
          <span>保证金（元）</span><strong>{((notional||0)*(marginPct||0)/100).toLocaleString()}</strong>
          <span>敲入点位</span><strong>{ki && initial ? (initial*ki/100).toFixed(2) : '—'}</strong>
          <span>敲出观察 {koDatesCount} 期</span>
          {isPhoenix && <span>派息观察 {couponDatesCount} 期</span>}
          {(koDatesCount!==koBarriersCount || !isPhoenix && koCouponsCount!==koDatesCount) && <span className="danger">敲出条款期数不匹配</span>}
          {dirty && <small>尚未保存</small>}
          <Button type="primary" loading={saving} onClick={()=>form.submit()}>保存合约</Button>
        </aside>
      </div>
    </div>
  )
}
