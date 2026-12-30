import Cocoa
import TerminalCore

final class SettingsViewController: NSViewController {
    private let themes = ["system", "warp", "black", "light"]
    private let themeControl = NSSegmentedControl(labels: ["跟随系统", "深色", "纯黑", "浅色"], trackingMode: .selectOne, target: nil, action: nil)
    private let opacitySlider = NSSlider(value: 1, minValue: 0.55, maxValue: 1, target: nil, action: nil)
    private let widthSlider = NSSlider(value: 222, minValue: 172, maxValue: 380, target: nil, action: nil)
    private let widthValue = NSTextField(labelWithString: "222 点")
    private let fontControl = NSStepper()
    private let percent = NSTextField(labelWithString: "100%")
    private let size = NSTextField(labelWithString: "13 磅")
    private let inherit = NSButton(checkboxWithTitle: "沿用当前工作目录", target: nil, action: nil)
    var onTheme: ((String) -> Void)?
    var onOpacity: ((CGFloat) -> Void)?
    var onFont: ((CGFloat) -> Void)?
    var onInherit: ((Bool) -> Void)?
    var onPreference: ((String) -> Void)?
    private let pages = NSSegmentedControl(labels: ["外观", "终端", "工作区", "分屏", "交互", "命令"], trackingMode: .selectOne, target: nil, action: nil)
    private let help = NSTextField(wrappingLabelWithString: "")
    private let hints = [
        "窗口较窄时会限制侧栏宽度。双击侧栏右边缘可恢复默认宽度。路径显示方式不影响复制的完整路径。",
        "回滚行数只对新终端生效，不会清理当前输出。行数越多，保留大量输出时占用的内存越多。",
        "开启后每 8 秒保存本机布局，异常退出后可选择恢复。关闭会清空自动快照，不影响手动保存的项目。",
        "会话旁的「＋」按这里的方向分屏。⌘D 始终向右，⇧⌘D 始终向下。只剩一个终端时，侧栏自动恢复单卡片。",
        "直接粘贴时，多行文本可能立即执行。随时可改回智能确认。文件始终插入完整路径，不会附加回车。",
        "命令可能含敏感信息。输出只在内存中；收藏保存在本机。关闭历史保存会删除已保存的历史，不影响收藏和 Shell 自带历史。"
    ]
    private var groups = [NSStackView]()

    func configure(theme: String, opacity: CGFloat, font: CGFloat, inheritDirectory: Bool) {
        themeControl.selectedSegment = themes.firstIndex(of: theme) ?? 0
        opacitySlider.doubleValue = opacity
        fontControl.doubleValue = font
        inherit.state = inheritDirectory ? .on : .off
        refresh()
    }

