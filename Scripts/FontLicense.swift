import CoreText
import Foundation

let url = URL(fileURLWithPath: "Resources/Fonts/Hack-Regular.ttf")
guard let fonts = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor],
      let descriptor = fonts.first,
      let license = CTFontCopyName(CTFontCreateWithFontDescriptor(descriptor, 12, nil), kCTFontLicenseNameKey) as String?,
      license.contains("BITSTREAM VERA LICENSE"), license.contains("MIT License") else {
    fatalError("未读到 Hack 字体许可，已停止打包。")
}
try license.write(toFile: CommandLine.arguments[1], atomically: true, encoding: .utf8)
