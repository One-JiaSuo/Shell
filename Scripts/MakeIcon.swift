import AppKit

let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
for scale in [1, 2] {
    for size in [16, 32, 128, 256, 512] {
        let pixels = size * scale
        guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels,
            pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
            isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
              let context = NSGraphicsContext(bitmapImageRep: bitmap) else { exit(1) }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        let cg = context.cgContext
        cg.scaleBy(x: CGFloat(pixels) / 1024, y: CGFloat(pixels) / 1024)
        let rect = NSRect(x: 94, y: 94, width: 836, height: 836)
        let tile = NSBezierPath(roundedRect: rect, xRadius: 188, yRadius: 188)
        cg.saveGState()
        cg.setShadow(offset: .init(width: 0, height: -19), blur: 36, color: NSColor.black.withAlphaComponent(0.35).cgColor)
        NSColor.black.setFill()
        tile.fill()
        cg.restoreGState()
        let navy = NSColor(srgbRed: 0.07, green: 0.10, blue: 0.17, alpha: 1)
        let blue = NSColor(srgbRed: 0.15, green: 0.24, blue: 0.40, alpha: 1)
        NSGradient(starting: navy, ending: blue)?.draw(in: tile, angle: 65)
        tile.lineWidth = 6
        NSColor.white.withAlphaComponent(0.2).setStroke()
        tile.stroke()
        let prompt = NSBezierPath()
        prompt.move(to: NSPoint(x: 296, y: 674))
        prompt.line(to: NSPoint(x: 488, y: 512))
        prompt.line(to: NSPoint(x: 296, y: 350))
        prompt.lineCapStyle = .round
        prompt.lineJoinStyle = .round
        prompt.lineWidth = 78
        NSColor.white.setStroke()
        prompt.stroke()
        let caret = NSBezierPath(roundedRect: NSRect(x: 509, y: 309, width: 250, height: 77), xRadius: 38, yRadius: 38)
        NSColor(srgbRed: 0.28, green: 0.87, blue: 0.87, alpha: 1).setFill()
        caret.fill()
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        let png = directory.appendingPathComponent("icon_\(size)x\(size)\(suffix).png")
        guard let data = bitmap.representation(using: .png, properties: [:]) else { exit(1) }
        try data.write(to: png)
    }
}
