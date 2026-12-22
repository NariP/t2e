import AppKit
import ApplicationServices
import Foundation

private enum ControlError: Error { case message(String) }
private func reject(_ s:String) -> ControlError { .message(s) }
private func controllable(_ app:NSRunningApplication)->Bool {
    app.activationPolicy == .regular && !app.isTerminated && app.bundleIdentifier != nil
        && app.processIdentifier != ProcessInfo.processInfo.processIdentifier
        && app.bundleIdentifier != Bundle.main.bundleIdentifier
}
private typealias Fields = [String:Any]
private func attribute(_ element:AXUIElement,_ name:String)->CFTypeRef? {
    var value:CFTypeRef?
    guard AXUIElementCopyAttributeValue(element,name as CFString,&value) == .success else {return nil}
    return value
}
private func string(_ element:AXUIElement,_ name:String)->String {attribute(element,name) as? String ?? ""}
private func children(_ element:AXUIElement,_ name:String = kAXChildrenAttribute)->[AXUIElement] {attribute(element,name) as? [AXUIElement] ?? []}
private func title(_ element:AXUIElement)->String {
    let name=string(element,kAXTitleAttribute)
    return String((name.isEmpty ? string(element,kAXDescriptionAttribute) : name).prefix(180))
}
private func nodes(_ root:AXUIElement)->[(String,AXUIElement)] {
    var pending=[("0",root)], seen=Set<CFHashCode>(), output=[(String,AXUIElement)]()
    while let (path,element)=pending.popLast(), output.count<900 {
        guard seen.insert(CFHash(element)).inserted, path.utf8.count<160 else {continue}
        let sub=string(element,kAXSubroleAttribute)
        guard !sub.contains("Secure"), !["AXSheet","AXDialog","AXMenu"].contains(string(element,kAXRoleAttribute)) else {continue}
        output.append((path,element))
        for (i,child) in children(element).prefix(200).enumerated().reversed(){pending.append(("\(path).\(i)",child))}
    }
    return output
}
private func eligible(_ el:AXUIElement)->Bool {
    guard string(el,kAXRoleAttribute)=="AXButton", !title(el).isEmpty, attribute(el,kAXEnabledAttribute) as? Bool != false else {return false}
    var actions:CFArray?
    return AXUIElementCopyActionNames(el,&actions) == .success && (actions as? [String])?.contains(kAXPressAction)==true
}
private func protect(_ former:NSRunningApplication?,_ target:NSRunningApplication)throws{
    if former?.processIdentifier != target.processIdentifier && NSWorkspace.shared.frontmostApplication?.processIdentifier == target.processIdentifier {
        former?.activate(options:[])
        throw reject("The app changed focus. Check its window before trying again.")
    }
}
private func execute(_ data:Fields)throws -> Fields{
    let op=data["op"] as? String ?? ""
    let trusted=AXIsProcessTrusted()
    if op=="permission" {let key=kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String;return ["trusted":AXIsProcessTrustedWithOptions([key:true] as CFDictionary)]}
    if op=="apps" {return ["trusted":trusted,"apps":NSWorkspace.shared.runningApplications.compactMap { app -> Fields? in guard controllable(app),let id=app.bundleIdentifier else{return nil};return ["id":id,"name":app.localizedName ?? id] }]}
    let bundle=data["bundle"] as? String ?? ""
    let apps=NSRunningApplication.runningApplications(withBundleIdentifier:bundle).filter(controllable)
    guard trusted else {throw reject("Allow t2e in System Settings → Privacy & Security → Accessibility.")}
    guard apps.count==1,let app=apps.first else {throw reject("Open the selected app and its window.")}
    let tree=AXUIElementCreateApplication(app.processIdentifier);AXUIElementSetMessagingTimeout(tree,0.35)
    let windows=children(tree,kAXWindowsAttribute).filter{attribute($0,kAXMinimizedAttribute) as? Bool != true}
    guard let window=windows.first else{throw reject("Open a visible window in the selected app.")}
    let rows=nodes(window), previous=NSWorkspace.shared.frontmostApplication
    if op=="inspect" {let buttons=rows.compactMap{(key,el)->Fields? in guard eligible(el) else{return nil};return ["id":key,"label":title(el),"role":"AXButton"]};return ["pid":Int(app.processIdentifier),"window":title(window),"controls":buttons]}
    guard op=="press", (data["pid"] as? Int)==Int(app.processIdentifier), (data["window"] as? String)==title(window),let id=data["control"] as? String,let label=data["label"] as? String,let el=rows.first(where:{$0.0==id})?.1,eligible(el),title(el)==label else{throw reject("The reviewed window changed. Inspect it again.")}
    guard AXUIElementPerformAction(el,kAXPressAction as CFString) == .success else{throw reject("The app could not press this control.")}
    try protect(previous,app)
    return ["pressed":true]
}
@_cdecl("t2e_native_ax")
public func t2eNativeAX(_ raw:UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>? {
    let result:Fields
    do {guard let raw,let input=String(validatingUTF8:raw)?.data(using:.utf8),input.count<=65536,let value=try JSONSerialization.jsonObject(with:input) as? Fields else{throw reject("Invalid app request.")};result=["value":try execute(value)]}
    catch ControlError.message(let message){result=["error":message]}
    catch {result=["error":"Could not read the selected app."]}
    guard let bytes=try? JSONSerialization.data(withJSONObject:result),let text=String(data:bytes,encoding:.utf8) else{return nil};return strdup(text)
}
@_cdecl("t2e_free_ax")
public func freeNativeAX(_ ptr:UnsafeMutablePointer<CChar>?){free(ptr)}

private struct AppIdentity: Codable, Hashable {
    let name: String
    let bundle_id: String
    let bundle_stem: String
    let activation_policy: String
}

private func matches(_ candidate: String, _ target: String) -> Bool {
    candidate.caseInsensitiveCompare(target) == .orderedSame
}

private func runningMatches(_ target: String) -> [AppIdentity] {
    NSWorkspace.shared.runningApplications.compactMap { app in
        guard !app.isTerminated else { return nil }
        let name = app.localizedName ?? ""
        let bundle = app.bundleIdentifier ?? ""
        let stem = app.bundleURL?.deletingPathExtension().lastPathComponent ?? ""
        guard [name, bundle, stem].contains(where: { matches($0, target) }) else { return nil }
        let policy: String
        switch app.activationPolicy {
        case .regular: policy = "regular"
        case .accessory: policy = "accessory"
        case .prohibited: policy = "prohibited"
        @unknown default: policy = "unknown"
        }
        return AppIdentity(name: name, bundle_id: bundle, bundle_stem: stem, activation_policy: policy)
    }
}

private func installedBundles() -> [URL] {
    let files = FileManager.default
    let roots = ["/Applications", "/System/Applications", "/System/Applications/Utilities",
                 "/System/Library/CoreServices/Applications", files.homeDirectoryForCurrentUser.appendingPathComponent("Applications").path]
    let keys: Set<URLResourceKey> = [.isDirectoryKey, .isSymbolicLinkKey, .isPackageKey]
    func children(_ folder: URL) -> [URL] {
        (try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys), options: .skipsHiddenFiles)) ?? []
    }
    var bundles = Set<URL>()
    for root in roots.map({ URL(fileURLWithPath: $0, isDirectory: true) }) {
        for item in children(root) {
            if item.pathExtension.lowercased() == "app" {
                bundles.insert(item)
            } else if let values = try? item.resourceValues(forKeys: keys),
                      values.isDirectory == true, values.isPackage != true, values.isSymbolicLink != true {
                bundles.formUnion(children(item).filter { $0.pathExtension.lowercased() == "app" })
            }
        }
    }
    return bundles.sorted { $0.path < $1.path }
}

