import Foundation

/// The relay endpoint each PC was given, one slot per PC: named by the PC's own key (its VAPID public key, which the relay
/// pins the endpoint to), never by the page's address. All PCs behind the Ovis relay share one origin, and one PC can be
/// opened by several addresses (the relay, Tailscale). A slot keeps the pages that lead to its PC (`pages`, the saved PC's
/// key as the app names it, the last used first), and the endpoints it had before (`was`), as a PC pushes to the old one
/// until its page has told it the new one. Android's twin is ovis-push's PcSlots; OvisPushPlugin keeps it in UserDefaults.
public struct PcSlots: Codable, Equatable {
    /// The relay drops an endpoint 60 days after its last push or registration (apps/push-relay/worker.ts ENDPOINT_TTL_SECONDS).
    public static let renewAfter: TimeInterval = 30 * 24 * 60 * 60
    private static let wasLimit = 8

    public struct Slot: Codable, Equatable {
        public var endpoint: String
        public var token: String
        /// the APNs environment the token is for
        public var environment: String
        /// when the endpoint was registered, in seconds since 1970; 0 for one from before this was kept
        public var at: TimeInterval
        public var pages: [String]
        public var was: [String]

        public init(endpoint: String, token: String, environment: String, at: TimeInterval, pages: [String], was: [String] = []) {
            self.endpoint = endpoint
            self.token = token
            self.environment = environment
            self.at = at
            self.pages = pages
            self.was = was
        }

        /// Whether an alert sent to `address` came from this PC.
        public func had(_ address: String?) -> Bool {
            guard let address else { return false }
            return address == endpoint || was.contains(address)
        }

        /// Whether the endpoint is old enough to be registered anew; a clock that was set back says nothing of its age.
        private func ageing(_ now: TimeInterval) -> Bool {
            now - at >= PcSlots.renewAfter || now < at
        }

        /// Whether `page` may have the endpoint renewed: it subscribed before, so it knows the endpoint its PC is to drop. A
        /// page new to the PC (another of its addresses) does not, and an older PC would ring at both.
        public func renews(_ page: String, _ now: TimeInterval) -> Bool {
            pages.contains(page) && ageing(now)
        }
    }

    /// What an app from before the slots kept under one page's address.
    public struct Kept: Codable {
        public let endpoint: String
        public let token: String
        public let vapidKey: String
        public let environment: String

        public init(endpoint: String, token: String, vapidKey: String, environment: String) {
            self.endpoint = endpoint
            self.token = token
            self.vapidKey = vapidKey
            self.environment = environment
        }
    }

    public private(set) var slots: [String: Slot] = [:]

    public init() {}

    /// From what an app before the slots kept, by page address; for the relay's own origin that is the PC opened last. The
    /// endpoints' age is not known, so each is registered anew at the next chance.
    public init(migrating kept: [String: Kept]) {
        for (page, entry) in kept.sorted(by: { $0.key < $1.key }) {
            let key = Self.name(entry.vapidKey)
            if var same = slots[key] {
                same.pages.append(page)
                same.was.append(entry.endpoint)
                slots[key] = same
            } else {
                slots[key] = Slot(endpoint: entry.endpoint, token: entry.token, environment: entry.environment, at: 0, pages: [page])
            }
        }
    }

    /// The PC with this key, or nil.
    public func of(_ vapidKey: String) -> Slot? { slots[Self.name(vapidKey)] }

    /// The PC `page` last subscribed for, or nil.
    public func at(_ page: String) -> Slot? { slots.values.first { $0.pages.contains(page) } }

    /// The PC an alert sent to `endpoint` came from, its present address or an earlier one, or nil.
    public func sender(_ endpoint: String?) -> Slot? { slots.values.first { $0.had(endpoint) } }

    /// `page` subscribed for the PC with `vapidKey` and was given `endpoint`: a page leads to one PC, the last it subscribed for.
    public mutating func save(_ vapidKey: String, page: String, endpoint: String, token: String, environment: String, now: TimeInterval) {
        let key = Self.name(vapidKey)
        for other in slots.keys where other != key { leave(other, page) }
        var next = Slot(endpoint: endpoint, token: token, environment: environment, at: now, pages: [page])
        if let before = slots[key] {
            next.pages += before.pages.filter { $0 != page }
            if before.endpoint == endpoint { next.at = before.at } else { next.was = [before.endpoint] }
            for earlier in before.was where earlier != endpoint && !next.was.contains(earlier) && next.was.count < Self.wasLimit { next.was.append(earlier) }
        }
        slots[key] = next
    }

    /// The PC `page` leads to pushes to this phone no more.
    public mutating func remove(_ page: String) {
        slots = slots.filter { !$0.value.pages.contains(page) }
    }

    /// The person removed the saved PC `page`: its slot goes with the last page that leads there.
    public mutating func forget(_ page: String) {
        for key in slots.keys { leave(key, page) }
    }

    private mutating func leave(_ key: String, _ page: String) {
        guard var slot = slots[key], slot.pages.contains(page) else { return }
        slot.pages.removeAll { $0 == page }
        slots[key] = slot.pages.isEmpty ? nil : slot
    }

    /// One spelling of a key, whether or not its base64url is padded.
    private static func name(_ vapidKey: String) -> String { vapidKey.replacingOccurrences(of: "=", with: "") }
}
