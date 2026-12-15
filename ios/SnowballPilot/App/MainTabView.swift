import SwiftUI

/// iPhone 标签栏与 iPad 侧边栏共用同一组入口。
struct MainTabView: View {
    @Environment(AppServices.self) private var services

    // 保留已有深链编号，显示顺序由 TabView 决定。
    private enum MainTab: Int {
        case dashboard = 0, positions = 1, calendar = 2, more = 3, settlement = 4
    }

    @State private var selection = MainTab.dashboard
    @State private var settlementDetail: Position?

    init() {
        // 调试走查：`-tab <0..4>` 指定初始标签页（仅 DEBUG）
        #if DEBUG
        let arguments = ProcessInfo.processInfo.arguments
        if let index = arguments.firstIndex(of: "-tab"),
           index + 1 < arguments.count,
           let value = Int(arguments[index + 1]), let tab = MainTab(rawValue: value) {
            _selection = State(initialValue: tab)
        }
        #endif
    }

    var body: some View {
        tabContent
            .onOpenURL { url in
                // 调试深链：snowballpilot://tab/0..4 切换标签（模拟器自动走查用）
                if url.scheme == "snowballpilot", url.host == "tab",
                   let value = Int(url.lastPathComponent), let tab = MainTab(rawValue: value) {
                    if tab == .settlement { settlementDetail = nil }
                    selection = tab
                }
            }
            .task {
                // `-screen` 为截图走查专用：跳过预警轮询，避免首次触发通知权限弹窗挡住页面
                guard !ProcessInfo.processInfo.arguments.contains("-screen") else { return }
                // 预警本地通知：前台每 5 分钟检查（对应桌面端 5 分钟定时任务）。
                // 通知权限在首次真正触发预警时才请求，避免启动即弹窗。
                while !Task.isCancelled {
                    await services.refreshAlertPrices()
                    AlertNotificationScheduler.shared.notifyIfNeeded(services.computeAlerts())
                    try? await Task.sleep(for: .seconds(300))
                }
            }
    }

    @ViewBuilder
    private var tabContent: some View {
        if #available(iOS 18.0, *) {
            tabs.tabViewStyle(.sidebarAdaptable)
        } else {
            tabs
        }
    }

    private var tabs: some View {
        TabView(selection: $selection) {
            DashboardView {
                settlementDetail = nil
                selection = .settlement
            }
            .tabItem { Label("总览", systemImage: "chart.pie.fill") }
            .tag(MainTab.dashboard)
            PositionsView()
                .tabItem { Label("持仓", systemImage: "list.bullet.rectangle.portrait") }
                .tag(MainTab.positions)
            EventCalendarView()
                .tabItem { Label("日历", systemImage: "calendar") }
                .tag(MainTab.calendar)
            NavigationStack { ContractCheckView(detailTarget: $settlementDetail) }
                .tabItem { Label("结算", systemImage: "checkmark.seal.fill") }
                .tag(MainTab.settlement)
            MoreView()
                .tabItem { Label("更多", systemImage: "ellipsis.circle") }
                .tag(MainTab.more)
        }
    }
}
