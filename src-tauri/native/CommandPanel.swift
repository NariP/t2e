import AppKit
import ApplicationServices
import Carbon
import WebKit

final class CommandPanel: NSPanel {
    weak var webView: WKWebView?
    var acceptsKeys = false
    var anchor: NSPoint?
    var lastMouseDown: NSEvent?
    private var host: NSView?
    private var glass: [NSView] = []
    private var surfaces: [CGRect] = []
    override var canBecomeKey: Bool { acceptsKeys }
    override var canBecomeMain: Bool { false }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown { lastMouseDown = event }
        super.sendEvent(event)
    }

    init(content: NSView) {
        super.init(contentRect: NSRect(x: 0, y: 0, width: 640, height: 204),
                   styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        title = "Tii Overlay"
        isReleasedWhenClosed = false
        isFloatingPanel = true
        hidesOnDeactivate = false
        becomesKeyOnlyIfNeeded = true
        acceptsMouseMovedEvents = true
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        level = .statusBar
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 640, height: 204))
        root.autoresizesSubviews = false
        #if compiler(>=6.2)
        if #available(macOS 26.0, *) {
            for radius in [CGFloat(24), CGFloat(12)] {
                let view = NSGlassEffectView()
                view.cornerRadius = radius
                view.isHidden = true
                root.addSubview(view)
                glass.append(view)
            }
        }
        #endif
        root.addSubview(content)
        host = content
        contentView = root
        syncContentSize()
        webView = Self.findWebView(content)
    }

    private static func findWebView(_ view: NSView) -> WKWebView? {
        if let webView = view as? WKWebView { return webView }
        return view.subviews.lazy.compactMap(findWebView).first
    }

    private static func syncWebViewHierarchy(_ view: NSView, size: NSSize) {
        view.autoresizesSubviews = true
        view.autoresizingMask = [.width, .height]
        view.frame = NSRect(origin: .zero, size: size)
        if let webView = view as? WKWebView {
            webView.setValue(false, forKey: "drawsBackground")
            if #available(macOS 12.0, *) { webView.underPageBackgroundColor = .clear }
            webView.needsLayout = true
            webView.layoutSubtreeIfNeeded()
            return
        }
        for child in view.subviews { syncWebViewHierarchy(child, size: size) }
    }

    func syncContentSize() {
        let size = contentLayoutRect.size
        contentView?.frame = NSRect(origin: .zero, size: size)
        if let host { Self.syncWebViewHierarchy(host, size: size) }
        for (view, rect) in zip(glass, surfaces) {
            view.isHidden = rect.width < 1 || rect.height < 1
            view.frame = NSRect(x: rect.minX, y: size.height - rect.maxY, width: rect.width, height: rect.height)
        }
    }

    /// Glass backings for the capsule and its menu, in the web view's top-left coordinates.
    func back(_ rects: [CGRect]) {
        surfaces = rects
        syncContentSize()
    }

    private func place(width: CGFloat, height: CGFloat) {
        let point = anchor ?? NSPoint(x: frame.midX, y: frame.maxY)
        let screen = NSScreen.screens.first(where: { $0.frame.contains(point) }) ?? NSScreen.main
        guard let visible = screen?.visibleFrame else { return }
        let w = min(width, visible.width)
        let h = min(height, visible.height)
        let x = min(max(point.x - w / 2, visible.minX), visible.maxX - w)
        let top = min(max(point.y, visible.minY + h), visible.maxY)
        setFrame(NSRect(x: x, y: top - h, width: w, height: h), display: true)
        syncContentSize()
    }

    func present(input: Bool, size: NSSize, reset: Bool) {
        if reset || anchor == nil {
            let mouse = NSEvent.mouseLocation
            guard let screen = NSScreen.screens.first(where: { $0.frame.contains(mouse) }) ?? NSScreen.main else { return }
            let visible = screen.visibleFrame
            anchor = NSPoint(x: visible.midX, y: visible.maxY - 12)
        }
        place(width: size.width, height: size.height)
        acceptsKeys = input
        if input {
            orderFrontRegardless()
            if isKeyWindow { return }
            makeKey()
            if let webView = webView ?? contentView.flatMap(Self.findWebView) {
                self.webView = webView
                makeFirstResponder(webView)
            }
        } else {
            if isKeyWindow { resignKey() }
            orderFrontRegardless()
        }
    }

    func fit(height: CGFloat) {
        guard isVisible, abs(frame.height - height) > 0.5 else { return }
        place(width: frame.width, height: height)
    }

    func drag() {
        guard let event = lastMouseDown, NSEvent.pressedMouseButtons & 1 != 0 else { return }
        performDrag(with: event)
        anchor = NSPoint(x: frame.midX, y: frame.maxY)
    }
}

private typealias PanelCallback = @convention(c) (Int32) -> Void

private final class CommandPanelHost: NSObject, NSWindowDelegate {
    static let shared = CommandPanelHost()
    var panel: CommandPanel?
    var callback: PanelCallback?
    var registration: EventHotKeyRef?
    var hotkeyHandler: EventHandlerRef?

    func windowDidResize(_ notification: Notification) {
        panel?.syncContentSize()
    }

    func windowDidResignKey(_ notification: Notification) {
        if panel?.acceptsKeys == true { CommandPanelHost.notify(Self.personMoved() ? 1 : 2) }
    }

