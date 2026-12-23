import AppKit
import ApplicationServices

private struct PickWindow: Codable {
    let id: Int
    let pid: Int32
    let appName: String
    let bundleId: String
    let windowTitle: String
    let x: Double
    let y: Double
    let width: Double
    let height: Double

    var bounds: CGRect { CGRect(x: x, y: y, width: width, height: height) }
}

private struct PickRequest: Codable {
    let windows: [PickWindow]
    let selected: [Int]
    let hint: String
}

private func accessibilityTitles(_ pid: pid_t) -> [(CGRect, String)] {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.05)
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success,
          let windows = value as? [AXUIElement] else { return [] }
    return windows.compactMap { window in
        var title: CFTypeRef?
        var position: CFTypeRef?
        var size: CFTypeRef?
        AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &title)
        guard AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &position) == .success,
              AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &size) == .success,
              let position, let size,
              CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var origin = CGPoint.zero
        var extent = CGSize.zero
        AXValueGetValue(unsafeDowncast(position, to: AXValue.self), .cgPoint, &origin)
        AXValueGetValue(unsafeDowncast(size, to: AXValue.self), .cgSize, &extent)
        return (CGRect(origin: origin, size: extent), (title as? String) ?? "")
    }
}

/// Ordinary windows on the current desktop, front to back, in screen coordinates with a top-left origin.
private func visibleWindows() -> [PickWindow] {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let rows = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else { return [] }
    let own = ProcessInfo.processInfo.processIdentifier
    var titles: [pid_t: [(CGRect, String)]] = [:]
    var apps: [pid_t: NSRunningApplication?] = [:]
    var result: [PickWindow] = []
    for row in rows {
        guard (row[kCGWindowLayer as String] as? Int) == 0,
              ((row[kCGWindowAlpha as String] as? Double) ?? 1) > 0,
              let id = row[kCGWindowNumber as String] as? Int,
              let pid = row[kCGWindowOwnerPID as String] as? pid_t, pid != own,
              let box = row[kCGWindowBounds as String] as? NSDictionary,
              let bounds = CGRect(dictionaryRepresentation: box),
              bounds.width >= 60, bounds.height >= 40 else { continue }
        if apps[pid] == nil { apps[pid] = NSRunningApplication(processIdentifier: pid) }
        guard let app = apps[pid] ?? nil, app.activationPolicy == .regular, !app.isTerminated,
              let name = app.localizedName else { continue }
        if titles[pid] == nil { titles[pid] = accessibilityTitles(pid) }
        let near = titles[pid]?.first(where: {
            abs($0.0.minX - bounds.minX) < 3 && abs($0.0.minY - bounds.minY) < 3
                && abs($0.0.width - bounds.width) < 3 && abs($0.0.height - bounds.height) < 3
        })
        let title = near?.1 ?? (row[kCGWindowName as String] as? String) ?? ""
        result.append(PickWindow(id: id, pid: pid, appName: name, bundleId: app.bundleIdentifier ?? "",
                                 windowTitle: String(title.prefix(160)), x: bounds.minX, y: bounds.minY,
                                 width: bounds.width, height: bounds.height))
        if result.count >= 64 { break }
    }
    return result
}

@_cdecl("t2e_window_list")
public func windowList() -> UnsafeMutablePointer<CChar>? {
    guard let bytes = try? JSONEncoder().encode(visibleWindows()),
          let text = String(data: bytes, encoding: .utf8) else { return nil }
    return strdup(text)
}

private final class PickerPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

