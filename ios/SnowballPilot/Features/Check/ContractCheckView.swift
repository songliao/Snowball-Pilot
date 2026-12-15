import SwiftUI

/// 合约检查：用历史行情对账，核对敲出、敲入与派息（与桌面端 ContractCheck 规则一致）。
struct ContractCheckView: View {
    @Environment(AppServices.self) private var services

    typealias Issue = ContractIssue

    @State private var gaps: [String] = []
    @State private var issues: [Issue] = []
    @State private var dataAsOf: String?
    @State private var running = false
    @State private var hasRun = false
    @State private var actionTarget: Issue?
    @State private var detailTarget: Position?
    @State private var saveError: String?

    var body: some View {
        List {
            Section {
                Button {
                    run()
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
        // 导致同一行的操作按钮点不到、直接跳详情。
        .navigationDestination(item: $detailTarget) { position in
            PositionDetailView(position: position)
        }
        .sheet(item: $actionTarget) { issue in
            if let action = issue.kind.markAction {
                VerificationSheet(issue: issue, action: action, pending: pendingIssues(for: issue)) { amount, payment in
                    guard let db = services.userDatabase.database else { throw AppServices.ServicesError.databaseClosed }
                    try issue.verifyAndMark(in: db, amount: amount, payment: payment)
                    services.reloadPositions()
                    run()
                }
            } else {
                NotesSheet(initialText: prefilledNotes(for: issue)) { newText in
                    appendNotes(newText, to: issue)
                }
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
                run()
            }
        }
    }

    private func pendingIssues(for issue: Issue) -> [Issue] {
        guard issue.kind == .missedKnockOut else { return [] }
        return issues.filter {
            $0.position.unionKey == issue.position.unionKey && $0.id != issue.id &&
            $0.kind.markAction != nil && $0.observationDate <= issue.observationDate
        }.sorted { $0.observationDate < $1.observationDate }
    }

    // MARK: - 检查逻辑

    private func run() {
        running = true
        defer { running = false }

        let today = todayString()
        var missing = Set<String>()
        var result: [Issue] = []
        var maxPriceDate = ""

        // 行情按标的缓存（price 非空、按日期升序）
        var priceCache: [String: [PricePoint]] = [:]
        func prices(_ code: String) -> [PricePoint] {
            if let cached = priceCache[code] { return cached }
            let rows = (try? services.userDatabase.prices?.history(code: code)) ?? []
            let list = rows
                .filter { $0.price > 0 }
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
            let initial = position.initialPrice
            let history = prices(position.underlyingCode)
            result += Issue.omissions(for: position, prices: history, today: today, missing: &missing)
            maxPriceDate = max(maxPriceDate, history.last?.date ?? "")

            // 误记敲入 / 敲入日期核对（已标记敲入）：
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

            // 误记敲出：已标记敲出，但没有任何观察日达标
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

            // 误记派息：凤凰（不限状态），已登记派息的观察日收盘未达标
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
                                actionTarget = issue
                            } label: {
                                Label(issue.kind.markAction == nil ? "添加备注" : "核验并标记",
                                      systemImage: issue.kind.markAction == nil ? "note.text.badge.plus" : "checkmark.circle")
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
        if issue.kind == .falseKnockIn || issue.kind == .kiDateMismatch {
            let loss = position.notional * position.maxLossPct
            lines.append("最大亏损 = \(Format.moneyFull(loss))（名义本金 × 最大亏损 \(Format.percent(position.maxLossPct))）")
            if issue.kind == .kiDateMismatch {
                let marked = position.knockInDate.trimmingCharacters(in: .whitespaces)
                lines.append("敲入标记日：\(marked.isEmpty ? "（空）" : marked)")
                lines.append("实际跌破日：\(issue.observationDate)（按行情与观察方式判定）")
            }
        } else if issue.kind == .falseCoupon {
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
            // 同一合约的其他遗漏也要使用最新快照。
            for index in issues.indices where issues[index].position.unionKey == updated.unionKey {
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

private struct VerificationSheet: View {
    let issue: ContractIssue
    let action: String
    let pending: [ContractIssue]
    let onSave: (Double?, String?) throws -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var amount = ""
    @State private var loss = false
    @State private var paid = Date()
    @State private var errorMessage: String?

    private var isCoupon: Bool { issue.kind == .missedCoupon }
    private var isKnockOut: Bool { issue.kind == .missedKnockOut }
    private var validAmount: Bool {
        if amount.isEmpty { return !isCoupon }
        guard let value = Double(amount), value.isFinite else { return false }
        return value >= 0
    }

    var body: some View {
        NavigationStack {
            Form {
                Section(issue.kind.rawValue) {
                    let p = issue.position
                    LabeledContent("合约", value: p.contractNo.isEmpty ? p.productName : p.contractNo)
                    LabeledContent("标的", value: "\(p.structureType.label) · \(p.underlyingCode)")
                    LabeledContent("观察日", value: issue.observationDate)
                    LabeledContent("收盘价与障碍价") {
                        let relation = issue.kind == .missedKnockIn ? "≤" : "≥"
                        Text(String(format: "%.2f %@ %.2f", issue.closePrice, relation, issue.barrierPrice))
                            .monospacedDigit()
                    }
                    if !isCoupon {
                        LabeledContent("合约状态", value: "\(p.status.label) → \(isKnockOut ? "已敲出" : "已敲入")")
                    }
                }
                if !pending.isEmpty {
                    Section("建议先核对以下遗漏，敲出了结后将停止检查该合约的遗漏") {
                        ForEach(pending) { item in
                            LabeledContent(item.kind.rawValue, value: item.observationDate)
                                .foregroundStyle(.orange)
                        }
                    }
                }
                if isCoupon {
                    Section("派息登记") {
                        if let expected = Calc.estimateExpectedProfit(issue.position) {
                            LabeledContent("预计派息", value: Format.moneyFull(expected) + " 元")
                        }
                        if let first = AppDate.parse(issue.observationDate), first <= Date() {
                            DatePicker("实际到账日", selection: $paid, in: first...Date(), displayedComponents: .date)
                        }
                        amountField("实际到账金额（元）")
                    }
                } else if isKnockOut {
                    Section {
                        amountField("实际净收益（元）")
                        Toggle("亏损", isOn: $loss).disabled(amount.isEmpty)
                    } footer: {
                        Text("净收益留空时，合约将标记为已敲出，收益待结算。")
                    }
                }
                if let errorMessage {
                    Text(errorMessage).foregroundStyle(.red)
                }
            }
            .navigationTitle("核验并标记")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("确认" + action) {
                        do {
                            let value = Double(amount).map { loss ? -$0 : $0 }
                            try onSave(value, isCoupon ? AppDate.format(paid) : nil)
                            dismiss()
                        } catch {
                            errorMessage = (error as? LocalizedError)?.errorDescription ?? "登记失败，请重试"
                        }
                    }
                    .disabled(!validAmount)
                }
            }
        }
    }

    private func amountField(_ label: String) -> some View {
        LabeledContent(label) {
            TextField(isCoupon ? "必填" : "选填", text: $amount)
                .multilineTextAlignment(.trailing).keyboardType(.decimalPad)
                .accessibilityLabel(label)
        }
    }
}
