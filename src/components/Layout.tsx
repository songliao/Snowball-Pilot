import { ReactNode, useState, useRef, useEffect } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { Layout, Menu, Popover, Segmented, Divider, Button, Progress, Modal } from 'antd'
import {
  CompassOutlined,
  WalletOutlined,
  SettingOutlined,
  PlusOutlined,
  FundOutlined,
  CalendarOutlined,
  NotificationOutlined,
  InfoCircleOutlined,
  PieChartOutlined,
  UserOutlined,
  SafetyCertificateOutlined,
  CloudDownloadOutlined,
} from '@ant-design/icons'
import snowPng from '../assets/snow.png'
import { useThemeStore } from '../stores/themeStore'
import { useAuthStore } from '../stores/authStore'
import { usePositionStore } from '../stores/positionStore'
import { useUpdaterStore } from '../stores/updaterStore'
import logo from '../assets/logo.png'
import phoenixPng from '../assets/money-saving.png'

const { Sider, Content } = Layout

const menuItems = [
  { key: '/', icon: <span className="nav-icon-circle nav-icon-circle--nav-overview"><CompassOutlined /></span>, label: '投资总览' },
  { key: '/events', icon: <span className="nav-icon-circle nav-icon-circle--nav-events"><CalendarOutlined /></span>, label: '事件日历' },
  { key: '/positions', icon: <span className="nav-icon-circle nav-icon-circle--nav-positions"><WalletOutlined /></span>, label: '持仓管理' },
  { key: '/positions/analysis', icon: <span className="nav-icon-circle nav-icon-circle--nav-analysis"><PieChartOutlined /></span>, label: '持仓分析' },
  { key: '/contract-check', icon: <span className="nav-icon-circle nav-icon-circle--nav-contract"><SafetyCertificateOutlined /></span>, label: '合约检查' },
  { key: '/instruments', icon: <span className="nav-icon-circle nav-icon-circle--nav-instruments"><FundOutlined /></span>, label: '标的管理' },
]

const STRUCTURE_TYPES = [
  {
    key: 'snowball',
    icon: (
      <span
        style={{
          display: 'inline-block',
          width: 18,
          height: 18,
          backgroundColor: 'currentColor',
          WebkitMaskImage: `url(${snowPng})`,
          maskImage: `url(${snowPng})`,
          WebkitMaskRepeat: 'no-repeat',
          maskRepeat: 'no-repeat',
          WebkitMaskSize: 'contain',
          maskSize: 'contain',
          WebkitMaskPosition: 'center',
          maskPosition: 'center'
        }}
      />
    ),
    title: '雪球类',
    desc: '敲入敲出结构，到期/敲出获取票息'
  },
  {
    key: 'phoenix',
    icon: (
      <span
        style={{
          display: 'inline-block',
          width: 18,
          height: 18,
          backgroundColor: 'currentColor',
          WebkitMaskImage: `url(${phoenixPng})`,
          maskImage: `url(${phoenixPng})`,
          WebkitMaskRepeat: 'no-repeat',
          maskRepeat: 'no-repeat',
          WebkitMaskSize: 'contain',
          maskSize: 'contain',
          WebkitMaskPosition: 'center',
          maskPosition: 'center'
        }}
      />
    ),
    title: '凤凰类',
    desc: '定期派息结构，价格高于派息障碍即派息'
  }
]