private final class PickerView: NSView {
    var session: PickerSession?
    var origin = CGPoint.zero
    var showsHint = false
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .activeAlways, .inVisibleRect],
                                       owner: self, userInfo: nil))
    }

    private func local(_ rect: CGRect) -> CGRect { rect.offsetBy(dx: -origin.x, dy: -origin.y) }

    private func global(_ event: NSEvent) -> CGPoint {
        let point = convert(event.locationInWindow, from: nil)
        return CGPoint(x: point.x + origin.x, y: point.y + origin.y)
    }

    override func mouseMoved(with event: NSEvent) { session?.hover(global(event)) }
    override func mouseDown(with event: NSEvent) { session?.toggle(global(event)) }
    override func keyDown(with event: NSEvent) {
        switch event.keyCode {
        case 36, 76: session?.finish(confirm: true)
        case 53: session?.finish(confirm: false)
        default: break
        }
    }

    private func badge(_ text: String, center: CGPoint, fill: NSColor) {
        let style: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 12, weight: .semibold), .foregroundColor: NSColor.white,
        ]
        let size = (text as NSString).size(withAttributes: style)
        let box = CGRect(x: center.x - size.width / 2 - 10, y: center.y - size.height / 2 - 4,
                         width: size.width + 20, height: size.height + 8)
        fill.setFill()
        NSBezierPath(roundedRect: box, xRadius: box.height / 2, yRadius: box.height / 2).fill()
        (text as NSString).draw(at: CGPoint(x: box.minX + 10, y: box.minY + 4), withAttributes: style)
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let session else { return }
        NSColor.black.withAlphaComponent(0.14).setFill()
        bounds.fill()
        let accent = NSColor.controlAccentColor
        for window in session.windows.reversed() {
            let picked = session.selected.contains(window.id)
            let hovered = session.hovered == window.id
            guard picked || hovered else { continue }
            let rect = local(window.bounds).insetBy(dx: 1.5, dy: 1.5)
            guard rect.intersects(bounds) else { continue }
            let path = NSBezierPath(roundedRect: rect, xRadius: 10, yRadius: 10)
            accent.withAlphaComponent(picked ? 0.2 : 0.12).setFill()
            path.fill()
            accent.setStroke()
            path.lineWidth = 3
            path.stroke()
            let name = window.windowTitle.isEmpty ? window.appName : "\(window.appName) · \(window.windowTitle)"
            let label = String((picked ? "✓ \(name)" : name).prefix(60))
            badge(label, center: CGPoint(x: rect.midX, y: rect.midY), fill: accent)
        }
        if showsHint {
            badge(session.hint, center: CGPoint(x: bounds.midX, y: bounds.maxY - 56),
                  fill: NSColor.black.withAlphaComponent(0.78))
        }
    }
}

private final class PickerSession {
    static var current: PickerSession?
    let windows: [PickWindow]
    let hint: String
    var selected: Set<Int>
    var hovered: Int?
    private var panels: [PickerPanel] = []
    private let done: @convention(c) (UnsafePointer<CChar>?) -> Void

    init(_ request: PickRequest, done: @escaping @convention(c) (UnsafePointer<CChar>?) -> Void) {
        windows = request.windows
        hint = request.hint
        selected = Set(request.selected)
        self.done = done
    }

    private func window(at point: CGPoint) -> PickWindow? {
        windows.first(where: { $0.bounds.contains(point) })
    }

    private func redraw() { panels.forEach { $0.contentView?.needsDisplay = true } }

    func hover(_ point: CGPoint) {
        let next = window(at: point)?.id
        guard next != hovered else { return }
        hovered = next
        redraw()
    }

    func toggle(_ point: CGPoint) {
        guard let id = window(at: point)?.id else { return }
        if selected.contains(id) { selected.remove(id) } else { selected.insert(id) }
        redraw()
    }

    func start() {
        guard let primary = NSScreen.screens.first else { return finish(confirm: false) }
        let mouse = NSEvent.mouseLocation
        for screen in NSScreen.screens {
            let panel = PickerPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel],
                                    backing: .buffered, defer: false)
            panel.level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue - 1)
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.hasShadow = false
            panel.isReleasedWhenClosed = false
            panel.acceptsMouseMovedEvents = true
            let view = PickerView(frame: NSRect(origin: .zero, size: screen.frame.size))
            view.session = self
            view.origin = CGPoint(x: screen.frame.minX, y: primary.frame.maxY - screen.frame.maxY)
            view.showsHint = screen.frame.contains(mouse)
            panel.contentView = view
            panel.orderFrontRegardless()
            if view.showsHint || panels.isEmpty {
                panel.makeKey()
                panel.makeFirstResponder(view)
            }
            panels.append(panel)
        }
        NSCursor.crosshair.push()
    }

    func finish(confirm: Bool) {
        NSCursor.pop()
        panels.forEach { $0.orderOut(nil) }
        panels = []
        PickerSession.current = nil
        guard confirm, let bytes = try? JSONEncoder().encode(selected.sorted()),
              let text = String(data: bytes, encoding: .utf8) else { return done(nil) }
        text.withCString { done($0) }
    }
}

/// Lets the person click windows on screen. Calls back once with a JSON array of the chosen ids, or nil when cancelled.
@_cdecl("t2e_window_pick")
public func windowPick(_ raw: UnsafePointer<CChar>?, _ done: @escaping @convention(c) (UnsafePointer<CChar>?) -> Void) {
    PickerSession.current?.finish(confirm: false)
    guard let raw, let data = String(cString: raw).data(using: .utf8),
          let request = try? JSONDecoder().decode(PickRequest.self, from: data) else { return done(nil) }
    let session = PickerSession(request, done: done)
    PickerSession.current = session
    session.start()
}
