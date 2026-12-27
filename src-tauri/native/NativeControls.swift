import AppKit
import Foundation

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
