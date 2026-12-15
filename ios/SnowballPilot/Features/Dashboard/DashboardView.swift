import SwiftUI

/// 投资总览：统计四卡 + 自选指数行情 + 预警看板（与桌面端 Dashboard 口径一致）。
struct DashboardView: View {
    @Environment(AppServices.self) private var services
    let openSettlement: () -> Void

    @AppStorage("dashboard-auto-refresh") private var autoRefresh = false
    @AppStorage("dashboard-interval") private var intervalSec = 30
    @AppStorage("mask-summary") private var masked = false
    @State private var refreshing = false
    #if DEBUG
    @State private var navigationPushID: Position?
    #endif

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    statsGrid
                    marketSection
                    todaySection
                    alertSection
                    dataDateFooter
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .background(Color(.systemGroupedBackground))
            .navigationTitle("投资总览")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { masked.toggle() } label: { Image(systemName: masked ? "eye.slash" : "eye") }
                        .accessibilityLabel(masked ? "显示总览金额" : "隐藏总览金额")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await refresh() }
                    } label: {
                        if refreshing {
                            ProgressView()
                        } else {
                            Image(systemName: "arrow.clockwise")
                        }
                    }
                    .disabled(refreshing)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Toggle("自动刷新", isOn: $autoRefresh)
                        Picker("刷新间隔", selection: $intervalSec) {
                            Text("10 秒").tag(10)
                            Text("30 秒").tag(30)
                            Text("60 秒").tag(60)
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                }
            }
            .refreshable { await refresh() }
            .navigationDestination(for: Position.self) { position in
                PositionDetailView(position: position)
            }
            #if DEBUG
            .navigationDestination(item: $navigationPushID) { position in
                PositionDetailView(position: position)
            }
            #endif
            .task { await refresh() }
            #if DEBUG
            .task {
                // 调试走查：-autoplay-nav 每 3s 自动推入一条合约详情（配合详情页自动 dismiss）
                guard ProcessInfo.processInfo.arguments.contains("-autoplay-nav") else { return }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(3))
                    guard !Task.isCancelled, let target = services.positions.first else { break }
                    navigationPushID = target
                }
            }
            #endif
            .task(id: autoRefresh) {
                guard autoRefresh else { return }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(intervalSec))
                    guard !Task.isCancelled else { break }
                    await refresh()
                }
            }
        }
    }

    // MARK: - 统计四卡

    private var statsGrid: some View {
        let summary = services.summary
        // 非 lazy 的 Grid：真机 iOS 27 上返回过渡期间 LazyVGrid 的逐节点懒式布局
        // 会退化成秒级甚至分钟级的渲染磨蹭（Time Profiler/看门狗栈实锤），
        // 4 张卡用固定 Grid 既是正确语义也绕开该路径。
        return glassContainer(spacing: 10) {
            Grid(horizontalSpacing: 10, verticalSpacing: 10) {
                GridRow {
                    StatCard(
                        title: "名义本金", icon: "yensign.circle.fill",
                        main: Format.money(summary.activeNotional),
                        sub: "全部 \(Format.money(summary.totalNotional))"
                    )
                    StatCard(
                        title: "保证金", icon: "checkmark.shield.fill",
                        main: Format.money(summary.activeMargin),
                        sub: "全部 \(Format.money(summary.totalMargin))"
                    )
                }
                GridRow {
                    StatCard(
                        title: "合约数", icon: "doc.text.fill",
                        main: "\(summary.activeContracts)",
                        sub: "共 \(summary.totalContracts) 只"
                    )
                    StatCard(
                        title: "已敲入合约", icon: "arrow.down.right.circle.fill",
                        main: Format.money(summary.knockedInNotional),
                        sub: "保证金 \(Format.money(summary.knockedInMargin))"
                    )
                }
                GridRow {
                    StatCard(
                        title: "已实现收益（含派息）", icon: "trophy.fill",
                        main: Format.money(summary.settledGain),
                        sub: "雪球 \(Format.money(summary.snowballSettledGain)) · 凤凰派息 \(Format.money(summary.phoenixCouponGain))"
                    )
                    .gridCellColumns(2)
                }
            }
        }
    }

    private var todaySection: some View {
        let day = AppDate.format(Date())
        let active = services.positions.filter { $0.status == .active || $0.status == .knockedIn }
        let due = active.filter { Calc.stringArray($0.knockOutDates).contains(day) || Calc.stringArray($0.couponDates).contains(day) }
        let missing = active.filter { services.latestPrices[$0.underlyingCode] == nil || services.failedCodes.contains($0.underlyingCode) }
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("今日观察 · \(due.count) 笔").font(.headline)
                Spacer()
                Button("结算", action: openSettlement).font(.callout)
            }
            ForEach(due, id: \.unionKey) { p in
                NavigationLink(value: p) {
                    HStack {
                        Text(p.contractNo.isEmpty ? p.underlyingCode : p.contractNo)
                        Spacer()
                        if Calc.stringArray(p.knockOutDates).contains(day) { Text("敲出").foregroundStyle(.teal) }
                        if Calc.stringArray(p.couponDates).contains(day) { Text("派息") }
                    }
                }
            }
            if !missing.isEmpty {
                NavigationLink("缺价或刷新失败 \(missing.count) 笔 · 管理行情") { InstrumentManagementView() }
            }
        }.padding(14).background(.background, in: RoundedRectangle(cornerRadius: 14))
    }

    // MARK: - 市场行情

    private var marketSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("市场行情")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                NavigationLink {
                    InstrumentManagementView()
                } label: {
                    Text("管理标的")
                        .font(.caption)
                }
            }
            if services.watchlist.isEmpty {
                Text("暂无自选标的，可在标的管理中添加")
                    .font(.footnote)
                    .foregroundStyle(.tertiary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 12)
            } else {
                ForEach(services.watchlist, id: \.self) { code in
                    if let quote = services.indexQuotes[code] {
                        IndexQuoteRow(quote: quote)
                    }
                }
            }
        }
        .padding(14)
        .background(RoundedRectangle(cornerRadius: 14).fill(Color(.secondarySystemGroupedBackground)))
    }

    // MARK: - 预警看板

    private var alertSection: some View {
        let groups = groupAlertEntries(services.computeAlerts())
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("合约提醒")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                NavigationLink {
                    AlertSettingsView()
                } label: {
                    Text("预警设置")
                        .font(.caption)
                }
            }
            if groups.isEmpty {
                Text("暂无合约提醒")
                    .font(.footnote)
                    .foregroundStyle(.tertiary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 12)
            } else {
                ForEach(groups) { group in
                    Text("\(group.kind.title) · \(group.entries.count)")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .padding(.top, 2)
                    ForEach(group.entries) { entry in
                        if let position = services.positions.first(where: {
                            $0.id == entry.item.id && $0.structureType.rawValue == entry.item.structureType
                        }) {
                            NavigationLink(value: position) {
                                VStack(alignment: .leading, spacing: 2) {
                                    AlertCard(item: entry.item, reason: entry.reason)
                                    if services.failedCodes.contains(entry.item.code) {
                                        Text("行情更新失败 · 使用旧价").font(.caption2).foregroundStyle(.orange)
                                    } else if services.quoteInfo[entry.item.code]?.hasPrefix("缓存") == true {
                                        Text("缓存价").font(.caption2).foregroundStyle(.secondary)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
        .padding(14)
        .background(RoundedRectangle(cornerRadius: 14).fill(Color(.secondarySystemGroupedBackground)))
    }

    private var dataDateFooter: some View {
        Group {
            if let date = services.latestDataDate {
                Text("行情数据截止：\(date)")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.bottom, 20)
    }

    // MARK: - 刷新

    private func refresh() async {
        refreshing = true
        await services.refreshQuotes()
        await services.refreshAlertPrices()
        refreshing = false
    }
}

// MARK: - 子组件

private struct StatCard: View {
    let title: String
    let icon: String
    @AppStorage("mask-summary") private var masked = false
    let main: String
    let sub: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
                Image(systemName: icon)
                    .font(.footnote)
                    .foregroundStyle(.tertiary)
            }
            Text(masked ? "••••" : main)
                .font(.title3.weight(.semibold).monospacedDigit())
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                .contentTransition(.numericText())
            Text(masked ? "••••" : sub)
                .font(.caption2)
                .foregroundStyle(.tertiary)
                .lineLimit(2)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassCard(cornerRadius: 14)
    }
}

/// A 股配色习惯：涨红跌绿。
private struct IndexQuoteRow: View {
    let quote: IndexQuote

    private var color: Color {
        if quote.changePct > 0 { return .red }
        if quote.changePct < 0 { return .green }
        return .secondary
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(quote.name)
                    .font(.subheadline.weight(.medium))
                Text("\(quote.code) · \(quote.updateTime)")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                Text(String(format: "%.2f", quote.price))
                    .font(.headline.monospacedDigit())
                    .foregroundStyle(color)
                    .contentTransition(.numericText())
                Text("\(sign(quote.change))  \(sign(quote.changePct))%")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(color)
                    .contentTransition(.numericText())
            }
            VStack(alignment: .trailing, spacing: 2) {
                Text("高 \(String(format: "%.0f", quote.high))")
                Text("低 \(String(format: "%.0f", quote.low))")
            }
            .font(.caption2.monospacedDigit())
            .foregroundStyle(.tertiary)
        }
        .padding(.vertical, 6)
        .animation(.snappy, value: quote.price)
    }

    private func sign(_ value: Double) -> String {
        String(format: "%+.2f", value)
    }
}

extension AlertEngine.Reason.Tone {
    var color: Color {
        switch self {
        case .danger: .red
        case .opportunity: .teal
        case .info: .blue
        }
    }
}

// MARK: - 提醒分组排序（与桌面端 alerts.ts groupAlertEntries 同规则）

/// 事件类型；组序固定 敲入→敲出→派息（风险/机会/信息）
private enum AlertKind: CaseIterable, Identifiable {
    case knockIn, knockOut, coupon

    var id: Self { self }
    var title: String {
        switch self {
        case .knockIn: "敲入"
        case .knockOut: "敲出"
        case .coupon: "派息"
        }
    }
}

private extension AlertEngine.Reason {
    /// tone 与事件类型一一对应（danger=敲入、opportunity=敲出、info=派息）
    var kind: AlertKind {
        switch tone {
        case .danger: .knockIn
        case .opportunity: .knockOut
        case .info: .coupon
        }
    }
}

/// 单事件条目：一条合约的一种提醒
private struct AlertEntry: Identifiable {
    let item: AlertEngine.Item
    let reason: AlertEngine.Reason

    var id: String { item.viewID + "-" + reason.label }
}

private struct AlertEntryGroup: Identifiable {
    let kind: AlertKind
    let entries: [AlertEntry]

    var id: AlertKind { kind }
}

/// 拆为单事件条目并分组排序：敲入组内「已跌破敲入线」最先，其余按生效日期升序
/// （「每日观察」/空日期视作今天）；敲出/派息按日期升序，同日期按合约名。空组过滤。
private func groupAlertEntries(_ alerts: [AlertEngine.Item]) -> [AlertEntryGroup] {
    let today = AppDate.format(AppDate.startOfToday(calendar: .current))
    let all = alerts.flatMap { item in item.reasons.map { AlertEntry(item: item, reason: $0) } }
    return AlertKind.allCases.compactMap { kind in
        let entries = all.filter { $0.reason.kind == kind }.sorted { a, b in
            let ra = a.reason
            let rb = b.reason
            if kind == .knockIn {
                let ab = ra.label.contains("已跌破")
                let bb = rb.label.contains("已跌破")
                if ab != bb { return ab }
            }
            let da = ra.date?.contains("-") == true ? ra.date! : today
            let db = rb.date?.contains("-") == true ? rb.date! : today
            if da != db { return da < db }
            return a.item.title < b.item.title
        }
        return entries.isEmpty ? nil : AlertEntryGroup(kind: kind, entries: entries)
    }
}

private struct AlertCard: View {
    let item: AlertEngine.Item
    let reason: AlertEngine.Reason

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Circle().fill(reason.tone.color).frame(width: 8, height: 8)
                Text(item.title)
                    .font(.subheadline.weight(.medium))
                Spacer()
                Text(String(format: "%.2f", item.cur))
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            HStack(alignment: .firstTextBaseline) {
                Image(systemName: icon(for: reason.tone))
                    .font(.caption2)
                    .foregroundStyle(reason.tone.color)
                    .frame(width: 14)
                VStack(alignment: .leading, spacing: 3) {
                    Text(reason.label).font(.caption.weight(.medium))
                        .foregroundStyle(reason.tone.color)
                    if let date = reason.date {
                        Text(date == AppDate.format(AppDate.startOfToday(calendar: .current)) ? "今天 · " + date : date)
                            .font(.caption.monospacedDigit())
                    }
                }
                Spacer(minLength: 4)
                Text(reason.gap == 0 ? "恰在障碍线" : (reason.gap > 0 ? "低于 " : "高于 ") + String(format: "%.2f%%", abs(reason.gap)))
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 10).fill(reason.tone.color.opacity(0.08)))
    }

    private func icon(for tone: AlertEngine.Reason.Tone) -> String {
        switch tone {
        case .danger: "exclamationmark.triangle.fill"
        case .opportunity: "chart.line.uptrend.xyaxis"
        case .info: "info.circle"
        }
    }
}
