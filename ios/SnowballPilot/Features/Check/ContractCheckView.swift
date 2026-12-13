import SwiftUI

/// 合约检查：用历史行情对账，抓漏记/误记的敲出与派息（与桌面端 ContractCheck 规则一致）。
struct ContractCheckView: View {
    @Environment(AppServices.self) private var services

    struct Issue: Identifiable {
        let id: String
        let kind: Kind
        var position: Position
        let observationDate: String
        let barrierPrice: Double
        let barrierLabel: String   // 已含百分比文案
        let closePrice: Double
        var note: String = ""      // 附加说明（敲入日期不符时放标记日期）

        enum Kind: String, CaseIterable {
            case missedKnockOut = "漏记敲出"
            case missedKnockIn = "漏记敲入"
            case missedCoupon = "漏记派息"
            case falseKnockOut = "误记敲出"
            case falseKnockIn = "误记敲入"
            case kiDateMismatch = "敲入日期不符"
            case falseCoupon = "误记派息"
        }
    }

    @State private var gaps: [String] = []
    @State private var issues: [Issue] = []
    @State private var dataAsOf: String?
    @State private var running = false
    @State private var hasRun = false
    @State private var notesTarget: Issue?
    @State private var detailTarget: Position?
    @State private var saveError: String?

    var body: some View {
        List {
            Section {
                Button {
                    Task { await run() }
                } label: {
                    HStack {
                        if running {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "magnifyingglass.circle.fill")
                        }
                        Text(running ? "检查中…" : (hasRun ? "重新检查" : "开始检查"))
                    }
                }
                .disabled(running)

                if let dataAsOf {
                    Label(dataAsOf == AppDate.todayUTCString()
                          ? "行情已入库至 \(dataAsOf)，含今日观察日"
                          : "行情截止 \(dataAsOf)，缺失日期单独列出",
                          systemImage: "calendar.badge.clock")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            if hasRun {
                if !gaps.isEmpty { Section("行情不足或派息待核") { Text(gaps.joined(separator: "、")).font(.callout) } }
                ForEach(Issue.Kind.allCases, id: \.self) { kind in
                    issueSection(kind)
                }
            }
        }
        .navigationTitle("合约检查")
        .navigationBarTitleDisplayMode(.inline)
        // 详情页走 item 版导航：行内若放 NavigationLink，它会吞掉整行的点击，
        // 导致同一行的「备注」按钮点不到、直接跳详情。
        .navigationDestination(item: $detailTarget) { position in
            PositionDetailView(position: position)
        }
        .sheet(item: $notesTarget) { issue in
            NotesSheet(initialText: prefilledNotes(for: issue)) { newText in
                appendNotes(newText, to: issue)
            }
        }
        .alert("保存失败", isPresented: Binding(
            get: { saveError != nil },
            set: { if !$0 { saveError = nil } }
        )) {
            Button("好的") { saveError = nil }
        } message: {
            Text(saveError ?? "")
        }
        .task {
            // 截图走查：`-autorun` 启动即自动执行一次检查
            if !hasRun, ProcessInfo.processInfo.arguments.contains("-autorun") {
                await run()
            }
        }
    }

    // MARK: - 检查逻辑（敲出/派息与桌面端一致，敲入为 iOS 扩展规则）

    private func run() async {
        running = true
        defer { running = false }

        let today = todayString()
        var missing = Set<String>()
        var result: [Issue] = []
        var maxPriceDate = ""

        // 行情按标的缓存（price 非空、按日期升序）
        var priceCache: [String: [(date: String, price: Double)]] = [:]
        func prices(_ code: String) -> [(date: String, price: Double)] {
            if let cached = priceCache[code] { return cached }
            let rows = (try? services.userDatabase.prices?.history(code: code)) ?? []
            let list = rows
                .filter { $0.price > 0 }
                .map { (date: $0.date, price: $0.price) }
                .sorted { $0.date < $1.date }
            priceCache[code] = list
            return list
        }
        func closePrice(_ code: String, _ date: String) -> Double? {
            let list = prices(code)
            if let exact = list.first(where: { $0.date == date }) { return exact.price }
            missing.insert(code + " " + date)
            return nil
        }
        /// 敲入观察日序列：每日观察取起息日以来每个行情日；到期观察仅合约到期日。
        func knockInObservationDates(_ position: Position) -> [String] {
            Calc.knockInObservationDates(
                priceDates: prices(position.underlyingCode).map(\.date),
                today: today,
                observation: position.knockInObservation,
                tradeStartDate: position.tradeStartDate,
                knockOutDates: Calc.stringArray(position.knockOutDates)
            )
        }

        for position in services.positions {
            if prices(position.underlyingCode).isEmpty { missing.insert(position.underlyingCode); continue }
            let validLedger = Calc.ledger(position) != nil
            if !validLedger { missing.insert(position.contractNo + " 派息待核") }
            let isActive = position.status == .active || position.status == .knockedIn
            let initial = position.initialPrice

            // 1) 漏记敲出：存续中，观察日 ≤ 今天，收盘 ≥ 障碍价
            if isActive, initial > 0 {
                let dates = Calc.stringArray(position.knockOutDates)
                let barriers = Calc.numberArray(position.knockOutBarriers)
                for (index, dateText) in dates.enumerated() where dateText <= today {
                    let barrierPct = index < barriers.count
                        ? barriers[index]
                        : (barriers.last ?? 0)
                    let barrierPrice = initial * barrierPct / 100
                    if let close = closePrice(position.underlyingCode, dateText), close >= barrierPrice {
                        result.append(Issue(
                            id: "\(position.structureType.rawValue)-\(position.id)-mko-\(index)",
                            kind: .missedKnockOut,
                            position: position,
                            observationDate: dateText,
                            barrierPrice: barrierPrice,
                            barrierLabel: "敲出 \(String(format: "%.2f", barrierPrice))（\(String(format: "%.2f", barrierPct))%）",
                            closePrice: close
                        ))
                    }
                    maxPriceDate = max(maxPriceDate, latestDate(prices(position.underlyingCode), cap: dateText) ?? "")
                }
            }

            // 2) 漏记派息：凤凰、存续中，观察日 ≤ 今天且未登记派息，收盘 ≥ 派息障碍
            if validLedger, isActive, position.structureType == .phoenix, initial > 0, position.couponBarrier > 0 {
                let recorded = Calc.recordedCouponDates(position)
                let dates = Calc.stringArray(position.couponDates)
                for (index, dateText) in dates.enumerated() where dateText <= today && !recorded.contains(dateText) {
                    let barrierPrice = initial * position.couponBarrier
                    if let close = closePrice(position.underlyingCode, dateText), close >= barrierPrice {
                        result.append(Issue(
                            id: "\(position.structureType.rawValue)-\(position.id)-mcp-\(index)",
                            kind: .missedCoupon,
                            position: position,
                            observationDate: dateText,
                            barrierPrice: barrierPrice,
                            barrierLabel: "派息 \(String(format: "%.2f", barrierPrice))（\(String(format: "%.2f", position.couponBarrier * 100))%）",
                            closePrice: close
                        ))
                    }
                }
            }

            // 3) 漏记敲入：存续中且未标记敲入，观察日收盘 ≤ 敲入障碍价
            //    每日观察：起息日以来已入库的每个行情日都是观察日；到期观察：仅合约到期日（最后敲出观察日）
            if position.status == .active, !position.isKi, initial > 0, position.knockInBarrier > 0 {
                let kiPrice = initial * position.knockInBarrier
                let dates = knockInObservationDates(position)
                let hits = dates.compactMap { dateText -> (date: String, close: Double)? in
                    guard let close = closePrice(position.underlyingCode, dateText),
                          close <= kiPrice else { return nil }
                    return (dateText, close)
                }
                if let hit = hits.first {
                    result.append(Issue(
                        id: "\(position.structureType.rawValue)-\(position.id)-mki",
                        kind: .missedKnockIn,
                        position: position,
                        observationDate: hit.date,
                        barrierPrice: kiPrice,
                        barrierLabel: "敲入 \(String(format: "%.2f", kiPrice))（\(String(format: "%.2f", position.knockInBarrier * 100))%）",
                        closePrice: hit.close
                    ))
                    maxPriceDate = max(maxPriceDate, latestDate(prices(position.underlyingCode), cap: hit.date) ?? "")
                }
            }

            // 4) 误记敲入 / 敲入日期核对（已标记敲入）：
            //    观察期内没有任何一日收盘 ≤ 障碍价 → 误记敲入；
            //    有跌破时核对敲入日期标记与实际跌破日是否一致。
            //    到期观察的观察日序列只有合约到期日一天，日期核对同样只认到期日。
            if position.status == .knockedIn, initial > 0, position.knockInBarrier > 0 {
                let kiPrice = initial * position.knockInBarrier
                let dates = knockInObservationDates(position)
                let hits = dates.compactMap { dateText -> (date: String, close: Double)? in
                    guard let close = closePrice(position.underlyingCode, dateText),
                          close <= kiPrice else { return nil }
                    return (dateText, close)
                }
                if let first = hits.first {
                    let marked = position.knockInDate.trimmingCharacters(in: .whitespaces)
                    if marked != first.date {
                        result.append(Issue(
                            id: "\(position.structureType.rawValue)-\(position.id)-kid",
                            kind: .kiDateMismatch,
                            position: position,
                            observationDate: first.date,
                            barrierPrice: kiPrice,
                            barrierLabel: "敲入 \(String(format: "%.2f", kiPrice))（\(String(format: "%.2f", position.knockInBarrier * 100))%）",
                            closePrice: first.close,
                            note: marked.isEmpty ? "未记录敲入日期" : "敲入标记日 \(marked)"
                        ))
                    }
                } else {
                    // 误记参考：最近一个有行情的观察日
                    var latestRef: (date: String, close: Double)?
                    for dateText in dates {
                        guard let close = closePrice(position.underlyingCode, dateText) else { continue }
                        latestRef = (dateText, close)
                    }
                    if let ref = latestRef {
                        result.append(Issue(
                            id: "\(position.structureType.rawValue)-\(position.id)-fki",
                            kind: .falseKnockIn,
                            position: position,
                            observationDate: ref.date,
                            barrierPrice: kiPrice,
                            barrierLabel: "敲入 \(String(format: "%.2f", kiPrice))（\(String(format: "%.2f", position.knockInBarrier * 100))%）",
                            closePrice: ref.close
                        ))
                    }
                }
            }

            // 5) 误记敲出：已标记敲出，但没有任何观察日达标
            if position.status == .knockedOut, initial > 0 {
                let dates = Calc.stringArray(position.knockOutDates)
                let barriers = Calc.numberArray(position.knockOutBarriers)
                var anyMet = false
                var complete = true
                var latestRef: (date: String, barrier: Double, price: Double, close: Double)?
                for (index, dateText) in dates.enumerated() where dateText <= today {
                    let barrierPct = index < barriers.count ? barriers[index] : (barriers.last ?? 0)
                    let barrierPrice = initial * barrierPct / 100
                    guard let close = closePrice(position.underlyingCode, dateText) else { complete = false; continue }
                    if close >= barrierPrice { anyMet = true }
                    if latestRef == nil || dateText > latestRef!.date {
                        latestRef = (dateText, barrierPct, barrierPrice, close)
                    }
                }
                if complete, !anyMet, let ref = latestRef {
                    result.append(Issue(
                        id: "\(position.structureType.rawValue)-\(position.id)-fko",
                        kind: .falseKnockOut,
                        position: position,
                        observationDate: ref.date,
                        barrierPrice: ref.price,
                        barrierLabel: "敲出 \(String(format: "%.2f", ref.price))（\(String(format: "%.2f", ref.barrier))%）",
                        closePrice: ref.close
                    ))
                }
            }

            // 6) 误记派息：凤凰（不限状态），已登记派息的观察日收盘未达标
            if validLedger, position.structureType == .phoenix, initial > 0, position.couponBarrier > 0 {
                let dates = Calc.recordedCouponDates(position).sorted()
                for (index, dateText) in dates.enumerated() where dateText <= today {
                    let barrierPrice = initial * position.couponBarrier
                    if let close = closePrice(position.underlyingCode, dateText), close < barrierPrice {
                        result.append(Issue(
                            id: "\(position.structureType.rawValue)-\(position.id)-fcp-\(index)",
                            kind: .falseCoupon,
                            position: position,
                            observationDate: dateText,
                            barrierPrice: barrierPrice,
                            barrierLabel: "派息 \(String(format: "%.2f", barrierPrice))（\(String(format: "%.2f", position.couponBarrier * 100))%）",
                            closePrice: close
                        ))
                    }
                }
            }
        }

        // 权威截止日 = 全表最新行情日；缺失回退本次扫描最大值
        dataAsOf = (try? services.userDatabase.prices?.latestDate()) ?? (maxPriceDate.isEmpty ? nil : maxPriceDate)
        gaps = missing.sorted()
        issues = result
        hasRun = true
    }

    private func latestDate(_ list: [(date: String, price: Double)], cap: String) -> String? {
        list.last(where: { $0.date <= cap })?.date
    }

    private func todayString() -> String {
        AppDate.todayUTCString()
    }

    // MARK: - 展示

    private func issueSection(_ kind: Issue.Kind) -> some View {
        let kindIssues = issues.filter { $0.kind == kind }
        return Section("\(kind.rawValue)（\(kindIssues.count)）") {
            if kindIssues.isEmpty {
                Text("无").foregroundStyle(.tertiary)
            } else {
                ForEach(kindIssues) { issue in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(issue.position.productName.isEmpty ? issue.position.contractNo : issue.position.productName)
                                .font(.subheadline.weight(.medium))
                                .lineLimit(1)
                            Spacer()
                            Text(issue.observationDate)
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                        Text("\(issue.position.structureType.label) · \(issue.position.underlyingCode) · 期初 \(String(format: "%.2f", issue.position.initialPrice))")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        HStack {
                            Text(issue.barrierLabel)
                                .font(.caption.monospacedDigit())
                            Spacer()
                            Text("收盘 \(String(format: "%.2f", issue.closePrice))")
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(issue.kind.rawValue.hasPrefix("误记") || issue.kind == .kiDateMismatch ? .red : .green)
                        }
                        if !issue.note.isEmpty {
                            Text(issue.note)
                                .font(.caption)
                                .foregroundStyle(.orange)
                        }
                        // 行内操作按钮用显式配色（不依赖 bordered/borderedProminent 的
                        // 系统渲染行为），保证图标与文字在任何系统版本下都与底色有对比。
                        HStack(spacing: 10) {
                            Spacer(minLength: 0)
                            Button {
                                detailTarget = issue.position
                            } label: {
                                Label("查看合约", systemImage: "doc.text.magnifyingglass")
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(Color.accentColor)
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 8)
                                    .background(Color.accentColor.opacity(0.12), in: Capsule())
                            }
                            .buttonStyle(.plain)
                            Button {
                                notesTarget = issue
                            } label: {
                                Label("添加备注", systemImage: "note.text.badge.plus")
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 8)
                                    .background(Color.accentColor, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                        .buttonStyle(.borderless)
                        .padding(.top, 2)
                    }
                    .padding(.vertical, 2)
                }
            }
        }
    }

    /// 备注预填 = 既有备注 + 检查摘要（若未包含）。
    private func prefilledNotes(for issue: Issue) -> String {
        let summary = buildSummary(for: issue)
        let existing = issue.position.notes
        return existing.contains(summary) ? existing : (existing.isEmpty ? summary : existing + "\n\n" + summary)
    }

    // MARK: - 备注摘要（与桌面端 buildCheckSummary 一致）

    private func buildSummary(for issue: Issue) -> String {
        let position = issue.position
        var lines: [String] = []
        lines.append("合约号 \(position.contractNo)")
        lines.append("结构（\(position.structureType.label)/\(position.underlyingCode)）")
        lines.append("事件：\(issue.kind.rawValue)")
        lines.append("观察日：\(issue.observationDate)")
        lines.append("\(issue.barrierLabel)")
        lines.append("当日收盘：\(String(format: "%.2f", issue.closePrice))")
        lines.append("名义本金：\(Format.moneyFull(position.notional))")
        if issue.kind == .missedKnockIn || issue.kind == .falseKnockIn || issue.kind == .kiDateMismatch {
            let loss = position.notional * position.maxLossPct
            lines.append("最大亏损 = \(Format.moneyFull(loss))（名义本金 × 最大亏损 \(Format.percent(position.maxLossPct))）")
            if issue.kind == .kiDateMismatch {
                let marked = position.knockInDate.trimmingCharacters(in: .whitespaces)
                lines.append("敲入标记日：\(marked.isEmpty ? "（空）" : marked)")
                lines.append("实际跌破日：\(issue.observationDate)（按行情与观察方式判定）")
            }
        } else if issue.kind == .missedCoupon || issue.kind == .falseCoupon {
            let amount = position.notional * position.couponRate * (1 - position.incomeDividendPct)
            lines.append("派息金额 = \(Format.moneyFull(amount))")
        } else {
            let dates = Calc.stringArray(position.knockOutDates)
            let coupons = Calc.numberArray(position.knockOutCoupons)
            let index = dates.firstIndex(of: issue.observationDate) ?? dates.count - 1
            let rate = index >= 0 && index < coupons.count ? coupons[index] : (coupons.last ?? 0)
            let years = Double(max(0, Calc.holdingDays(effectiveDate: position.tradeStartDate))) / 365.0
            let amount = position.notional * rate / 100 * (years > 0 ? years : 1)
            lines.append("敲出票息金额 = \(Format.moneyFull(amount))")
        }
        return lines.joined(separator: "\n")
    }

    private func appendNotes(_ newText: String, to issue: Issue) {
        guard var updated = services.positions.first(where: { $0.unionKey == issue.position.unionKey }) else {
            saveError = "合约不存在，请重新检查"
            return
        }
        updated.notes = newText
        do {
            _ = try services.savePosition(updated)
            // 回写列表快照，否则再次点同一条的「加备注」仍预填旧内容
            if let index = issues.firstIndex(where: { $0.id == issue.id }) {
                issues[index].position = updated
            }
        } catch {
            saveError = error.localizedDescription
        }
    }
}

/// 备注编辑弹层（预填摘要，可改后保存）。
private struct NotesSheet: View {
    let initialText: String
    let onSave: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var loaded = false

    var body: some View {
        NavigationStack {
            Form {
                Section("合约备注") {
                    TextEditor(text: $text)
                        .font(.footnote.monospaced())
                        .frame(minHeight: 200)
                }
            }
            .navigationTitle("备注")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        onSave(text)
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.large])
        .task {
            guard !loaded else { return }
            loaded = true
            text = initialText
        }
    }
}
