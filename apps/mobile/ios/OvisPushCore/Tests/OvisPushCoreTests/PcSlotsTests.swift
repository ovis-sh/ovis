import XCTest
@testable import OvisPushCore

/// Android's twin: PcSlotsTest in ovis-push.
final class PcSlotsTests: XCTestCase {
    private let a = "capacitor://app.ovis.sh/s/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"
    private let b = "capacitor://app.ovis.sh/s/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/"
    private let tailnet = "https://desk.tail1e211e.ts.net"
    private let day: TimeInterval = 24 * 60 * 60

    private func address(_ id: String) -> String { "https://push.ovis.sh/v1/push/" + id }

    private func save(_ slots: inout PcSlots, _ key: String, _ page: String, _ id: String, at: TimeInterval = 1) {
        slots.save(key, page: page, endpoint: address(id), token: "t", environment: "production", now: at)
    }

    private func again(_ slots: PcSlots) throws -> PcSlots {
        try JSONDecoder().decode(PcSlots.self, from: JSONEncoder().encode(slots))
    }

    func testPcsBehindOneOriginKeepAnAddressEach() throws {
        var slots = PcSlots()
        save(&slots, "keyA", a, "a")
        save(&slots, "keyB", b, "b")
        slots = try again(slots)
        // A opened again finds its own, so nothing is registered, and each page turns off its own
        XCTAssertEqual(slots.of("keyA")?.endpoint, address("a"))
        XCTAssertEqual(slots.of("keyA=")?.endpoint, address("a"))
        XCTAssertEqual(slots.at(b)?.endpoint, address("b"))
        XCTAssertEqual(slots.sender(address("a"))?.pages, [a])
        slots.remove(a)
        XCTAssertNil(slots.at(a))
        XCTAssertNil(slots.sender(address("a")))
        XCTAssertEqual(slots.at(b)?.endpoint, address("b"))
    }

    func testOnePcOpenedByTwoAddressesHasOneSlot() {
        var slots = PcSlots()
        save(&slots, "keyA", tailnet, "a", at: 5)
        save(&slots, "keyA", a, "a", at: 9)
        XCTAssertEqual(slots.sender(address("a"))?.pages, [a, tailnet])
        XCTAssertEqual(slots.of("keyA")?.at, 5)
        var forgotten = slots
        forgotten.forget(a)
        XCTAssertEqual(forgotten.sender(address("a"))?.pages, [tailnet])
        forgotten.forget(tailnet)
        XCTAssertEqual(forgotten, PcSlots())
        slots.remove(tailnet)
        XCTAssertNil(slots.at(a))
    }

    func testAnAlertToAnEarlierAddressStillNamesItsPc() {
        var slots = PcSlots()
        for index in 0..<12 { save(&slots, "keyA", a, "a\(index)", at: TimeInterval(index)) }
        XCTAssertEqual(slots.of("keyA")?.endpoint, address("a11"))
        XCTAssertEqual(slots.of("keyA")?.at, 11)
        XCTAssertEqual(slots.sender(address("a10"))?.pages, [a])
        XCTAssertEqual(slots.sender(address("a3"))?.pages, [a])
        XCTAssertNil(slots.sender(address("a2")))
        XCTAssertNil(slots.sender(nil))
    }

    func testAPageLeadsToOnePcTheLastItSubscribedFor() {
        var slots = PcSlots()
        save(&slots, "old", tailnet, "a")
        save(&slots, "old", a, "a")
        // another PC answers at the address now
        save(&slots, "new", tailnet, "b")
        XCTAssertEqual(slots.at(tailnet)?.endpoint, address("b"))
        XCTAssertEqual(slots.sender(address("a"))?.pages, [a])
        save(&slots, "new", a, "b")
        XCTAssertNil(slots.of("old"))
    }

    func testTakesOverWhatAnAppFromBeforeKept() {
        func kept(_ id: String, _ key: String) -> PcSlots.Kept { .init(endpoint: address(id), token: "t", vapidKey: key, environment: "production") }
        let slots = PcSlots(migrating: ["capacitor://app.ovis.sh": kept("b", "keyB"), tailnet: kept("d", "keyA"), a: kept("r", "keyA")])
        XCTAssertEqual(slots.sender(address("b"))?.pages, ["capacitor://app.ovis.sh"])
        // one PC kept under two addresses becomes one, whichever of them an alert was sent to
        XCTAssertEqual(slots.sender(address("d")), slots.sender(address("r")))
        XCTAssertEqual(slots.of("keyA")?.pages.count, 2)
        XCTAssertNil(slots.of("keyC"))
        XCTAssertEqual(slots.of("keyB")?.renews("capacitor://app.ovis.sh", 20000 * day), true)
    }

    func testAnAddressIsRegisteredAnewAfterThirtyDays() {
        let slot = PcSlots.Slot(endpoint: address("a"), token: "t", environment: "production", at: 100 * day, pages: [a])
        XCTAssertFalse(slot.renews(a, 100 * day))
        XCTAssertFalse(slot.renews(a, 130 * day - 1))
        XCTAssertTrue(slot.renews(a, 130 * day))
        XCTAssertTrue(slot.renews(a, 99 * day))
        // a page that never subscribed cannot have its PC drop the old address
        XCTAssertFalse(slot.renews(tailnet, 130 * day))
    }
}
