// Runtime-only DeviceKit adapter. No Apple artwork is distributed with this package.
// PDF composition and button placement adapted from tddworks/baguette (Apache-2.0).
// See third-party/NOTICE. Reduced to a standalone, read-only renderer.
import Foundation
import CoreGraphics
import ImageIO

func number(_ v: Any?) -> CGFloat { (v as? NSNumber).map { CGFloat($0.doubleValue) } ?? 0 }
func dict(_ v: Any?) -> [String: Any] { v as? [String: Any] ?? [:] }
func context(_ w: CGFloat, _ h: CGFloat) throws -> CGContext {
    guard w > 0, h > 0, w <= 8192, h <= 8192,
          let c = CGContext(data: nil, width: Int(w.rounded()), height: Int(h.rounded()), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw CocoaError(.fileReadCorruptFile) }
    return c
}
func pdf(_ url: URL) throws -> CGImage {
    guard let document = CGPDFDocument(url as CFURL), let page = document.page(at: 1) else { throw CocoaError(.fileReadCorruptFile) }
    var box = page.getBoxRect(.cropBox); if box.isEmpty { box = page.getBoxRect(.mediaBox) }
    let c = try context(box.width, box.height); c.translateBy(x: -box.minX, y: -box.minY); c.drawPDFPage(page)
    guard let result = c.makeImage() else { throw CocoaError(.fileReadCorruptFile) }; return result
}
func png(_ image: CGImage) throws -> String {
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else { throw CocoaError(.fileWriteUnknown) }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { throw CocoaError(.fileWriteUnknown) }
    return "data:image/png;base64," + (data as Data).base64EncodedString()
}
func render(profileURL: URL, chromeRoot: URL) throws -> [String: Any] {
    let profile = dict(try PropertyListSerialization.propertyList(from: Data(contentsOf: profileURL), options: [], format: nil))
    guard let fullID = profile["chromeIdentifier"] as? String else { throw CocoaError(.fileReadNoSuchFile) }
    let id = fullID.replacingOccurrences(of: "com.apple.dt.devicekit.chrome.", with: "")
    guard !id.contains("/"), !id.contains("..") else { throw CocoaError(.fileReadInvalidFileName) }
    let root = chromeRoot.appendingPathComponent(id + ".devicechrome/Contents/Resources")
    let chrome = dict(try JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("chrome.json"))))
    let images = dict(chrome["images"]), sizing = dict(images["sizing"]), padding = dict(images["devicePadding"])
    let left = number(sizing["leftWidth"]), right = number(sizing["rightWidth"]), top = number(sizing["topHeight"]), bottom = number(sizing["bottomHeight"])
    func asset(_ name: String) throws -> CGImage {
        guard !name.contains("/"), !name.contains("..") else { throw CocoaError(.fileReadInvalidFileName) }
        return try pdf(root.appendingPathComponent(name + ".pdf"))
    }
    let body: CGImage
    if let name = images["composite"] as? String { body = try asset(name) }
    else {
        let scale = number(profile["mainScreenScale"])
        guard scale > 0 else { throw CocoaError(.fileReadCorruptFile) }
        let w = number(profile["mainScreenWidth"]) / scale + left + right
        let h = number(profile["mainScreenHeight"]) / scale + top + bottom
        let c = try context(w, h)
        var pieces: [String: CGImage] = [:]
        for name in ["topLeft", "top", "topRight", "right", "bottomRight", "bottom", "bottomLeft", "left"] {
            guard let source = images[name] as? String else { throw CocoaError(.fileReadCorruptFile) }; pieces[name] = try asset(source)
        }
        let cw = CGFloat(pieces["topLeft"]!.width), ch = CGFloat(pieces["topLeft"]!.height)
        let rects: [String: CGRect] = [
            "topLeft": CGRect(x:0,y:h-ch,width:cw,height:ch), "topRight": CGRect(x:w-cw,y:h-ch,width:cw,height:ch),
            "bottomLeft": CGRect(x:0,y:0,width:cw,height:ch), "bottomRight": CGRect(x:w-cw,y:0,width:cw,height:ch),
            "top": CGRect(x:cw,y:h-ch,width:w-2*cw,height:ch), "bottom": CGRect(x:cw,y:0,width:w-2*cw,height:ch),
            "left": CGRect(x:0,y:ch,width:cw,height:h-2*ch), "right": CGRect(x:w-cw,y:ch,width:cw,height:h-2*ch)]
        for (name, rect) in rects where rect.width > 0 && rect.height > 0 { c.draw(pieces[name]!, in: rect) }
        guard let result = c.makeImage() else { throw CocoaError(.fileReadCorruptFile) }; body = result
    }
    let bw = CGFloat(body.width), bh = CGFloat(body.height), px = number(padding["left"]), py = number(padding["top"])
    let w = bw + px + number(padding["right"]), h = bh + py + number(padding["bottom"])
    let c = try context(w,h)
    func draw(_ image: CGImage, _ x: CGFloat, _ y: CGFloat) { c.draw(image,in:CGRect(x:x,y:h-y-CGFloat(image.height),width:CGFloat(image.width),height:CGFloat(image.height))) }
    func buttons(onTop: Bool) {
        for button in chrome["inputs"] as? [[String:Any]] ?? [] where (button["onTop"] as? Bool ?? false) == onTop {
            guard let name = button["image"] as? String, let image = try? asset(name) else { continue }
            let offsets = dict(button["offsets"]), n = dict(offsets["normal"]), r = dict(offsets["rollover"] ?? offsets["normal"])
            let rx = 2*number(n["x"])-number(r["x"]), ry = 2*number(n["y"])-number(r["y"])
            let iw = CGFloat(image.width), ih = CGFloat(image.height)
            var x: CGFloat, y: CGFloat
            switch button["anchor"] as? String {
            case "left": x = number(r["x"])-iw/2; y = number(r["y"])
            case "right": x = bw+rx; y = ry
            case "top": x = button["align"] as? String == "trailing" ? bw+rx-iw : (button["align"] as? String == "center" ? (bw-iw)/2+rx : rx); y = ry-ih
            case "bottom": x = button["align"] as? String == "trailing" ? bw+rx-iw : (button["align"] as? String == "center" ? (bw-iw)/2+rx : rx); y = bh+ry
            default: continue
            }
            draw(image, px+x, py+y)
        }
    }
    buttons(onTop:false); draw(body,px,py); buttons(onTop:true)
    guard let image = c.makeImage() else { throw CocoaError(.fileReadCorruptFile) }
    let radius = max(0,number(dict(dict(chrome["paths"])["simpleOutsideBorder"])["cornerRadiusX"])-max(left,top))
    return ["source":"xcode-devicekit", "width":w, "height":h, "image":try png(image), "screen":["x":px+left,"y":py+top,"width":bw-left-right,"height":bh-top-bottom,"radius":radius]]
}
do {
    guard CommandLine.arguments.count == 3 else { throw CocoaError(.fileReadInvalidFileName) }
    let result = try render(profileURL:URL(fileURLWithPath:CommandLine.arguments[1]),chromeRoot:URL(fileURLWithPath:CommandLine.arguments[2]))
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:result))
} catch { fputs("Installed device exterior unavailable\n",stderr); exit(1) }
