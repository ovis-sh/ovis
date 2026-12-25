import Capacitor
import Foundation
import OvisHomeCore
import OvisWay
import WebKit

/// The way to a PC from any network for the app's own page (apps/web/src/next/tunnel.ts), in a build that has it. What a
/// PC has is asked through a door on 127.0.0.1 that `open` names, not through here. BridgeGate lets only the shell's
/// pages call it: that of a PC, or a frame, would hear of the doors to all other PCs.
@objc(OvisWayPlugin)
public class OvisWayPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OvisWayPlugin"
    public let jsName = "OvisWay"
    public let pluginMethods: [CAPPluginMethod] = ["key", "drop", "keep", "open", "close", "again", "file", "only"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private static let door = try? NSRegularExpression(pattern: #"http://127\.0\.0\.1:(\d+)/"#)
    private let tunnels = Tunnels.shared
    private var pageObserver: NSObjectProtocol?
    private var last: Task<Void, Never>?

    public override func load() {
        tunnels?.hears { [weak self] pc, state in
            self?.tell({ if let port = Self.port(state) { await OvisSsh.letIn(door: port, to: pc, for: "page", $0) } }) { self?.notifyListeners("changed", data: ["pc": pc, "state": state]) }
        }
        // whatever the page before it held open, in the web view before this one or in this
        tunnels?.left()
        pageObserver = NotificationCenter.default.addObserver(forName: .ovisPageCommitted, object: nil, queue: nil) { [tunnels] _ in tunnels?.left() }
    }

    deinit {
        if let pageObserver { NotificationCenter.default.removeObserver(pageObserver) }
    }

    /// Tells the page once `doors` has let it ask where it may from now on, one after the other. Not a page that came
    /// instead: it may be a PC's own.
    private func tell(_ doors: @escaping @MainActor (WKWebView?) async -> Void, _ how: @escaping () -> Void) {
        DispatchQueue.main.async {
            let before = self.last
            self.last = Task { @MainActor in
                await before?.value
                await doors(self.webView)
                if Home.sameOrigin(self.webView?.url, PCStore.shellOrigin) { how() }
            }
        }
    }

    /// Where the door is that `said` names: the state of a line, or the address of a file.
    private static func port(_ said: String?) -> Int? {
        guard let said, let found = door?.firstMatch(in: said, range: NSRange(said.startIndex..., in: said)), let port = Range(found.range(at: 1), in: said) else { return nil }
        return Int(said[port])
    }

    private func ask(_ call: CAPPluginCall, more: String = "") {
        guard let tunnels, let shell = PCStore.shellOrigin, let scheme = shell.scheme, let host = shell.host else {
            call.reject("This build has no page of its own")
            return
        }
        let pc = call.getString("pc") ?? "", method: String = call.methodName
        tunnels.ask(method, pc: pc, more: more, origin: "\(scheme)://\(host)") { [weak self] answer in
            switch answer {
            case let .success(said):
                self?.tell({ webView in
                    if let port = Self.port(said) { await OvisSsh.letIn(door: port, to: pc, for: method == "file" ? "files" : "page", webView) }
                    if method == "drop" { await OvisSsh.shut({ $0 == pc }, webView) }
                    if method == "only", let left = try? JSONDecoder().decode([String].self, from: Data(more.utf8)) { await OvisSsh.shut({ !left.contains($0) }, webView) }
                }) { call.resolve(["is": said.map { $0 as Any } ?? NSNull()]) }
            case let .failure(error): call.reject(error.localizedDescription)
            }
        }
    }

    /// The key that a PC is to know this phone by.
    @objc func key(_ call: CAPPluginCall) { ask(call) }
    /// Forgets the key to a PC: the next one is new.
    @objc func drop(_ call: CAPPluginCall) { ask(call) }
    /// Where a PC is to be found, as it says itself: a JSON list.
    @objc func keep(_ call: CAPPluginCall) { ask(call, more: call.getString("addresses") ?? "") }
    /// The state of the line to a PC, which is held from now until `close`: a JSON object with the door the page asks it at. Refused where the phone does not know yet where the PC is.
    @objc func open(_ call: CAPPluginCall) { ask(call) }
    @objc func close(_ call: CAPPluginCall) { ask(call) }
    @objc func again(_ call: CAPPluginCall) { ask(call) }
    /// The address of one file of a PC, for a picture or a frame.
    @objc func file(_ call: CAPPluginCall) { ask(call, more: call.getString("path") ?? "") }
    /// Drops the keys of all PCs but those in `pcs`, a JSON list.
    @objc func only(_ call: CAPPluginCall) { ask(call, more: call.getString("pcs") ?? "") }
}
