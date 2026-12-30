import Cocoa
import SwiftTerm
import TerminalCore

final class PTYLinkBridge: LocalProcessDelegate, @unchecked Sendable {
    private weak var view: LinkTerminalView?
    private let queue: DispatchQueue
    private let decorator = URLDecorator()
    private let stream: ShellStream?
    private var flushTask: DispatchWorkItem?
    private let sizeLock = NSLock()
    private var size = winsize(ws_row: 24, ws_col: 80, ws_xpixel: 0, ws_ypixel: 0)

    init(view: LinkTerminalView, queue: DispatchQueue, channel: String?) {
        self.view = view
        self.queue = queue
        stream = channel.map { id in
            ShellStream(channel: id) { [weak view] event, generation in
                DispatchQueue.main.async { [weak view] in view?.receive(event, generation: generation) }
            }
        }
    }

    func setRecordingPaused(_ paused: Bool, generation: UInt64) {
        stream?.setRecordingPaused(paused, generation: generation)
    }

#if DEBUG
    var pendingOutputBytes: Int { stream?.pendingOutputBytes ?? 0 }
#endif

    func updateSize(_ value: winsize) {
        sizeLock.lock()
        size = value
        sizeLock.unlock()
    }

    func getWindowSize() -> winsize {
        sizeLock.lock()
        defer { sizeLock.unlock() }
        return size
    }

    func dataReceived(slice: ArraySlice<UInt8>) {
        if let stream { deliver(decorator.scan(stream.scan(slice)[...])) }
        else { deliver(decorator.scan(slice)) }
        if decorator.hasPendingText { scheduleFlush() }
    }

    private func deliver(_ bytes: [UInt8]) {
        guard !bytes.isEmpty else { return }
        view?.feed(byteArray: bytes[...])
    }

    private func scheduleFlush() {
        guard flushTask == nil else { return }
        let task = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.flushTask = nil
            self.deliver(self.decorator.flush())
        }
        flushTask = task
        queue.asyncAfter(deadline: .now() + .milliseconds(24), execute: task)
    }

    func processTerminated(_ source: LocalProcess, exitCode: Int32?) {
        flushTask?.cancel()
        flushTask = nil
        deliver(decorator.flush())
        Task { @MainActor [weak view] in
            view?.onTerminated?(exitCode)
        }
    }
}
