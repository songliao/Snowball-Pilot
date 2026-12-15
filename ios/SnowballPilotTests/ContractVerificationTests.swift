import Foundation
import Testing
@testable import SnowballPilot

@Suite("结算 · 核验并标记")
struct ContractVerificationTests {
    private func makeDB() throws -> SQLiteDatabase {
        let db = try SQLiteDatabase(path: nil)
        try UserDatabase.setupSchema(db)
        let repo = PositionRepository(database: db)
        var p = Position()
        p.contractNo = "CHK"
        p.underlyingCode = "X"
        p.tradeStartDate = "2025-01-02"
        p.initialPrice = 100
        p.knockInBarrier = 0.8
        p.knockOutDates = #"["2025-03-03"]"#
        p.knockOutBarriers = "[105]"
        p.notes = "原备注"
        try repo.create(p)
        p.structureType = .phoenix
        p.couponBarrier = 0.9
        p.couponDates = #"["2025-01-06","2025-02-03","2025-03-03"]"#
        p.couponReceived = #"["","125",""]"#
        try repo.create(p)
        try db.run("""
            INSERT INTO price_history (underlying_code, date, price)
            VALUES ('X','2025-01-03',80), ('X','2025-01-06',90), ('X','2025-03-03',105)
            """)
        return db
    }

    private func scan(_ db: SQLiteDatabase, _ type: StructureType) throws -> [ContractIssue] {
        let all = try PositionRepository(database: db).fetchAll()
        let p = try #require(all.first { $0.structureType == type })
        let prices = try PriceRepository(database: db).history(code: p.underlyingCode)
        var gaps = Set<String>()
        return ContractIssue.omissions(for: p, prices: prices, today: "2025-03-04", missing: &gaps)
    }

    @Test("首次敲入、敲出保留敲入日、结构同号隔离")
    func markStatus() throws {
        let db = try makeDB()
        let repo = PositionRepository(database: db)
        let items = try scan(db, .snowball)
        let ki = try #require(items.first { $0.kind == .missedKnockIn })
        try ki.verifyAndMark(in: db)
        #expect(throws: ContractIssue.VerificationError.stale) { try ki.verifyAndMark(in: db) }
        let next = try scan(db, .snowball)
        #expect(next.map(\.kind) == [.missedKnockOut])
        let ko = try #require(next.first)
        try ko.verifyAndMark(in: db, amount: -20.5)
        let position = try #require(try repo.fetch(id: 1, type: .snowball))
        #expect(position.status == .knockedOut && position.isKi)
        #expect(position.knockInDate == "2025-01-03")
        #expect(position.terminationDate == "2025-03-03")
        #expect(position.terminationPayoff == -20.5)
        #expect(position.notes == "原备注")
        #expect(try scan(db, .snowball).isEmpty)
        #expect(try repo.fetch(id: 1, type: .phoenix)?.status == .active)
        let events = try EventRepository(database: db).all()
        #expect(events.map(\.eventType) == ["knock_in", "knock_out"])
        #expect(events.map(\.eventDate) == [ki.observationDate, ko.observationDate])
        #expect(events.map(\.description) == ["结算 · 敲入登记", "结算 · 敲出了结 · -20.50 元"])
    }

    @Test("派息按观察期追加，到账日独立，保留旧记录")
    func markCoupon() throws {
        let db = try makeDB()
        let items = try scan(db, .phoenix)
        let cp = try #require(items.first { $0.kind == .missedCoupon })
        #expect(throws: ContractIssue.VerificationError.invalidReceipt) {
            try cp.verifyAndMark(in: db, amount: 100, payment: "2025-01-03")
        }
        #expect(throws: ContractIssue.VerificationError.invalidReceipt) {
            try cp.verifyAndMark(in: db, amount: -10, payment: "2025-01-07")
        }
        try cp.verifyAndMark(in: db, amount: 120, payment: "2025-01-07")
        #expect(throws: ContractIssue.VerificationError.stale) {
            try cp.verifyAndMark(in: db, amount: 999, payment: "2025-01-08")
        }
        let repo = PositionRepository(database: db)
        let position = try #require(try repo.fetch(id: 1, type: .phoenix))
        let rows = try #require(Calc.ledger(position))
        #expect(rows.map(\.amount) == ["120.00", "125"])
        #expect(rows.map(\.observation) == ["2025-01-06", "2025-02-03"])
        #expect(rows.map(\.payment) == ["2025-01-07", ""])
        #expect(position.notes == "原备注")
        let events = try EventRepository(database: db).all()
        #expect(events.map(\.eventDate) == ["2025-01-07"])
        #expect(events.first?.eventType == "dividend")
        #expect(events.first?.description == "结算 · 2025-01-06 期派息 120.00 元")
        let next = try scan(db, .phoenix)
        #expect(next.filter { $0.kind == .missedCoupon }.map(\.observationDate) == ["2025-03-03"])
        let ko = try #require(next.first { $0.kind == .missedKnockOut })
        try ko.verifyAndMark(in: db)
        #expect(try repo.fetch(id: 1, type: .phoenix)?.terminationPayoff == nil)
    }

    @Test("行情变化或事件写入失败时不改变持仓")
    func staleAndRollback() throws {
        let db = try makeDB()
        let items = try scan(db, .snowball)
        let ki = try #require(items.first { $0.kind == .missedKnockIn })
        try db.run("INSERT INTO price_history (underlying_code,date,price) VALUES ('X','2025-01-02',78)")
        #expect(throws: ContractIssue.VerificationError.stale) { try ki.verifyAndMark(in: db) }
        try db.run("DELETE FROM price_history WHERE date = '2025-01-02'")
        try db.run("CREATE TRIGGER reject_event BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'test'); END")
        #expect(throws: SQLDatabaseError.self) { try ki.verifyAndMark(in: db) }
        let position = try #require(try PositionRepository(database: db).fetch(id: 1, type: .snowball))
        #expect(position.status == .active && !position.isKi && position.knockInDate.isEmpty)
        #expect(try EventRepository(database: db).all().isEmpty)
    }
}
