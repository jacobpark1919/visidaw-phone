// Run from the phone repository: swift tests/manual/receiver-playout.swift
// Synthetic 1080p WebRTC + VP9 recordings; only a temporary directory is written.
import AppKit
import WebKit

final class Probe: NSObject, WKScriptMessageHandler {
    var web: WKWebView!
    var window: NSWindow!
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("visidaw-playout-\(UUID().uuidString)")

    func start() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        print("Recordings: \(directory.path)")
        let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let workerFile = folder.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("receiver-playout-worker.js")
        let worker = try String(contentsOf: workerFile, encoding: .utf8)
        let escaped = String(data: try JSONSerialization.data(withJSONObject: worker, options: [.fragmentsAllowed]), encoding: .utf8)!
        let html = try String(contentsOf: folder.appendingPathComponent("receiver-playout.html"), encoding: .utf8)
            .replacingOccurrences(of: "__WORKER_SOURCE__", with: escaped)
        let configuration = WKWebViewConfiguration()
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.userContentController.add(self, name: "result")
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 400, height: 600), configuration: configuration)
        window = NSWindow(contentRect: web.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.title = "VisiDAW synthetic video timing test"
        window.contentView = web
        window.orderFrontRegardless()
        web.loadHTMLString(html, baseURL: URL(string: "https://localhost/"))
        DispatchQueue.main.asyncAfter(deadline: .now() + 90) { print("PROBE TIMEOUT"); exit(2) }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if let result = message.body as? [String: String], let name = result["filename"],
           ["baseline.webm", "buffered.webm"].contains(name),
           let encoded = result["data"], let data = Data(base64Encoded: encoded) {
            do { try data.write(to: directory.appendingPathComponent(name)); print("Saved \(name): \(data.count) bytes") }
            catch { print(error); exit(1) }
        } else {
            print(message.body)
            if let value = message.body as? String {
                if value == "DONE" { exit(0) }
                if value == "FAILED" { exit(1) }
            }
        }
        fflush(stdout)
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let probe = Probe()
try probe.start()
app.run()
