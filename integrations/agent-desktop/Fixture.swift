// Local, disposable native UI for verifying the desktop adapter. No network/files.
import AppKit
final class Fixture: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    let input = NSTextField(string: "")
    let output = NSTextField(labelWithString: "Waiting")
    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 420, height: 180), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "T2E Desktop Test"
        input.frame = NSRect(x: 20, y: 115, width: 380, height: 28)
        input.setAccessibilityLabel("Test input")
        let button = NSButton(title: "Verify locally", target: self, action: #selector(verify))
        button.frame = NSRect(x: 20, y: 65, width: 180, height: 32)
        output.frame = NSRect(x: 20, y: 20, width: 380, height: 28)
        window.contentView!.addSubview(input); window.contentView!.addSubview(button); window.contentView!.addSubview(output)
        window.orderBack(nil)
    }
    @objc func verify() { output.stringValue = input.stringValue == "T2E_DESKTOP_VERIFIED" ? "Verified locally" : "Unexpected input" }
}
let app = NSApplication.shared
let delegate = Fixture()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
