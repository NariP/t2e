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

@_cdecl("t2e_ax_app_identities")
public func axAppIdentities(_ raw: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>? {
    guard let raw, let target = String(validatingUTF8: raw) else { return nil }
    let apps: [[String: String]] = NSWorkspace.shared.runningApplications.compactMap { app in
        guard !app.isTerminated else { return nil }
        let name = app.localizedName ?? ""
        let bundle = app.bundleIdentifier ?? ""
        guard name.caseInsensitiveCompare(target) == .orderedSame ||
                bundle.caseInsensitiveCompare(target) == .orderedSame else { return nil }
        let policy: String
        switch app.activationPolicy {
        case .regular: policy = "regular"
        case .accessory: policy = "accessory"
        case .prohibited: policy = "prohibited"
        @unknown default: policy = "unknown"
        }
        // Keep every live match so Rust can check blocked aliases before ranking.
        return ["name": name, "bundle_id": bundle, "activation_policy": policy]
    }
    guard let bytes = try? JSONSerialization.data(withJSONObject: apps),
          let text = String(data: bytes, encoding: .utf8) else { return nil }
    return strdup(text)
}