export default function AppLayout({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [fold,setFold] = useState(window.innerWidth < 1200)
  useEffect(()=>{
    const resize = () => setFold(window.innerWidth < 1200)
    const shortcut = (e:KeyboardEvent) => {
      if (!(e.ctrlKey||e.metaKey) || document.querySelector('.ant-modal-wrap:not([style*="display: none"])')) return
      const k=e.key.toLowerCase()
      if(k==='k'||k==='n') {
        e.preventDefault()
        if (k==='k') {
          if (location.pathname==='/positions') document.getElementById('position-search')?.focus()
          else navigate('/positions?focus=1&status=all')
        } else setAddOpen(true)
      }
    }
    window.addEventListener('resize',resize)
    window.addEventListener('keydown',shortcut)
    return ()=>{window.removeEventListener('resize',resize);window.removeEventListener('keydown',shortcut)}
  },[navigate,location.pathname])
  const mode = useThemeStore((s) => s.mode)
  const preference = useThemeStore((s) => s.preference)
  const setPreference = useThemeStore((s) => s.setPreference)
  const isDark = mode === 'dark'
  const username = useAuthStore((s) => s.username)
  const [addOpen, setAddOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const settingsWrapRef = useRef<HTMLDivElement>(null)

  // ——— 自动更新 ———
  // 状态统一放在 updaterStore（全局 UpdateNotifier 也读它），此处只做入口与状态展示
  const updaterPhase = useUpdaterStore((s) => s.phase)
  const updaterVersion = useUpdaterStore((s) => s.version)
  const updaterPercent = useUpdaterStore((s) => s.percent)
  const updaterMessage = useUpdaterStore((s) => s.message)
  const updaterDetail = useUpdaterStore((s) => s.detail)
  const updaterNotice = useUpdaterStore((s) => s.notice)
  const checkUpdate = useUpdaterStore((s) => s.check)
  const installUpdate = useUpdaterStore((s) => s.install)
  const [detailOpen, setDetailOpen] = useState(false)

  const handleCheckUpdate = async (): Promise<void> => {
    // 弹层保持展开，让用户看到「正在检查… → 结果」；没有更新时展示「已是最新版本」提示，停顿后再收起弹层
    const result = await checkUpdate()
    if (result === false) {
      setTimeout(() => setSettingsOpen(false), 1800)
    } else if (result === true) {
      // 发现新版本：全局进度卡片与就绪弹窗接管，弹层即可收起
      setSettingsOpen(false)
    }
    // result === null（检查失败）：弹层保持展开，展示错误文案与「查看详情」
  }

  const handleCopyDetail = (): void => {
    if (updaterDetail) void navigator.clipboard.writeText(updaterDetail)
  }
  // 持仓管理为带子菜单的父项，进入任一持仓相关路由时保持展开
  const [openKeys, setOpenKeys] = useState<string[]>(
    location.pathname.startsWith('/positions') ? ['/positions'] : []
  )

  useEffect(() => {
    if (!settingsOpen) return
    const onDown = (e: MouseEvent) => {
      if (settingsWrapRef.current && !settingsWrapRef.current.contains(e.target as Node)) {
        setSettingsOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [settingsOpen])

  const selectedKey = (() => {
    const matches = menuItems.filter(
      (item) => item.key !== '/' && location.pathname.startsWith(item.key)
    )
    if (matches.length === 0) return '/'
    // 取 key 最长的匹配项，避免 /positions 抢走 /positions/analysis 的高亮
    return matches.reduce((a, b) => (b.key.length > a.key.length ? b : a)).key
  })()

  // 仅凤凰持仓详情页需要更宽的内容区以容纳并排的 4 张指标卡片；雪球及其它页面保持 1100
  const currentStructure = usePositionStore((s) => s.current?.structure_type)
  const isPhoenixDetail =
    /^\/positions\/.+/.test(location.pathname) && currentStructure === 'phoenix'
  const isPositionsList = location.pathname === '/positions'
  const contentMaxWidth = isPhoenixDetail ? 1480 : isPositionsList ? 1680 : 1400

  const muted = isDark ? 'rgba(244,244,245,0.5)' : 'rgba(30,30,34,0.5)'

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider
        width={210} collapsed={fold} collapsedWidth={76} trigger={null}
        style={{
          background: isDark ? '#09090b' : '#f5f5f4',
          borderRight: `1px solid ${isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)'}`,
          position: 'fixed',
          left: 0,
          top: 0,
          bottom: 0,
          zIndex: 100,
          display: 'flex',
          flexDirection: 'column'
        }}
      >
        {/* 窗口拖拽区域 + 标题 */}
        <div className="titlebar-drag" style={{ height: 64, flexShrink: 0, position: 'relative', WebkitAppRegion: 'drag' } as React.CSSProperties}>
          <div style={{
            position: 'absolute',
            top: 54,
            left: fold?26:30,
            display: 'flex',
            alignItems: 'center',
            gap: 8
          }}>
            <img src={logo} alt="logo" style={{ width: 24, height: 24, borderRadius: 4 }} />
            <span style={{
              display:fold?"none":"inline", fontSize: 19,
              fontWeight: 800,
              fontFamily: "Nunito, -apple-system, sans-serif",
              color: isDark ? 'rgba(244,244,245,0.82)' : 'rgba(30,30,34,0.78)',
              letterSpacing: '-0.01em'
            }}>
              Snowball <span style={{ color: '#4d77ef' }}>P</span>ilot
            </span>
          </div>
        </div>

        {/* 新增持仓按钮 - 固定于导航栏上部 */}
        <div style={{ padding: '50px 12px 0 6px' }}>
          <Popover
            open={addOpen}
            onOpenChange={setAddOpen}
            trigger="click"
            placement="bottom"
            arrow
            getPopupContainer={(node) => node.parentElement || document.body}
            overlayInnerStyle={{ padding: 6 }}
            content={
              <div style={{ width: 188 }}>
                {STRUCTURE_TYPES.map((t) => (
                  <div
                    key={t.key}
                    className="add-type-item"
                    onClick={() => {
                      setAddOpen(false)
                      navigate(`/positions/new?type=${t.key}`)
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '7px 8px',
                      cursor: 'pointer',
                      borderRadius: 8,
                      transition: 'background 0.2s'
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)')}
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                  >
                    <span className={`nav-icon-circle nav-icon-circle--${t.key}`}>{t.icon}</span>
                    <div style={{
                      fontSize: 13,
                      color: isDark ? 'rgba(244,244,245,0.85)' : 'rgba(30,30,34,0.85)'
                    }}>{t.title}</div>
                  </div>
                ))}
              </div>
            }
          >
            <Button aria-label="新增持仓" block icon={<PlusOutlined />} style={{ height: 32, fontWeight: 500 }}>
              {!fold && "新增持仓"}
            </Button>
          </Popover>
        </div>

        {/* Menu - 上沿与右侧卡片对齐 */}
        <Menu
          mode="inline"
          selectedKeys={[selectedKey]}
          openKeys={openKeys}
          onOpenChange={(keys) => setOpenKeys(keys as string[])}
          items={fold?menuItems:[
            {type:'group',label:'工作台',children:menuItems.slice(0,2)},
            {type:'group',label:'持仓',children:menuItems.slice(2,4)},
            {type:'group',label:'数据管理',children:menuItems.slice(4)}
          ]}
          onClick={({ key }) => navigate(key as string)}
          className="sidebar-menu"
          style={{
            background: 'transparent',
            borderRight: 0,
            flex: 1,
            paddingTop: 16
          }}
        />

        {/* Bottom: 设置按钮 + 弹出菜单（内联在导航栏内） */}
        <div ref={settingsWrapRef} style={{ position: 'absolute', bottom: 12, left: 24 }}>
          <div
            onClick={() => setSettingsOpen((v) => !v)}
            style={{
              cursor: 'pointer',
              opacity: 0.85,
              transition: 'opacity 0.2s'
            }}
          >
            <span className="nav-icon-circle" style={isDark ? { background: 'rgba(255,255,255,0.1)', borderColor: 'rgba(255,255,255,0.18)', color: 'rgba(244,244,245,0.8)' } : { background: 'rgba(0,0,0,0.04)', borderColor: 'rgba(0,0,0,0.08)', color: 'rgba(30,30,34,0.55)' }}>
              <SettingOutlined />
            </span>
          </div>

          {settingsOpen && (
            <div
              style={{
                position: 'absolute',
                bottom: 44,
                left: -12,
                width: 200,
                background: isDark ? '#1c1c1f' : '#ffffff',
                border: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'}`,
                borderRadius: 10,
                boxShadow: '0 8px 28px rgba(0,0,0,0.18)',
                padding: 8,
                zIndex: 200
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 8px 10px',
                  marginBottom: 4,
                  borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'}`
                }}
              >
                <span className="nav-icon-circle nav-icon-circle--user" style={{ width: 36, height: 36, fontSize: 16, flexShrink: 0 }}>
                  <UserOutlined />
                </span>
                <div style={{ overflow: 'hidden' }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: isDark ? 'rgba(244,244,245,0.92)' : 'rgba(30,30,34,0.85)', lineHeight: 1.3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {username && username !== 'local' ? username : '本机数据'}
                  </div>
                </div>
              </div>

              <div style={{ padding: '4px 4px 8px' }}>
                <div style={{ fontSize: 12, color: isDark ? 'rgba(244,244,245,0.72)' : 'rgba(30,30,34,0.5)', marginBottom: 8 }}>主题</div>
                <Segmented
                  block
                  size="small"
                  value={preference}
                  options={[
                    { label: '浅色', value: 'light' },
                    { label: '暗黑', value: 'dark' },
                    { label: '系统', value: 'system' }
                  ]}
                  onChange={(val) => setPreference(val as 'light' | 'dark' | 'system')}
                />
              </div>

              <Divider style={{ margin: '8px 0' }} />

              <div
                onClick={() => { setSettingsOpen(false); navigate('/settings/alerts') }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 4px',
                  cursor: 'pointer',
                  borderRadius: 6,
                  fontSize: 13,
                  color: isDark ? 'rgba(244,244,245,0.82)' : 'rgba(30,30,34,0.78)',
                  transition: 'background 0.2s'
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <NotificationOutlined />
                <span>合约预警设置</span>
              </div>

              <Divider style={{ margin: '8px 0' }} />

              <div
                onClick={() => { setSettingsOpen(false); window.api.app.about() }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 4px',
                  cursor: 'pointer',
                  borderRadius: 6,
                  fontSize: 13,
                  color: isDark ? 'rgba(244,244,245,0.82)' : 'rgba(30,30,34,0.78)',
                  transition: 'background 0.2s'
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <InfoCircleOutlined />
                <span>关于</span>
              </div>

              <div
                onClick={handleCheckUpdate}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 4px',
                  cursor: 'pointer',
                  borderRadius: 6,
                  fontSize: 13,
                  color: isDark ? 'rgba(244,244,245,0.82)' : 'rgba(30,30,34,0.78)',
                  transition: 'background 0.2s'
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <CloudDownloadOutlined />
                <span style={{ flex: 1 }}>检查更新</span>
                {updaterPhase === 'downloaded' && (
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#22c55e' }} />
                )}
              </div>

              {/* 更新状态条：仅在非 idle 或有一次性的「已是最新版本」提示时显示 */}
              {(updaterPhase !== 'idle' || updaterNotice) && (
                <div style={{ padding: '8px 4px 4px', fontSize: 12, color: isDark ? 'rgba(244,244,245,0.72)' : 'rgba(30,30,34,0.5)' }}>
                  {updaterPhase === 'checking' && <span>正在检查更新…</span>}

                  {updaterPhase === 'available' && <span>发现新版本 {updaterVersion}，正在后台下载…</span>}

                  {updaterPhase === 'downloading' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <span>下载中 {updaterPercent}%</span>
                      <Progress percent={updaterPercent} size="small" showInfo={false} />
                    </div>
                  )}

                  {updaterPhase === 'downloaded' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <span>更新已就绪{updaterVersion ? `（${updaterVersion}）` : ''}</span>
                      <Button size="small" type="primary" onClick={installUpdate}>
                        重启并安装
                      </Button>
                    </div>
                  )}

                  {updaterPhase === 'error' && (
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                      {/* 只显示归一化后的短文案，原始错误（响应体 / 堆栈）收进「查看详情」 */}
                      <span style={{ color: '#ef4444' }}>{updaterMessage}</span>
                      {updaterDetail && (
                        <span
                          onClick={() => setDetailOpen(true)}
                          style={{ fontSize: 11, opacity: 0.7, cursor: 'pointer', textDecoration: 'underline' }}
                        >
                          查看详情
                        </span>
                      )}
                    </div>
                  )}

                  {updaterNotice && <span style={{ color: '#22c55e' }}>{updaterNotice}</span>}
                </div>
              )}

            </div>
          )}
        </div>
        <Button className="nav-switch" style={{left:fold?22:154,bottom:fold?56:10}} aria-label={fold?'展开导航':'收起导航'} onClick={()=>setFold(!fold)}>{fold?'›':'‹'}</Button>
      </Sider>

      <Layout style={{ marginLeft: fold?76:210 }}>
        {/* 内容区顶部拖拽条（Windows 隐藏标题栏模式下用于拖动窗口） */}
        <div
          className="titlebar-drag"
          style={{
            position: 'fixed',
            top: 0,
            left: fold?76:210,
            // 右侧让出 138px 给自绘窗口控制按钮，避免拖拽区盖住按钮导致无法点击
            right: 138,
            height: 36,
            zIndex: 50,
            WebkitAppRegion: 'drag'
          } as React.CSSProperties}
        />
        <Content
          style={{
            padding: '16px 24px',
            paddingTop: 52,
            background: isDark ? '#09090b' : '#f5f5f4',
            overflow: 'auto',
            minHeight: '100vh'
          }}
        >
           <div className="page-content" style={{ maxWidth: contentMaxWidth }}>
             {children}
           </div>
         </Content>
       </Layout>

       {/* 更新错误详情：原始错误可能很长（含响应体与堆栈），默认折叠，按需查看/复制 */}
       <Modal
         open={detailOpen}
         title="更新错误详情"
         onCancel={() => setDetailOpen(false)}
         width={620}
         footer={[
           <Button key="copy" onClick={handleCopyDetail}>
             复制
           </Button>,
           <Button key="close" type="primary" onClick={() => setDetailOpen(false)}>
             关闭
           </Button>
         ]}
       >
         <div
           style={{
             maxHeight: 320,
             overflow: 'auto',
             whiteSpace: 'pre-wrap',
             wordBreak: 'break-all',
             fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
             fontSize: 11,
             lineHeight: 1.6,
             padding: 10,
             borderRadius: 6,
             background: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)',
             color: isDark ? 'rgba(244,244,245,0.75)' : 'rgba(30,30,34,0.7)'
           }}
         >
           {updaterDetail}
         </div>
         <div style={{ fontSize: 11, opacity: 0.55, marginTop: 8 }}>
           更新相关事件均记录在用户数据目录的 updater.log 中
         </div>
       </Modal>
     </Layout>
   )
 }
