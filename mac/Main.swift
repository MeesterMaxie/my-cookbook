import Cocoa
import WebKit

// Runs the cookbook itself (server.js) on this Mac and shows it in a window. Recipes are in ~/Library/Application Support/My Cookbook/data.
let home = URL(fileURLWithPath: ProcessInfo.processInfo.environment["COOKBOOK_HOME"] ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("My Cookbook").path)
let resources = Bundle.main.resourceURL!

struct Trouble: LocalizedError { let errorDescription: String? }

final class Kitchen {
  let passcode = UUID().uuidString // keeps other programs on this Mac out
  let started = Date()
  private(set) var port = 0
  private let node = Process(), output = Pipe(), input = Pipe()
  var running: Bool { node.isRunning }
  /// True if a newer version came in after this one started.
  var outdated: Bool {
    let changed = try? FileManager.default.attributesOfItem(atPath: home.appendingPathComponent("app/updates/current").path)[.modificationDate] as? Date
    return (changed ?? .distantPast) > started
  }

  /// Waits until the cookbook can be opened.
  func start() throws {
    let code = home.appendingPathComponent("app"), files = FileManager.default
    // The code is packed in the app. Recipes are kept apart from it, so an update never touches them.
    let packed = resources.appendingPathComponent("app"), stamp = { (dir: URL) in try? String(contentsOf: dir.appendingPathComponent("version.txt"), encoding: .utf8) }
    if stamp(code) != stamp(packed) {
      let new = home.appendingPathComponent("app.new")
      try files.createDirectory(at: home, withIntermediateDirectories: true)
      try? files.removeItem(at: new)
      try files.copyItem(at: packed, to: new)
      try? files.removeItem(at: code)
      try files.moveItem(at: new, to: code)
    }
    // shortcut: uses node, ffmpeg and yt-dlp installed on this Mac; pack them in the app when it has to run on another Mac.
    let path = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
    guard let program = path.split(separator: ":").map({ "\($0)/node" }).first(where: files.isExecutableFile) else { throw Trouble(errorDescription: "Node is not installed on this Mac.") }
    port = try freePort()
    node.executableURL = URL(fileURLWithPath: program)
    node.arguments = [code.appendingPathComponent("phone.js").path]
    node.currentDirectoryURL = code
    node.environment = ["PATH": path, "HOME": NSHomeDirectory(), "TMPDIR": NSTemporaryDirectory(), "PHONE": "1", "MAC": "1", "PORT": "\(port)", "PASSCODE": passcode,
      "DATA_DIR": home.appendingPathComponent("data").path, "WHISPER_MODEL": resources.appendingPathComponent("ggml-small.bin").path]
    node.standardInput = input
    node.standardOutput = output
    let log = home.appendingPathComponent("log.txt")
    files.createFile(atPath: log.path, contents: nil)
    node.standardError = try FileHandle(forWritingTo: log)
    try node.run()
    var said = ""
    while !said.contains("@ready") {
      let data = output.fileHandleForReading.availableData
      if data.isEmpty { throw Trouble(errorDescription: "The details are in \(log.path)") }
      said += String(decoding: data, as: UTF8.self)
    }
    output.fileHandleForReading.readabilityHandler = { if $0.availableData.isEmpty { $0.readabilityHandler = nil } }
  }

  func stop() { if node.isRunning { node.terminate(); node.waitUntilExit() } }

  private func freePort() throws -> Int {
    let s = socket(AF_INET, SOCK_STREAM, 0)
    defer { close(s) }
    var address = sockaddr_in(), size = socklen_t(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    let ok = withUnsafeMutablePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(s, $0, size) == 0 && getsockname(s, $0, &size) == 0 } }
    guard ok else { throw Trouble(errorDescription: "No free port.") }
    return Int(UInt16(bigEndian: address.sin_port))
  }
}

