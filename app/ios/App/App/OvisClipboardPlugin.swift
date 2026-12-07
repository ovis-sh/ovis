import Capacitor
import Foundation
import UIKit

/// Native iOS clipboard bridge for the terminal and input line (src/lib/clipboard.ts).
/// WKWebView's navigator.clipboard fails on plain HTTP addresses, expires after asynchronous
/// OSC 52 round trips, and can refuse programmatic reads; UIPasteboard.general works across
/// every origin the app opens, while checking `hasStrings`/`hasImages` first avoids prompting
/// when the pasteboard holds no matching representation.
/// Android's twin: app/android/app/src/main/java/sh/ovis/app/OvisClipboardPlugin.java.
@objc(OvisClipboardPlugin)
public class OvisClipboardPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OvisClipboardPlugin"
    public let jsName = "OvisClipboard"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "writeText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise)
    ]

    private static let maxTextLength = 2 * 1024 * 1024
    private static let maxImageBytes = 20 * 1024 * 1024

    @objc func writeText(_ call: CAPPluginCall) {
        guard let text = call.getString("text") else {
            call.reject("Text is required", "invalid_text")
            return
        }
        guard text.utf16.count <= Self.maxTextLength else {
            call.reject("Text is too large for the clipboard", "too_large")
            return
        }
        DispatchQueue.main.async {
            UIPasteboard.general.string = text
            call.resolve()
        }
    }

    @objc func readText(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let board = UIPasteboard.general
            let text = board.hasStrings ? (board.string ?? "") : ""
            call.resolve(["text": text])
        }
    }

    @objc func read(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let board = UIPasteboard.general
            if board.hasStrings, let text = board.string, !text.isEmpty {
                call.resolve(["text": text])
                return
            }
            if board.hasImages, let image = board.image, let png = image.pngData() {
                guard png.count <= Self.maxImageBytes else {
                    call.reject("The clipboard image is too large", "too_large")
                    return
                }
                call.resolve(["image": ["type": "image/png", "data": png.base64EncodedString()]])
                return
            }
            call.resolve(["text": ""])
        }
    }
}
