import { contextBridge, ipcRenderer } from 'electron'
import type { Verification } from '../src/utils/contractCheck'
import type { KLinePoint } from './services/market-data'
import type { UpdaterEvent, UpdaterErrorCode } from './services/updater-types'
import type { HotUpdateEvent, HotUpdateErrorCode } from './services/hot-update-types'

import type { PositionData, PriceData, EventData } from '../src/types/position'
export type { PositionData, PriceData, EventData } from '../src/types/position'

const api = {
  // 当前运行平台
  platform: process.platform as NodeJS.Platform,

  // 登录验证
  auth: {
    login: (username: string, password: string): Promise<{ ok: boolean; status: number; data: any; error?: string; dbError?: string }> =>
      ipcRenderer.invoke('auth:login', username, password),
    // 应用启动时恢复已保存会话对应的用户数据库
    resume: (username: string): Promise<boolean> => ipcRenderer.invoke('auth:resume', username),
    // 登出：通知主进程关闭当前用户数据库
    logout: (): Promise<boolean> => ipcRenderer.invoke('auth:logout'),
    ping: (): Promise<boolean> => ipcRenderer.invoke('auth:ping')
  },

  // 持仓操作
  positions: {
    verifyOmission: (request: Verification): Promise<string | null> =>
      ipcRenderer.invoke('positions:verify-omission', request),
    getAll: (): Promise<PositionData[]> => ipcRenderer.invoke('positions:get-all'),
    getById: (id: number, structureType?: string): Promise<PositionData | null> =>
      ipcRenderer.invoke('positions:get-by-id', id, structureType),
    create: (data: Omit<PositionData, 'id' | 'created_at' | 'updated_at'>): Promise<number> =>
      ipcRenderer.invoke('positions:create', data),
    update: (id: number, data: Partial<PositionData>): Promise<boolean> =>
      ipcRenderer.invoke('positions:update', id, data),
    delete: (id: number, structureType: string): Promise<boolean> =>
      ipcRenderer.invoke('positions:delete', id, structureType),
    updateStatus: (id: number, status: string, structureType: string, isKi?: boolean, knockInDate?: string, terminationDate?: string | null, payoff?: number | null): Promise<boolean> =>
      ipcRenderer.invoke('positions:update-status', id, status, structureType, isKi, knockInDate, terminationDate, payoff),
    exportCsv: (): Promise<{ ok: boolean; canceled?: boolean; path?: string; count?: number; error?: string }> =>
      ipcRenderer.invoke('positions:export-csv'),
    importCsv: (): Promise<{ ok: boolean; canceled?: boolean; imported?: number; failed?: number; error?: string }> =>
      ipcRenderer.invoke('positions:import-csv')
  },

  // 价格操作
  prices: {
    getByCode: (code: string, limit?: number): Promise<PriceData[]> =>
      ipcRenderer.invoke('prices:get-by-code', code, limit),
    getLatest: (code: string): Promise<PriceData | null> =>
      ipcRenderer.invoke('prices:get-latest', code),
    getLatestDate: (): Promise<string | null> =>
      ipcRenderer.invoke('prices:get-latest-date'),
    upsert: (data: Omit<PriceData, 'id'>): Promise<{ ok: boolean; reason?: string }> =>
      ipcRenderer.invoke('prices:upsert', data),
    deleteByCode: (code: string): Promise<boolean> =>
      ipcRenderer.invoke('prices:delete-by-code', code),
    getOhlc: (
      code: string
    ): Promise<
      {
        date: string
        open: number | null
        high: number | null
        low: number | null
        close: number
        volume: number | null
        ma5: number | null
        ma10: number | null
        ma20: number | null
      }[]
    > => ipcRenderer.invoke('prices:get-ohlc', code),
    getCodes: (): Promise<{
      code: string
      latestPrice: number
      date: string
      prevPrice: number | null
      priceWeekAgo: number | null
      priceMonthAgo: number | null
      priceYearAgo: number | null
    }[]> => ipcRenderer.invoke('prices:get-codes'),
    getWatchlist: (): Promise<string[]> => ipcRenderer.invoke('prices:get-watchlist'),
    setWatchlist: (codes: string[]): Promise<boolean> => ipcRenderer.invoke('prices:set-watchlist', codes)
  },

  // 事件操作
  events: {
    getByPositionId: (positionId: number, structureType?: string): Promise<EventData[]> =>
      ipcRenderer.invoke('events:get-by-position-id', positionId, structureType),
    create: (data: Omit<EventData, 'id' | 'created_at'>): Promise<number> =>
      ipcRenderer.invoke('events:create', data),
    delete: (id: number): Promise<boolean> => ipcRenderer.invoke('events:delete', id)
  },

  // 行情
  market: {
    fetchPrice: (code: string): Promise<{ price: number; name: string } | null> =>
      ipcRenderer.invoke('market:fetch-price', code),
    fetchIndexQuote: (code: string): Promise<{
      code: string; name: string; price: number; change: number; changePct: number;
      open: number; high: number; low: number; prevClose: number;
      volume: number; amount: number; updateTime: string
    } | null> =>
      ipcRenderer.invoke('market:fetch-index-quote', code),
    fetchKline: (code: string, days?: number): Promise<KLinePoint[]> =>
      ipcRenderer.invoke('market:fetch-kline', code, days)
  },

  // 通知
  notification: {
    check: (): Promise<string[]> => ipcRenderer.invoke('notification:check')
  },

  // 关于窗口 + 窗口控制
  app: {
    about: (): Promise<boolean> => ipcRenderer.invoke('app:about'),
    updateTitlebarOverlay: (color: string, symbolColor: string): Promise<boolean> =>
      ipcRenderer.invoke('app:update-titlebar-overlay', color, symbolColor)
  },

  // 窗口控制（Windows 自定义标题栏）
  win: {
    minimize: (): Promise<void> => ipcRenderer.invoke('window:minimize'),
    maximize: (): Promise<void> => ipcRenderer.invoke('window:maximize'),
    close: (): Promise<void> => ipcRenderer.invoke('window:close'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:isMaximized')
  },

  // 指数历史数据
  indexHistory: {
    backfill: (days?: number, clean?: boolean): Promise<{ code: string; saved: number }[]> =>
      ipcRenderer.invoke('index-history:backfill', days, clean),
    backfillCode: (code: string, days?: number): Promise<{ code: string; saved: number }> =>
      ipcRenderer.invoke('index-history:backfill-code', code, days),
    refresh: (): Promise<{ code: string; added: number }[]> =>
      ipcRenderer.invoke('index-history:refresh'),
    get: (code: string, limit?: number): Promise<{ id: number; underlying_code: string; price: number; date: string; source: string }[]> =>
      ipcRenderer.invoke('index-history:get', code, limit)
  },

  // 安全存储：凭据在主进程经 OS 级加密后再存 localStorage
  secureStore: {
    /** 加密并返回 base64 密文（由调用方存入 localStorage）；加密不可用时返回 null */
    encrypt: (plain: string): Promise<string | null> =>
      ipcRenderer.invoke('secure-store:set', '', plain),
    /** 解密 base64 密文返回明文；解密失败返回 null */
    decrypt: (b64: string): Promise<string | null> =>
      ipcRenderer.invoke('secure-store:get', '', b64)
  },

  // 自动更新（开发模式下主进程返回 disabled，不会产生副作用）
  updater: {
    /**
     * 主动检查更新。
     * ok=false 时：reason 是可直接展示的简短中文，detail 是原始错误（仅用于查看详情）
     */
    check: (): Promise<{
      ok: boolean
      reason?: string
      code?: UpdaterErrorCode
      detail?: string
      updateAvailable: boolean
      version: string
    }> => ipcRenderer.invoke('updater:check'),
    /** 下载新版本（需先 check 确认有新版本） */
    download: (): Promise<{
      ok: boolean
      reason?: string
      code?: UpdaterErrorCode
      detail?: string
      alreadyReady?: boolean
    }> => ipcRenderer.invoke('updater:download'),
    /** 取消下载 */
    cancel: (): Promise<boolean> => ipcRenderer.invoke('updater:cancel'),
    /** 退出并安装已下载的新版本 */
    install: (): Promise<boolean> => ipcRenderer.invoke('updater:install'),
    /** 订阅更新状态推送，返回取消订阅函数 */
    onEvent: (cb: (event: UpdaterEvent) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, event: UpdaterEvent): void => cb(event)
      ipcRenderer.on('updater:event', listener)
      return () => {
        ipcRenderer.removeListener('updater:event', listener)
      }
    }
  },

  // 渲染层热更新：主进程静默下载并校验前端包，这里只负责订阅事件与触发刷新。
  // 开发模式下主进程不产生任何事件，UI 自然不出现。
  hotUpdate: {
    /** 用当前生效的渲染层包重载主窗口（热更新就绪后由用户点击触发） */
    reload: (): Promise<boolean> => ipcRenderer.invoke('hotupdate:reload'),
    /** 订阅热更新状态推送，返回取消订阅函数 */
    onEvent: (cb: (event: HotUpdateEvent) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, event: HotUpdateEvent): void => cb(event)
      ipcRenderer.on('hotupdate:event', listener)
      return () => {
        ipcRenderer.removeListener('hotupdate:event', listener)
      }
    }
  }
}

contextBridge.exposeInMainWorld('api', api)

export type ApiType = typeof api