final class Main: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  var kitchen: Kitchen?, web: WKWebView!, window: NSWindow!, left: Date?, starting = false, wanted: String?

  func applicationDidFinishLaunching(_ notification: Notification) {
    let settings = WKWebViewConfiguration()
    settings.mediaTypesRequiringUserActionForPlayback = [] // so a timer may ring
    web = WKWebView(frame: .zero, configuration: settings)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsBackForwardNavigationGestures = true
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 800), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "My Cookbook"
    window.contentView = web
    window.contentMinSize = NSSize(width: 380, height: 560)
    window.isReleasedWhenClosed = false
    window.center()
    window.setFrameAutosaveName("cookbook")
    window.makeKeyAndOrderFront(nil)
    NSApp.activate()
    open()
  }

  func open() {
    if starting { return }
    starting = true
    let page = web.url?.fragment, new = Kitchen(), old = kitchen
    DispatchQueue.global().async {
      old?.stop()
      let result = Result { try new.start() }
      DispatchQueue.main.async {
        self.starting = false
        switch result {
        case .success:
          self.kitchen = new
          self.web.load(URLRequest(url: URL(string: "http://127.0.0.1:\(new.port)/" + ((self.wanted ?? page).map { "#" + $0 } ?? ""))!))
          self.wanted = nil
        case .failure(let error):
          let alert = NSAlert()
          alert.messageText = "The cookbook could not start"
          alert.informativeText = error.localizedDescription
          alert.runModal()
          NSApp.terminate(nil)
        }
      }
    }
  }

  // A recipe someone sent. Any website can send a link like this, so only the exact form is used. The page asks before it copies anything.
  func application(_ application: NSApplication, open urls: [URL]) {
    guard let link = urls.first, link.scheme == "mycookbook", link.path.range(of: "^/[a-z0-9]{1,40}/[A-Za-z0-9_-]{1,60}$", options: .regularExpression) != nil else { return }
    wanted = "/shared" + link.path
    window?.makeKeyAndOrderFront(nil)
    if kitchen?.running == true, !starting { web.evaluateJavaScript("location.hash = '#\(wanted!)'"); wanted = nil }
  }

  // A new version waits until the app was away for a while, so it never interrupts anything.
  func applicationDidResignActive(_ notification: Notification) { left = Date() }
  func applicationDidBecomeActive(_ notification: Notification) {
    guard let kitchen else { return }
    if !kitchen.running || (kitchen.outdated && left.map { Date().timeIntervalSince($0) > 300 } == true) { open() }
  }
  func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool { window.makeKeyAndOrderFront(nil); return true }
  func applicationWillTerminate(_ notification: Notification) { kitchen?.stop() }

  func ours(_ url: URL?) -> Bool { url?.host == "127.0.0.1" && url?.port == kitchen?.port }

  // Links to other sites, such as "Open the original", open in the browser.
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
    if ours(action.request.url) { return decisionHandler(action.shouldPerformDownload ? .download : .allow) }
    outside(action.request.url)
    decisionHandler(.cancel)
  }
  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    outside(action.request.url)
    return nil
  }
  func outside(_ url: URL?) { if let url, ["http", "https"].contains(url.scheme) { NSWorkspace.shared.open(url) } }

  func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    answer(challenge, completionHandler)
  }
  func download(_ download: WKDownload, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    answer(challenge, completionHandler)
  }
  func answer(_ challenge: URLAuthenticationChallenge, _ done: @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    let space = challenge.protectionSpace
    if let kitchen, space.host == "127.0.0.1", space.port == kitchen.port, challenge.previousFailureCount == 0 { done(.useCredential, URLCredential(user: "cookbook", password: kitchen.passcode, persistence: .forSession)) }
    else { done(.cancelAuthenticationChallenge, nil) }
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

  func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
  }

  // The only download is the backup. The person chooses where it goes.
  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
  func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping @MainActor (URL?) -> Void) {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = suggestedFilename
    panel.beginSheetModal(for: window) { result in
      guard result == .OK, let url = panel.url else { return completionHandler(nil) }
      try? FileManager.default.removeItem(at: url) // the panel already asked whether to replace it
      completionHandler(url)
    }
  }
  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    let alert = NSAlert(error: error)
    alert.messageText = "The backup could not be saved"
    alert.beginSheetModal(for: window)
  }
}

func menu() -> NSMenu {
  let bar = NSMenu()
  func add(_ title: String, _ items: [(String, String, String)]) {
    let sub = NSMenu(title: title), item = NSMenuItem()
    for (name, action, key) in items { sub.addItem(withTitle: name, action: Selector((action)), keyEquivalent: key) }
    item.submenu = sub
    bar.addItem(item)
  }
  add("My Cookbook", [("Hide My Cookbook", "hide:", "h"), ("Quit My Cookbook", "terminate:", "q")])
  add("Edit", [("Undo", "undo:", "z"), ("Redo", "redo:", "Z"), ("Cut", "cut:", "x"), ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")])
  add("Window", [("Minimize", "performMiniaturize:", "m"), ("Close", "performClose:", "w")])
  return bar
}

let app = NSApplication.shared, main = Main()
app.setActivationPolicy(.regular)
app.mainMenu = menu()
app.delegate = main
app.run()
