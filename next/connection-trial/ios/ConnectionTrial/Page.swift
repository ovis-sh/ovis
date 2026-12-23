import AVFoundation
import Phone
import SwiftUI
import VisionKit
import WebKit

/// The page that both test apps share, and the camera for the code.
struct Page: UIViewControllerRepresentable {
    func makeUIViewController(context _: Context) -> PageController { PageController() }
    func updateUIViewController(_: PageController, context _: Context) {}
}

final class PageController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, DataScannerViewControllerDelegate {
    private var page: WKWebView!

    override func loadView() {
        let settings = WKWebViewConfiguration()
        settings.userContentController.add(self, name: "trial")
        page = WKWebView(frame: .zero, configuration: settings)
        page.navigationDelegate = self
        page.scrollView.contentInsetAdjustmentBehavior = .never // the page keeps clear of the status bar itself
        view = page
        let file = Bundle.main.url(forResource: "index", withExtension: "html")!
        page.loadFileURL(file, allowingReadAccessTo: file)
    }

    func webView(_: WKWebView, didFinish _: WKNavigation!) {
        Core.shared.page = { [weak self] state in self?.page.evaluateJavaScript("show(\(state))") }
        Core.shared.show(Core.shared.phone.state())
    }

    /// What the page's buttons say.
    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let what = message.body as? String else { return }
        switch what {
        case "scan": scan()
        case "alert": Delegate.askSoon()
        case "trial":
            UIApplication.shared.isIdleTimerDisabled = true // the trial ends when the screen goes off
            DispatchQueue.global().async {
                Core.shared.phone.trial(100)
                DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = false }
            }
        default: if what.hasPrefix("send ") { _ = Core.shared.phone.send(String(what.dropFirst(5))) }
        }
    }

    private func scan() {
        Task {
            guard await AVCaptureDevice.requestAccess(for: .video), DataScannerViewController.isSupported else {
                say("카메라를 쓸 수 없어요. 설정에서 카메라를 허용해 주세요.")
                return
            }
            let camera = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
            camera.delegate = self
            present(camera, animated: true)
            try? camera.startScanning()
        }
    }

    func dataScanner(_ camera: DataScannerViewController, didAdd items: [RecognizedItem], allItems _: [RecognizedItem]) {
        guard case let .barcode(code)? = items.first, let text = code.payloadStringValue else { return }
        camera.stopScanning()
        dismiss(animated: true)
        if !Core.shared.scanned(text) { say("이 시험의 코드가 아니에요.") }
    }

    private func say(_ text: String) {
        let box = UIAlertController(title: nil, message: text, preferredStyle: .alert)
        box.addAction(UIAlertAction(title: "확인", style: .default))
        (presentedViewController == nil ? self : presentedViewController!).present(box, animated: true)
    }
}