    override func loadView() {
        view = NSView(frame: NSRect(x: 0, y: 0, width: 440, height: 354))
        pages.target = self
        pages.action = #selector(selectPage)
        pages.selectedSegment = 0
        pages.segmentDistribution = .fillEqually
        pages.frame = NSRect(x: 18, y: 306, width: 404, height: 30)
        pages.setAccessibilityLabel("设置分类")
        view.addSubview(pages)
        let separator = NSBox(frame: NSRect(x: 22, y: 61, width: 396, height: 1))
        separator.boxType = .separator
        view.addSubview(separator)
        help.font = .systemFont(ofSize: 11.5)
        help.textColor = .secondaryLabelColor
        help.frame = NSRect(x: 20, y: 9, width: 400, height: 41)
        view.addSubview(help)
        fontControl.minValue = 9
        fontControl.maxValue = 32
        fontControl.valueWraps = false
        fontControl.setAccessibilityLabel("终端字号")
        opacitySlider.setAccessibilityLabel("窗口不透明度")
        widthSlider.setAccessibilityLabel("侧栏宽度")
        widthSlider.doubleValue = UserDefaults.standard.double(forKey: "sidebarWidth")
        widthSlider.identifier = .init("sidebarWidth")
        widthSlider.target = self
        widthSlider.action = #selector(preference(_:))
        themeControl.setAccessibilityLabel("主题")
        for control in [themeControl as NSControl, fontControl, opacitySlider, inherit] {
            control.target = self
            control.action = #selector(change(_:))
        }
        func row(_ label: String, _ controls: NSView...) -> NSStackView {
            let field = NSTextField(labelWithString: label)
            field.textColor = .secondaryLabelColor
            field.widthAnchor.constraint(equalToConstant: 108).isActive = true
            let line = NSStackView(views: [field] + controls)
            line.spacing = 12
            line.alignment = .centerY
            line.heightAnchor.constraint(equalToConstant: 28).isActive = true
            return line
        }
        for slider in [opacitySlider, widthSlider] {
            slider.widthAnchor.constraint(equalToConstant: 204).isActive = true
        }
        for value in [percent, widthValue, size] {
            value.font = .monospacedDigitSystemFont(ofSize: 12, weight: .regular)
            value.widthAnchor.constraint(equalToConstant: 56).isActive = true
        }
        themeControl.widthAnchor.constraint(equalToConstant: 274).isActive = true
        themeControl.controlSize = .small
        func check(_ key: String, _ label: String) -> NSButton {
            let button = NSButton(checkboxWithTitle: label, target: self, action: #selector(preference(_:)))
            button.identifier = .init(key)
            button.state = UserDefaults.standard.bool(forKey: key) ? .on : .off
            return button
        }
        func choice(_ key: String, _ label: String, _ values: [String], _ index: Int? = nil) -> NSView {
            let button = NSPopUpButton(frame: .zero, pullsDown: false)
            button.addItems(withTitles: values)
            let position = index ?? UserDefaults.standard.integer(forKey: key)
            button.selectItem(at: values.indices.contains(position) ? position : 0)
            button.target = self
            button.action = #selector(preference(_:))
            button.identifier = .init(key)
            button.setAccessibilityLabel(label)
            button.widthAnchor.constraint(equalToConstant: 274).isActive = true
            return row(label, button)
        }
        let d = UserDefaults.standard
        let fonts = ["Hack", "系统等宽", "Menlo"]
        groups = [
            NSStackView(views: [
                row("主题", themeControl), row("窗口不透明度", opacitySlider, percent), row("侧栏宽度", widthSlider, widthValue),
                row("路径显示", check("fullPaths", "主目录显示完整路径，不缩写为 ~")),
                row("紧凑标签", check("compactTabs", "隐藏路径副标题")),
                row("窄窗口", check("autoCollapse", "自动收起侧栏"))
            ]),
            NSStackView(views: [
                choice("fontName", "字体", fonts, fonts.firstIndex(of: d.string(forKey: "fontName") ?? "Hack")),
                row("字号", size, fontControl, NSButton(title: "恢复默认", target: self, action: #selector(resetFont))),
                choice("cursorIndex", "光标", ["方块", "竖线", "下划线", "闪烁方块", "闪烁竖线", "闪烁下划线"]),
                choice("lineSpacing", "行距", ["100%", "110%", "120%", "130%", "140%", "150%"], Int((d.double(forKey: "lineSpacing") * 10).rounded()) - 10),
                choice("panePadding", "内边距", ["紧密 · 4", "标准 · 9", "宽松 · 15", "开阔 · 22"], [4,9,15,22].firstIndex(of: d.integer(forKey: "panePadding")) ?? 1),
                choice("scrollbackLines", "回滚行数", SplitPane.historySizes.map { "\($0) 行" }, SplitPane.historySizes.firstIndex(of: d.integer(forKey: "scrollbackLines")) ?? 0)
            ]),
            NSStackView(views: [
                choice("commandKey", "命令面板", ["⌘P", "⇧⌘P", "⌥⌘P"]), row("新标签", inherit),
                row("启动时", check("restoreLayout", "恢复工作区并保留异常退出快照")),
                row("任务提示", check("taskNotifications", "前台任务结束时在窗口内提示")),
                row("关闭保护", check("confirmEveryClose", "关闭空闲终端前也要确认")),
                row("不再询问", check("skipIdleClose", "单个空闲终端"), check("skipLocalOpen", "小型本地项目"))
            ]),
            NSStackView(views: [
                choice("splitDirection", "会话旁的「＋」", ["向右分屏", "向下分屏"]),
                choice("splitDirectory", "新窗格目录", ["沿用当前工作目录", "个人主目录"]),
                choice("splitFocus", "分屏后焦点", ["切换到新窗格", "留在原窗格"]),
                choice("inactiveDim", "非活动窗格", ["标准调暗", "不调暗", "加深调暗"]),
                row("窗格标题", check("showPaneTitles", "显示终端名称和路径"))
            ]),
            NSStackView(views: [
                row("键盘", check("optionAsMeta", "将 Option 键用作 Meta 键")),
                row("文字选择", check("copyOnSelect", "选中后自动复制到剪贴板")),
                row("网页链接", check("doubleClickLinks", "双击网址时打开浏览器")),
                choice("pasteMode", "粘贴确认", ["智能确认（多行、制表符或长文本）", "每次确认", "直接粘贴，不再询问"], SessionPolicy.PasteMode.current(d).rawValue),
                row("文件路径", check("spaceAfterPaths", "插入完整路径后追加一个空格"))
            ]),
            NSStackView(views: [
                row("本地 zsh", check("commandIntegration", "新终端启用命令块、历史与补全")),
                row("智能补全", check("autoSuggest", "输入时自动显示候选")),
                row("内嵌命令块", check("inlineBlocks", "在终端下方显示最近命令")),
                row("退出后保留", check("rememberCommands", "在本机保存最近 200 条命令和目录")),
                row("命令块", NSTextField(labelWithString: "⌘B 查看当前终端的命令和输出")),
                row("历史与收藏", NSTextField(labelWithString: "⌘R 搜索，回车填入，不执行"))
            ])
        ]
        for stack in groups {
            stack.orientation = .vertical
            stack.alignment = .leading
            stack.spacing = stack.arrangedSubviews.count == 6 ? 10 : 18
            stack.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(stack)
            NSLayoutConstraint.activate([stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 22),
                stack.topAnchor.constraint(equalTo: view.topAnchor, constant: 62)])
        }
        selectPage()
    }

    #if DEBUG
    @discardableResult
    func inspectPage(_ index: Int) -> Bool {
        guard groups.indices.contains(index) else { return false }
        pages.selectedSegment = index
        selectPage()
        view.layoutSubtreeIfNeeded()
        let group = groups[index]
        return groups.filter { !$0.isHidden } == [group] && !group.frame.isEmpty &&
            view.bounds.contains(group.frame) && group.frame.minY >= 62 && group.frame.maxY <= pages.frame.minY
    }
    #endif
    @objc private func selectPage() {
        for (index, group) in groups.enumerated() { group.isHidden = pages.selectedSegment != index }
        help.stringValue = hints[pages.selectedSegment]
    }

    @objc private func preference(_ sender: NSControl) {
        guard let key = sender.identifier?.rawValue else { return }
        let defaults = UserDefaults.standard
        if let popup = sender as? NSPopUpButton {
            let n = popup.indexOfSelectedItem
            guard n >= 0 else { return }
            switch key {
            case "fontName": defaults.set(popup.titleOfSelectedItem, forKey: key)
            case "lineSpacing": defaults.set(1 + Double(n) / 10, forKey: key)
            case "panePadding": defaults.set([4,9,15,22][n], forKey: key)
            case "scrollbackLines": defaults.set(SplitPane.historySizes[n], forKey: key)
            default: defaults.set(n, forKey: key)
            }
        } else if sender === widthSlider {
            defaults.set(widthSlider.doubleValue.rounded(), forKey: key)
            refresh()
        } else if let button = sender as? NSButton {
            defaults.set(button.state == .on, forKey: key)
            if button.state == .on && (key == "confirmEveryClose" || key == "skipIdleClose") {
                let other = key == "confirmEveryClose" ? "skipIdleClose" : "confirmEveryClose"
                defaults.set(false, forKey: other)
                for case let row as NSStackView in groups[2].arrangedSubviews {
                    for case let sibling as NSButton in row.arrangedSubviews where sibling.identifier?.rawValue == other { sibling.state = .off }
                }
            }
        }
        onPreference?(key)
    }

    @objc private func resetFont() { fontControl.doubleValue = 13; change(fontControl) }
    @objc private func change(_ sender: NSControl) {
        if sender === themeControl, themes.indices.contains(themeControl.selectedSegment) { onTheme?(themes[themeControl.selectedSegment]) }
        if sender === fontControl { onFont?(fontControl.doubleValue) }
        if sender === opacitySlider { onOpacity?(opacitySlider.doubleValue) }
        if sender === inherit { onInherit?(inherit.state == .on) }
        refresh()
    }
    private func refresh() {
        percent.stringValue = "\(Int((opacitySlider.doubleValue * 100).rounded()))%"
        widthValue.stringValue = "\(Int(widthSlider.doubleValue.rounded())) 点"
        size.stringValue = "\(fontControl.integerValue) 磅"
    }
}
