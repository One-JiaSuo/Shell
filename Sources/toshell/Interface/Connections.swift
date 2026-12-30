import Cocoa

/// 使用系统 OpenSSH 主机别名和认证机制。应用只保存连接名称和地址，不接收口令或密钥。
struct Connection: Codable, Equatable {
    let name: String
    let address: String
    let port: Int?

    var valid: Bool {
        guard !name.isEmpty, name.count <= 48, address.count <= 255,
              (1...65535).contains(port ?? 22) else { return false }
        let parts = address.split(separator: "@", omittingEmptySubsequences: false)
        return parts.count <= 2 && parts.allSatisfy { part in
            !part.isEmpty && !part.hasPrefix("-") && part.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "-_.".contains($0)) }
        }
    }
    func arguments(sftp: Bool) -> [String]? {
        guard valid else { return nil }
        let options = port.map { [sftp ? "-P" : "-p", String($0)] } ?? []
        return options + [address]
    }
}

extension App {
    var connections: [Connection] {
        guard let data = UserDefaults.standard.data(forKey: "connections.v1"),
              let hosts = try? JSONDecoder().decode([Connection].self, from: data) else { return [] }
        return hosts.filter(\.valid)
    }
    private func storeConnections(_ hosts: [Connection]) {
        if let data = try? JSONEncoder().encode(hosts) {
            UserDefaults.standard.set(data, forKey: "connections.v1")
            buildMenu()
        }
    }

    @objc func editConnection(_ sender: NSMenuItem) {
        let current = sender.representedObject as? Connection
        let alert = NSAlert()
        alert.messageText = current == nil ? "添加服务器" : "编辑服务器"
        alert.informativeText = "使用系统 SSH 配置。可填已配置的别名，或 用户名@主机。端口留空时沿用 SSH 配置。不在这里填写密码。"
        let form = NSView(frame: NSRect(x: 0, y: 0, width: 330, height: 100))
        func input(_ label: String, _ value: String, _ y: CGFloat) -> NSTextField {
            let field = NSTextField(string: value)
            field.placeholderString = label
            field.setAccessibilityLabel(label)
            field.frame = NSRect(x: 0, y: y, width: 330, height: 26)
            form.addSubview(field)
            return field
        }
        let name = input("名称", current?.name ?? "", 70)
        let address = input("别名、主机名或 用户名@主机", current?.address ?? "", 36)
        let port = input("端口（可选）", current?.port.map(String.init) ?? "", 2)
        name.nextKeyView = address
        address.nextKeyView = port
        alert.accessoryView = form
        alert.window.initialFirstResponder = name
        alert.addButton(withTitle: "保存")
        alert.addButton(withTitle: "取消")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        let raw = port.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let item = Connection(name: name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines),
                              address: address.stringValue.trimmingCharacters(in: .whitespacesAndNewlines),
                              port: raw.isEmpty ? nil : (Int(raw) ?? 0))
        let remaining = connections.filter { $0 != current }
        guard item.valid, !remaining.contains(where: { $0.name == item.name }) else {
            root.toast("请检查服务器名称是否重复、地址格式和端口范围")
            return
        }
        storeConnections([item] + remaining)
    }

    @objc func removeConnection(_ sender: NSMenuItem) {
        guard let item = sender.representedObject as? Connection else { return }
        let alert = NSAlert()
        alert.messageText = "从本机移除「\(item.name)」？"
        alert.informativeText = "不修改系统配置，不影响已连接的会话。"
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "移除").hasDestructiveAction = true
        if alert.runModal() == .alertSecondButtonReturn { storeConnections(connections.filter { $0 != item }) }
    }

    @objc func connectHost(_ sender: NSMenuItem) {
        let sftp = sender.tag == 1
        guard let item = sender.representedObject as? Connection, connections.contains(item),
              let args = item.arguments(sftp: sftp) else { return }
        let tool = sftp ? "sftp" : "ssh"
        let alert = NSAlert()
        alert.messageText = "通过 \(tool.uppercased()) 连接「\(item.name)」？"
        alert.informativeText = item.address + (item.port.map { " · 端口 \($0)" } ?? "") + "\n使用系统客户端和本机 SSH 配置。请核对目标主机，首次连接时确认主机指纹。"
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "连接")
        guard alert.runModal() == .alertSecondButtonReturn else { return }
        let tab = makeNewTab(startingDirectory: nil, remote: ("/usr/bin/" + tool, args))
        tab.rename(to: tool.uppercased() + " · " + item.name)
    }
}
