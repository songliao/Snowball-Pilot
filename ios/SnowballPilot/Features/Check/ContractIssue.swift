import Foundation

struct ContractIssue: Identifiable {
    let id: String
    let kind: Kind
    var position: Position
    let observationDate: String
    let barrierPrice: Double
    let barrierLabel: String
    let closePrice: Double
    var note: String = ""

    enum Kind: String, CaseIterable {
        case missedKnockOut = "漏记敲出"
        case missedKnockIn = "漏记敲入"
        case missedCoupon = "漏记派息"
        case falseKnockOut = "误记敲出"
        case falseKnockIn = "误记敲入"
        case kiDateMismatch = "敲入日期不符"
        case falseCoupon = "误记派息"

        var markAction: String? {
            switch self {
            case .missedKnockOut: "标记敲出"
            case .missedKnockIn: "标记敲入"
            case .missedCoupon: "登记派息"
            default: nil
            }
        }
    }

    /// 扫描和确认时共用。行情按日期升序，敲入只取首次触及日。
    static func omissions(for position: Position, prices: [PricePoint], today: String,
                          missing: inout Set<String>) -> [ContractIssue] {
        guard position.status == .active || position.status == .knockedIn,
              position.initialPrice > 0 else { return [] }
        var result: [ContractIssue] = []
        let initial = position.initialPrice
        let closes = Dictionary(uniqueKeysWithValues: prices.filter { $0.price > 0 }.map { ($0.date, $0.price) })
        func check(_ kind: Kind, _ date: String, _ barrier: Double, _ percent: Double, _ label: String) {
            guard date <= today, let day = AppDate.parse(date), AppDate.format(day) == date,
                  barrier.isFinite, barrier >= 0 else { return }
            guard let close = closes[date] else {
                missing.insert(position.underlyingCode + " " + date)
                return
            }
            guard kind == .missedKnockIn ? close <= barrier : close >= barrier else { return }
            result.append(ContractIssue(
                id: "\(position.unionKey)-\(kind.rawValue)-\(date)",
                kind: kind, position: position, observationDate: date, barrierPrice: barrier,
                barrierLabel: "\(label) " + String(format: "%.2f（%.2f%%）", barrier, percent),
                closePrice: close
            ))
        }

        let dates = Calc.stringArray(position.knockOutDates)
        let barriers = Calc.numberArray(position.knockOutBarriers)
        for (index, date) in dates.enumerated() {
            guard let pct = index < barriers.count ? barriers[index] : barriers.last else { continue }
            check(.missedKnockOut, date, initial * pct / 100, pct, "敲出")
        }
        if position.structureType == .phoenix, position.couponBarrier > 0, let ledger = Calc.ledger(position) {
            let recorded = Set(ledger.map(\.observation))
            let pct = position.couponBarrier
            for date in Calc.stringArray(position.couponDates) where !recorded.contains(date) {
                check(.missedCoupon, date, initial * pct, pct * 100, "派息")
            }
        }
        if position.status == .active, !position.isKi, position.knockInBarrier > 0 {
            let barrier = initial * position.knockInBarrier
            let observations = Calc.knockInObservationDates(
                priceDates: prices.map(\.date), today: today, observation: position.knockInObservation,
                tradeStartDate: position.tradeStartDate, knockOutDates: dates)
            if let hit = observations.first(where: { (closes[$0] ?? .infinity) <= barrier }) {
                check(.missedKnockIn, hit, barrier, position.knockInBarrier * 100, "敲入")
            }
        }
        return result
    }

    enum VerificationError: LocalizedError {
        case stale, invalidAmount, invalidReceipt

        var errorDescription: String? {
            switch self {
            case .stale: "合约或行情已变化，请重新检查后再标记"
            case .invalidAmount: "请核对实际净收益"
            case .invalidReceipt: "请核对实际到账日期及金额"
            }
        }
    }

    /// 重新读取合约和行情，核验通过后将持仓与事件放在同一事务中保存。
    func verifyAndMark(in db: SQLiteDatabase, amount: Double? = nil, payment: String? = nil) throws {
        let repo = PositionRepository(database: db)
        let date = observationDate
        try db.transaction {
            guard var current = try repo.fetch(id: position.id, type: position.structureType),
                  PositionRepository.values(for: current) == PositionRepository.values(for: position) else {
                throw VerificationError.stale
            }
            let prices = try PriceRepository(database: db).history(code: current.underlyingCode)
            var gaps = Set<String>()
            let fresh = Self.omissions(for: current, prices: prices, today: AppDate.todayUTCString(), missing: &gaps)
            guard fresh.contains(where: {
                $0.kind == kind && $0.observationDate == date && $0.closePrice == closePrice && $0.barrierPrice == barrierPrice
            }) else { throw VerificationError.stale }

            let event: (type: String, day: String, description: String)
            switch kind {
            case .missedKnockIn:
                try repo.updateStatus(id: current.id, type: current.structureType, status: .knockedIn,
                                      isKi: true, knockInDate: date)
                event = ("knock_in", date, "敲入登记")
            case .missedKnockOut:
                guard amount?.isFinite != false else { throw VerificationError.invalidAmount }
                try repo.updateStatus(id: current.id, type: current.structureType, status: .knockedOut,
                                      terminationDate: date, payoff: .some(amount))
                event = ("knock_out", date, "敲出了结 · " + (amount.map { String(format: "%.2f 元", $0) } ?? "待结算"))
            case .missedCoupon:
                guard let amount, amount.isFinite, amount >= 0, let payment,
                      let day = AppDate.parse(payment), AppDate.format(day) == payment,
                      payment >= date, payment <= AppDate.format(Date()),
                      var rows = Calc.ledger(current) else { throw VerificationError.invalidReceipt }
                let paid = String(format: "%.2f", amount)
                rows.append(.init(observation: date, payment: payment, amount: paid))
                try current.setCouponLedger(rows)
                try repo.update(current)
                event = ("dividend", payment, "\(date) 期派息 \(paid) 元")
            default:
                throw VerificationError.stale
            }

            try EventRepository(database: db).create(
                positionId: current.id, eventType: event.type, eventDate: event.day,
                description: "合约检查 · " + event.description, structureType: current.structureType)
        }
    }
}
