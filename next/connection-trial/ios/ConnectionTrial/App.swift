import Network
import Phone
import SwiftUI
import UserNotifications

@main
struct ConnectionTrial: App {
    @UIApplicationDelegateAdaptor private var delegate: Delegate
    @Environment(\.scenePhase) private var scene

    var body: some Scene {
        WindowGroup { Page().ignoresSafeArea() }
            .onChange(of: scene) { _, now in
                switch now {
                case .active:
                    Core.shared.phone.resume()
                    Core.shared.noteBattery("open")
                case .background:
                    Core.shared.noteBattery("closed")
                    Core.shared.phone.pause()
                default: break
                }
            }
    }
}

/// The one tunnel of this process, whether the page or a notification started it.
final class Core: NSObject, PhoneScreenProtocol {
    static let shared = Core()
    private(set) var phone: PhonePhone!
    var page: ((String) -> Void)?
    private let network = NWPathMonitor()

    override private init() {
        super.init()
        let folder = URL.applicationSupportDirectory
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        phone = PhoneNew(folder.path, self)
        network.pathUpdateHandler = { [phone] path in
            guard path.status == .satisfied else { phone!.networkChanged("none"); return }
            // Interface and router together tell one Wi-Fi from the next.
            let kind = path.usesInterfaceType(.wifi) ? "wifi" : path.usesInterfaceType(.cellular) ? "cellular" : "other"
            phone!.networkChanged("\(kind) \(path.availableInterfaces.first?.name ?? "") \(path.gateways.map(\.debugDescription).joined(separator: ","))")
        }
        network.start(queue: .global())
        UIDevice.current.isBatteryMonitoringEnabled = true
    }

    func show(_ state: String?) {
        guard let state else { return }
        DispatchQueue.main.async { self.page?(state) }
    }

    func noteBattery(_ when: String) {
        let device = UIDevice.current
        phone.note("battery", text: "\(when) \(Int(device.batteryLevel * 100))\(device.batteryState == .unplugged ? "" : " charging")")
    }

    func scanned(_ code: String) -> Bool { phone.scan(code, name: UIDevice.current.name).isEmpty }
}

/// A question as a notification with two buttons. An answer goes out without the app being opened.
final class Delegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    private static let seconds = 20 // the system gives a woken app about 30

    func application(_: UIApplication, didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories([UNNotificationCategory(
            identifier: "question",
            actions: ["예", "아니요"].map { UNNotificationAction(identifier: $0, title: $0) }, // neither opens the app
            intentIdentifiers: []
        )])
        // For a script with a simulator, which has no camera and nobody to tap: -code CODE (heard only while no PC is
        // paired) and -trial TIMES.
        if let code = UserDefaults.standard.string(forKey: "code"), Core.shared.phone.state().contains("\"unpaired\"") {
            _ = Core.shared.scanned(code)
        }
        let times = UserDefaults.standard.integer(forKey: "trial")
        if times > 0 { DispatchQueue.global().async { Core.shared.phone.trial(times) } }
        return true
    }

    static func askSoon() {
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound]) { allowed, _ in
            guard allowed else { return }
            let question = UNMutableNotificationContent()
            question.title = "테스트를 돌려도 될까요?"
            question.body = "길게 눌러 답해 주세요."
            question.categoryIdentifier = "question"
            question.sound = .default
            center.add(UNNotificationRequest(identifier: "question", content: question, trigger: UNTimeIntervalNotificationTrigger(timeInterval: 10, repeats: false)))
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let choice = response.actionIdentifier
        guard ["예", "아니요"].contains(choice) else { done(); return }
        let task = UIApplication.shared.beginBackgroundTask()
        DispatchQueue.global().async {
            let start = Date()
            let confirmed = Core.shared.phone.answer(choice, seconds: Self.seconds).isEmpty
            let result = UNMutableNotificationContent()
            result.title = confirmed ? "PC가 “\(choice)”를 받았어요" : "답이 아직 도착하지 않았어요"
            result.body = confirmed ? String(format: "%.1f초", -start.timeIntervalSinceNow) : "앱을 열면 다시 보냅니다."
            center.add(UNNotificationRequest(identifier: "result", content: result, trigger: nil)) { _ in
                DispatchQueue.main.async {
                    done()
                    UIApplication.shared.endBackgroundTask(task)
                }
            }
        }
    }

    func userNotificationCenter(_: UNUserNotificationCenter, willPresent _: UNNotification) async -> UNNotificationPresentationOptions { .banner }
}