private func installedMatches(_ target: String) -> [AppIdentity] {
    let languages = Set(Locale.preferredLanguages + Locale.preferredLanguages.map { String($0.prefix(2)) } + ["ko", "en", "Base"])
    func names(_ dictionary: [String: Any]?) -> [String] {
        ["CFBundleDisplayName", "CFBundleName"].compactMap { dictionary?[$0] as? String }
    }
    func dictionary(at url: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return (try? PropertyListSerialization.propertyList(from: data, options: [], format: nil)) as? [String: Any]
    }
    let tableLanguages = Set(languages.map { $0.replacingOccurrences(of: "-", with: "_").lowercased() })
    return installedBundles().compactMap { url in
        guard let bundle = Bundle(url: url), let id = bundle.bundleIdentifier, !id.isEmpty else { return nil }
        let stem = url.deletingPathExtension().lastPathComponent
        let display = FileManager.default.displayName(atPath: url.path)
        let shortDisplay = display.lowercased().hasSuffix(".app") ? String(display.dropLast(4)) : display
        let localized = names(bundle.localizedInfoDictionary)
        let defaults = names(bundle.infoDictionary)
        let simple = [stem, display, shortDisplay, id] + localized + defaults
        let matchesMetadata = simple.contains { matches($0, target) }
        let resources = url.appendingPathComponent("Contents/Resources")
        let matchesStrings = !matchesMetadata && languages.contains { language in
            let strings = resources.appendingPathComponent("\(language).lproj/InfoPlist.strings")
            return names(dictionary(at: strings)).contains { matches($0, target) }
        }
        let matchesTable = !matchesMetadata && !matchesStrings &&
            (dictionary(at: resources.appendingPathComponent("InfoPlist.loctable"))?.contains { language, value in
                tableLanguages.contains(language.replacingOccurrences(of: "-", with: "_").lowercased()) &&
                    names(value as? [String: Any]).contains { matches($0, target) }
            } ?? false)
        guard matchesMetadata || matchesStrings || matchesTable else { return nil }
        return AppIdentity(name: localized.first ?? defaults.first ?? shortDisplay, bundle_id: id,
                           bundle_stem: stem, activation_policy: "regular")
    }
}

private func encodedIdentities(_ matches: [AppIdentity]) -> UnsafeMutablePointer<CChar>? {
    let unique = matches.reduce(into: [AppIdentity]()) { result, item in
        if !result.contains(where: {
            $0.name == item.name && $0.bundle_id == item.bundle_id && $0.activation_policy == item.activation_policy && $0.bundle_stem == item.bundle_stem
        }) { result.append(item) }
    }
    guard let data = try? JSONEncoder().encode(unique), let text = String(data: data, encoding: .utf8)
    else { return nil }
    return strdup(text)
}

@_cdecl("t2e_ax_app_identities")
public func axAppIdentities(_ raw: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>? {
    guard let raw, let target = String(validatingUTF8: raw) else { return nil }
    return encodedIdentities(runningMatches(target))
}

@_cdecl("t2e_ax_resolve_app")
public func axResolveApp(_ raw: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>? {
    guard let raw, let input = String(validatingUTF8: raw) else { return nil }
    let target = input.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !target.isEmpty else { return encodedIdentities([]) }
    return encodedIdentities(runningMatches(target) + installedMatches(target))
}