    /// Whether a real click or an app-switching shortcut came just before now. Input made by
    /// app control is not counted: it never reaches the hardware state.
    private static func personMoved() -> Bool {
        let hardware = CGEventSourceStateID.hidSystemState
        if CGEventSource.flagsState(hardware).contains(.maskCommand) { return true }
        let recent = [CGEventType.leftMouseDown, .leftMouseUp, .rightMouseDown, .flagsChanged]
        return recent.contains { CGEventSource.secondsSinceLastEventType(hardware, eventType: $0) < 0.4 }
    }

    static func notify(_ kind: Int32) {
        DispatchQueue.main.async { CommandPanelHost.shared.callback?(kind) }
    }

    func register(_ shortcut: Int32) -> OSStatus {
        if let registration { UnregisterEventHotKey(registration); self.registration = nil }
        guard shortcut != 0 else { return noErr }
        if hotkeyHandler == nil {
            var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            let status = InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
                guard let event else { return OSStatus(eventNotHandledErr) }
                var identity = EventHotKeyID()
                let status = GetEventParameter(event, EventParamName(kEventParamDirectObject),
                                               EventParamType(typeEventHotKeyID), nil,
                                               MemoryLayout<EventHotKeyID>.size, nil, &identity)
                guard status == noErr, identity.signature == 0x54324542, identity.id == 1 else {
                    return OSStatus(eventNotHandledErr)
                }
                CommandPanelHost.notify(0)
                return noErr
            }, 1, &spec, nil, &hotkeyHandler)
            guard status == noErr else { return status }
        }
        let modifiers = shortcut == 2 ? optionKey | shiftKey : optionKey
        return RegisterEventHotKey(UInt32(kVK_Space), UInt32(modifiers),
                                   EventHotKeyID(signature: 0x54324542, id: 1),
                                   GetApplicationEventTarget(), 0, &registration)
    }
}

@_cdecl("t2e_command_bar_attach")
public func commandBarAttach(_ owner: UnsafeMutableRawPointer, _ callback: @escaping @convention(c) (Int32) -> Void) -> Bool {
    let host = CommandPanelHost.shared
    host.callback = callback
    if host.panel != nil { return true }
    let window = Unmanaged<NSWindow>.fromOpaque(owner).takeUnretainedValue()
    guard let content = window.contentView else { return false }
    window.contentView = nil
    window.orderOut(nil)
    let panel = CommandPanel(content: content)
    panel.delegate = host
    host.panel = panel
    return true
}

@_cdecl("t2e_command_bar_present")
public func commandBarPresent(_ mode: Int32) {
    guard let panel = CommandPanelHost.shared.panel else { return }
    let fresh = !panel.isVisible
    let size = NSSize(width: 488, height: panel.isVisible ? panel.frame.height : 80)
    switch mode {
    case 0:
        panel.acceptsKeys = false
        panel.orderOut(nil)
    case 1: panel.present(input: true, size: size, reset: fresh)
    default: panel.present(input: false, size: size, reset: fresh)
    }
}

@_cdecl("t2e_command_bar_fit")
public func commandBarFit(_ height: Double) {
    CommandPanelHost.shared.panel?.fit(height: CGFloat(height))
}

@_cdecl("t2e_command_bar_glass")
public func commandBarGlass() -> Bool {
    #if compiler(>=6.2)
    if #available(macOS 26.0, *) { return true }
    #endif
    return false
}

@_cdecl("t2e_command_bar_back")
public func commandBarBack(_ card: UnsafePointer<Double>, _ menu: UnsafePointer<Double>) {
    let rect = { (p: UnsafePointer<Double>) in CGRect(x: p[0], y: p[1], width: p[2], height: p[3]) }
    CommandPanelHost.shared.panel?.back([rect(card), rect(menu)])
}

@_cdecl("t2e_command_bar_drag")
public func commandBarDrag() {
    CommandPanelHost.shared.panel?.drag()
}

@_cdecl("t2e_command_bar_shortcut")
public func commandBarShortcut(_ shortcut: Int32, _ callback: @escaping @convention(c) (Int32) -> Void) -> Int32 {
    CommandPanelHost.shared.callback = callback
    return CommandPanelHost.shared.register(shortcut)
}

@_cdecl("t2e_command_bar_frontmost")
public func commandBarFrontmost() -> UnsafeMutablePointer<CChar>? {
    guard let app = NSWorkspace.shared.frontmostApplication, !app.isTerminated, let name = app.localizedName else { return nil }
    let pid = app.processIdentifier
    let element = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(element, 0.035)
    var focused: CFTypeRef?
    var title: CFTypeRef?
    if AXUIElementCopyAttributeValue(element, kAXFocusedWindowAttribute as CFString, &focused) == .success,
       let focused, CFGetTypeID(focused) == AXUIElementGetTypeID() {
        AXUIElementCopyAttributeValue(unsafeDowncast(focused, to: AXUIElement.self), kAXTitleAttribute as CFString, &title)
    }
    let data: [String: Any] = ["pid": pid, "appName": name, "bundleId": app.bundleIdentifier ?? "",
                               "windowTitle": String(((title as? String) ?? "").prefix(160))]
    guard let bytes = try? JSONSerialization.data(withJSONObject: data),
          let text = String(data: bytes, encoding: .utf8) else { return nil }
    return strdup(text)
}
