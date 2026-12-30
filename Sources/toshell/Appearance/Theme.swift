import Cocoa

// MARK: - Theme

struct Palette {
    let canvas: NSColor
    let sidebar: NSColor
    let topStrip: NSColor
    let stripEdge: NSColor
    let pill: NSColor
    let rowBand: NSColor
    let rowSep: NSColor
    let rowHover: NSColor
    let cardFill: NSColor
    let cardBorder: NSColor
    let title: NSColor
    let titleIdle: NSColor
    let subtitle: NSColor
    let dimIcon: NSColor
    let termCircle: NSColor
    let chipFill: NSColor
    let chipBorder: NSColor
    let chipText: NSColor
    let chipHover: NSColor
    let segActive: NSColor
    let terminalFG: NSColor
    let fieldText: NSColor
    let placeholder: NSColor
    let caret: NSColor
    let isLight: Bool
}

func gray(_ v: CGFloat) -> NSColor { NSColor(srgbRed: v, green: v, blue: v, alpha: 1) }

extension Palette {
    static let warp = Palette(
        canvas: rgb(0x10141d), sidebar: rgb(0x171d29), topStrip: gray(0.067),
        stripEdge: rgb(0x2a3344), pill: gray(0.048), rowBand: gray(0.111),
        rowSep: gray(0.096), rowHover: rgb(0x202838), cardFill: rgb(0x273549),
        cardBorder: rgb(0x3b4b60), title: rgb(0xf0f5ff), titleIdle: rgb(0xb9c7d9),
        subtitle: gray(0.62), dimIcon: gray(0.62), termCircle: gray(0.158),
        chipFill: gray(0.067), chipBorder: gray(0.125), chipText: gray(0.667),
        chipHover: gray(0.121), segActive: gray(0.094), terminalFG: rgb(0xdde6f3),
        fieldText: gray(0.90), placeholder: gray(0.55), caret: gray(0.90),
        isLight: false
    )
    static let black = Palette(
        canvas: gray(0.0), sidebar: gray(0.024), topStrip: gray(0.024),
        stripEdge: gray(0.098), pill: gray(0.035), rowBand: gray(0.075),
        rowSep: gray(0.055), rowHover: gray(0.045), cardFill: gray(0.157),
        cardBorder: gray(0.278), title: gray(0.9), titleIdle: gray(0.7),
        subtitle: gray(0.62), dimIcon: gray(0.62), termCircle: gray(0.13),
        chipFill: gray(0.024), chipBorder: gray(0.078), chipText: gray(0.62),
        chipHover: gray(0.09), segActive: gray(0.055), terminalFG: gray(0.88),
        fieldText: gray(0.9), placeholder: gray(0.5), caret: gray(0.9),
        isLight: false
    )
    static let light = Palette(
        canvas: gray(1.0), sidebar: rgb(0xf3f5f9), topStrip: gray(0.945),
        stripEdge: gray(0.85), pill: gray(0.905), rowBand: gray(0.897),
        rowSep: gray(0.875), rowHover: gray(0.925), cardFill: gray(1.0),
        cardBorder: gray(0.76), title: gray(0.12), titleIdle: gray(0.3),
        subtitle: gray(0.37), dimIcon: gray(0.37), termCircle: gray(0.62),
        chipFill: gray(0.945), chipBorder: gray(0.85), chipText: gray(0.38),
        chipHover: gray(0.91), segActive: gray(0.87), terminalFG: gray(0.12),
        fieldText: gray(0.12), placeholder: gray(0.39), caret: gray(0.15),
        isLight: true
    )
    static func named(_ id: String) -> Palette {
        switch id {
        case "black": return .black
        case "light": return .light
        default: return .warp
        }
    }
}

enum Theme {
    static var selection: NSColor { current.isLight ? gray(0.885) : NSColor.white.withAlphaComponent(0.085) }
    static var hoverFill: NSColor { current.isLight ? gray(0.92) : NSColor.white.withAlphaComponent(0.045) }
    static var current: Palette = .warp
    static var canvas: NSColor { current.canvas }
    static var sidebar: NSColor { current.sidebar }
    static var topStrip: NSColor { current.topStrip }
    static var stripEdge: NSColor { current.stripEdge }
    static var pill: NSColor { current.pill }
    static var rowBand: NSColor { current.rowBand }
    static var rowSep: NSColor { current.rowSep }
    static var rowHover: NSColor { current.rowHover }
    static var cardFill: NSColor { current.cardFill }
    static var cardBorder: NSColor { current.cardBorder }
    static var title: NSColor { current.title }
    static var titleIdle: NSColor { current.titleIdle }
    static var subtitle: NSColor { current.subtitle }
    static var dimIcon: NSColor { current.dimIcon }
    static var termCircle: NSColor { current.termCircle }
    static var chipFill: NSColor { current.chipFill }
    static var chipBorder: NSColor { current.chipBorder }
    static var chipText: NSColor { current.chipText }
    static var chipHover: NSColor { current.chipHover }
    static var segActive: NSColor { current.segActive }
    static var terminalFG: NSColor { current.terminalFG }
    static var fieldText: NSColor { current.fieldText }
    static var placeholder: NSColor { current.placeholder }
    static var caret: NSColor { current.caret }
    static var link: NSColor {
        current.isLight
            ? rgb(0x0764b3) : rgb(0x6ad9e0)
    }
}

func rgb(_ n: Int) -> NSColor {
    NSColor(srgbRed: CGFloat(n >> 16) / 255, green: CGFloat(n >> 8 & 255) / 255,
            blue: CGFloat(n & 255) / 255, alpha: 1)
}

func terminalFont(_ size: CGFloat) -> NSFont {
    switch UserDefaults.standard.string(forKey: "fontName") {
    case "系统等宽": return .monospacedSystemFont(ofSize: size, weight: .regular)
    case "Menlo": return NSFont(name: "Menlo", size: size) ?? hack(size)
    default: return hack(size)
    }
}

func hack(_ size: CGFloat, bold: Bool = false) -> NSFont {
    NSFont(name: bold ? "Hack-Bold" : "Hack", size: size)
        ?? NSFont.monospacedSystemFont(ofSize: size, weight: bold ? .bold : .regular)
}

func displayPath(_ path: String?) -> String {
    guard let path, !path.isEmpty else { return "~" }
    if UserDefaults.standard.bool(forKey: "fullPaths") { return path }
    let home = NSHomeDirectory()
    if path == home { return "~" }
    if path.hasPrefix(home + "/") { return "~" + path.dropFirst(home.count) }
    return path
}
