package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"embed"
	"encoding/base64"
	"fmt"
	"github.com/Microsoft/go-winio"
	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	win "github.com/wailsapp/wails/v2/pkg/options/windows"
	rt "github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/sys/windows"
	"io/fs"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"
)

//go:embed ui
var assets embed.FS

//go:embed prompt.ps1
var script string

type session struct {
	*stream
	p              *console
	listenerClosed bool
	writes         sync.Mutex
	mu             sync.Mutex
	listener       net.Listener
	conn           net.Conn
}
type Host struct {
	ctx            context.Context
	dir, pauseFile string
	mu             sync.Mutex
	sessions       map[string]*session
	pending        map[string]bool
	workers        sync.WaitGroup
	bus            *broker
	pauseMu        sync.Mutex
	quitting       atomic.Bool
	checking       atomic.Bool
	opacity        opacityState
	skipRestore    bool
}

func (s *session) run() {
	var readers sync.WaitGroup
	readers.Add(1)
	go func() { defer readers.Done(); defer s.p.output.Close(); s.read(s.p.output) }()
	if s.listener != nil {
		readers.Add(1)
		go func() { defer readers.Done(); s.observe() }()
	}
	type result struct {
		code uint32
		err  error
	}
	waited := make(chan result, 1)
	go func() { code, err := s.p.wait(); waited <- result{code, err} }()
	var exit result
	stopped := false
	select {
	case exit = <-waited:
	case <-s.done:
		stopped = true
	}
	s.p.closeConsole()
	s.p.input.Close()
	if s.listener != nil {
		s.listener.Close()
		s.mu.Lock()
		c := s.conn
		s.listenerClosed = true
		s.mu.Unlock()
		if c != nil {
			c.Close()
		}
	}
	readers.Wait()
	if stopped {
		<-waited
		return
	}
	if exit.err != nil {
		s.enqueue("exit", "-1")
		return
	}
	s.enqueue("exit", strconv.FormatUint(uint64(exit.code), 10))
}
func (s *session) observe() {
	c, e := s.listener.Accept()
	if e != nil {
		return
	}
	s.mu.Lock()
	if s.listenerClosed {
		s.mu.Unlock()
		c.Close()
		return
	}
	select {
	case <-s.done:
		s.mu.Unlock()
		c.Close()
		return
	default:
	}
	s.conn = c
	s.mu.Unlock()
	defer c.Close()
	scanner := bufio.NewScanner(c)
	for scanner.Scan() {
		k, v, ok := strings.Cut(scanner.Text(), ":")
		if !ok {
			continue
		}
		b, e := base64.StdEncoding.DecodeString(v)
		if e != nil {
			continue
		}
		switch k {
		case "start":
			s.enqueue(k, string(b))
		case "cwd":
			if filepath.IsAbs(string(b)) {
				s.enqueue(k, string(b))
			}
		case "busy", "end":
			s.enqueue(k, string(b))
		}
	}
}
func (a *Host) session(id string) *session { a.mu.Lock(); defer a.mu.Unlock(); return a.sessions[id] }
func (a *Host) Start(r Request) (string, error) {
	if !idPattern.MatchString(r.ID) || !validSize(r.Cols, r.Rows) {
		return "", fmt.Errorf("无效的窗格尺寸或编号")
	}
	system, e := windows.GetSystemDirectory()
	if e != nil {
		return "", e
	}
	r.Dir, e = launchDirectory(r.Dir)
	if e != nil {
		return "", e
	}
	s := &session{stream: a.bus.open(r.ID)}
	pauseFile := ""
	args := []string{}
	var exe string
	switch r.Shell {
	case "cmd":
		exe = filepath.Join(system, "cmd.exe")
		args = []string{"/D"}
	case "ssh", "sftp":
		exe = filepath.Join(system, "OpenSSH", r.Shell+".exe")
		args, e = remoteArgs(r)
		if e != nil {
			return "", e
		}
		if _, e = os.Stat(exe); e != nil {
			return "", fmt.Errorf("请在 Windows 可选功能中安装 OpenSSH 客户端")
		}
	case "powershell", "pwsh":
		exe = filepath.Join(system, "WindowsPowerShell", "v1.0", "powershell.exe")
		if r.Shell == "pwsh" {
			exe = filepath.Join(os.Getenv("ProgramFiles"), "PowerShell", "7", "pwsh.exe")
			if _, e = os.Stat(exe); e != nil {
				return "", fmt.Errorf("没有在标准位置找到 PowerShell 7，请改用系统 PowerShell")
			}
		}
		args = []string{"-NoLogo"}
		if r.Integration {
			name := "toshell-" + rand.Text()
			user, e := windows.GetCurrentProcessToken().GetTokenUser()
			if e != nil {
				return "", e
			}
			s.listener, e = winio.ListenPipe("\\\\.\\pipe\\"+name, &winio.PipeConfig{SecurityDescriptor: "D:P(A;;GA;;;" + user.User.Sid.String() + ")", InputBufferSize: 65536})
			if e != nil {
				return "", e
			}
			pauseFile = a.pauseFile
			args = append(args, "-NoExit", "-Command", strings.NewReplacer("__PIPE_NAME__", name, "__PANE_ID__", r.ID).Replace(script))
		}
	default:
		return "", fmt.Errorf("不支持该终端类型")
	}
	a.mu.Lock()
	if len(a.sessions)+len(a.pending) >= 64 || a.sessions[r.ID] != nil || a.pending[r.ID] || a.quitting.Load() {
		a.mu.Unlock()
		if s.listener != nil {
			s.listener.Close()
		}
		return "", fmt.Errorf("最多开启 64 个窗格或此窗格已存在")
	}
	a.pending[r.ID] = true
	a.workers.Add(1)
	a.mu.Unlock()
	s.p, e = startConsole(exe, args, r, pauseFile)
	a.mu.Lock()
	delete(a.pending, r.ID)
	if e == nil {
		if a.quitting.Load() {
			s.cancel()
		} else {
			a.sessions[r.ID] = s
		}
	}
	a.mu.Unlock()
	if e != nil {
		a.workers.Done()
		if s.listener != nil {
			s.listener.Close()
		}
		return "", fmt.Errorf("无法创建系统终端，请确认系统支持 ConPTY：%w", e)
	}
	go func() { defer a.workers.Done(); s.run(); os.Remove(a.pauseFile + "." + s.id) }()
	return r.Dir, nil
}
func (a *Host) Pull() []packet {
	a.bus.wait()
	a.mu.Lock()
	list := make([]*stream, 0, len(a.sessions))
	for _, s := range a.sessions {
		list = append(list, s.stream)
	}
	a.mu.Unlock()
	sort.Slice(list, func(i, j int) bool { return list[i].id < list[j].id })
	return a.bus.pull(list)
}
func (a *Host) Write(id, txt string) error {
	s := a.session(id)
	if s == nil {
		return fmt.Errorf("窗格已关闭")
	}
	if len(txt) > 1<<20 {
		return fmt.Errorf("输入超过 1 MiB")
	}
	s.writes.Lock()
	defer s.writes.Unlock()
	b := []byte(txt)
	for len(b) > 0 {
		select {
		case <-s.done:
			return fmt.Errorf("窗格已关闭")
		default:
		}
		n, e := s.p.input.Write(b)
		if e != nil {
			return e
		}
		if n == 0 {
			return fmt.Errorf("无法发送")
		}
		b = b[n:]
	}
	return nil
}
func (a *Host) Resize(id string, cols, rows int) {
	s := a.session(id)
	if s != nil && validSize(cols, rows) {
		s.p.resize(cols, rows)
	}
}
func (a *Host) Close(id string) {
	a.mu.Lock()
	s := a.sessions[id]
	delete(a.sessions, id)
	a.mu.Unlock()
	if s != nil {
		s.cancel()
	}
}
func (a *Host) shutdown(_ context.Context) {
	a.quitting.Store(true)
	a.bus.notify()
	a.mu.Lock()
	for _, s := range a.sessions {
		s.cancel()
	}
	a.mu.Unlock()
	finished := make(chan struct{})
	go func() { a.workers.Wait(); close(finished) }()
	select {
	case <-finished:
	case <-time.After(4 * time.Second):
		return
	}
	os.Remove(a.pauseFile)
}
func (a *Host) Exit() { a.quitting.Store(true); rt.Quit(a.ctx) }
func (a *Host) Pause(b bool, dirty []string) error {
	a.pauseMu.Lock()
	defer a.pauseMu.Unlock()
	if b {
		if e := os.Mkdir(a.pauseFile, 0700); e != nil && !os.IsExist(e) {
			return e
		}
	} else {
		for _, id := range dirty {
			if !idPattern.MatchString(id) || a.session(id) == nil {
				continue
			}
			if e := os.Mkdir(a.pauseFile+"."+id, 0700); e != nil && !os.IsExist(e) {
				return e
			}
		}
		if e := os.Remove(a.pauseFile); e != nil && !os.IsNotExist(e) {
			return e
		}
	}
	a.bus.setPaused(b)
	return nil
}
func (a *Host) Candidates(kind, dir, part string) []string { return localChoices(kind, dir, part) }
func (a *Host) Home() (string, error)                      { return os.UserHomeDir() }
func (a *Host) ChooseDir() (string, error) {
	return rt.OpenDirectoryDialog(a.ctx, rt.OpenDialogOptions{Title: "选择新终端的工作目录"})
}
func (a *Host) ShowFolder(dir string) error {
	if !filepath.IsAbs(dir) || len(filepath.VolumeName(dir)) != 2 {
		return fmt.Errorf("只能在资源管理器中打开本地磁盘目录")
	}
	folder, e := launchDirectory(dir)
	if e != nil {
		return e
	}
	path, e := windows.UTF16PtrFromString(folder)
	if e != nil {
		return e
	}
	verb, _ := windows.UTF16PtrFromString("explore")
	return windows.ShellExecute(windows.Handle(mainHandle()), verb, path, nil, nil, windows.SW_SHOWNORMAL)
}
func (a *Host) Link(addr string) {
	u, e := url.Parse(addr)
	if e == nil && u.Hostname() != "" && (u.Scheme == "http" || u.Scheme == "https") {
		rt.BrowserOpenURL(a.ctx, u.String())
	}
}
func (a *Host) Save(txt string) error { return writeJSON(filepath.Join(a.dir, "state.json"), txt) }
func (a *Host) Load() (string, error) {
	b, e := limited(filepath.Join(a.dir, "state.json"), 8<<20)
	if os.IsNotExist(e) {
		return "{}", nil
	}
	return string(b), e
}
func (a *Host) Export(txt string) error {
	p, e := rt.SaveFileDialog(a.ctx, rt.SaveDialogOptions{Title: "导出偏好设置", DefaultFilename: "toshell-windows.json", Filters: []rt.FileFilter{{DisplayName: "JSON 文件", Pattern: "*.json"}}})
	if p == "" || e != nil {
		return e
	}
	if !strings.EqualFold(filepath.Ext(p), ".json") {
		p += ".json"
	}
	return writeJSON(p, txt)
}
func (a *Host) Import() (string, error) {
	p, e := rt.OpenFileDialog(a.ctx, rt.OpenDialogOptions{Title: "导入偏好设置", Filters: []rt.FileFilter{{DisplayName: "JSON 文件", Pattern: "*.json"}}})
	if e != nil || p == "" {
		return "", e
	}
	b, e := limited(p, 32768)
	return string(b), e
}

type Clip struct {
	Files []string
	Text  string
}

var userDLL = windows.NewLazySystemDLL("user32.dll")
var queryFile = windows.NewLazySystemDLL("shell32.dll").NewProc("DragQueryFileW")
var clipSequence = userDLL.NewProc("GetClipboardSequenceNumber")

const (
	clipText  = 13 // CF_UNICODETEXT
	clipFiles = 15 // CF_HDROP
)

var (
	clipKernel = windows.NewLazySystemDLL("kernel32.dll")
	clipAlloc  = clipKernel.NewProc("GlobalAlloc")
	clipFree   = clipKernel.NewProc("GlobalFree")
	clipSize   = clipKernel.NewProc("GlobalSize")
	clipLock   = clipKernel.NewProc("GlobalLock")
	clipUnlock = clipKernel.NewProc("GlobalUnlock")
	clipMove   = clipKernel.NewProc("RtlMoveMemory")
	clipOpen   = userDLL.NewProc("OpenClipboard")
	clipClose  = userDLL.NewProc("CloseClipboard")
	clipHas    = userDLL.NewProc("IsClipboardFormatAvailable")
	clipGet    = userDLL.NewProc("GetClipboardData")
	clipSet    = userDLL.NewProc("SetClipboardData")
	clipEmpty  = userDLL.NewProc("EmptyClipboard")
)

// 调用者须在同一系统线程上打开和关闭剪贴板。
func openClip(owner uintptr) error {
	for i := 0; i < 20; i++ {
		if ok, _, _ := clipOpen.Call(owner); ok != 0 {
			return nil
		}
		time.Sleep(10 * time.Millisecond)
	}
	return fmt.Errorf("剪贴板被占用，请重试")
}

func transferClipText(h uintptr, text []uint16, toClipboard bool) error {
	ptr, _, _ := clipLock.Call(h)
	if ptr == 0 {
		return fmt.Errorf("无法访问剪贴板文本")
	}
	n := uintptr(len(text)) * 2
	if toClipboard {
		clipMove.Call(ptr, uintptr(unsafe.Pointer(&text[0])), n)
	} else {
		clipMove.Call(uintptr(unsafe.Pointer(&text[0])), ptr, n)
	}
	// 最后一次成功解锁也返回 0；只有非零错误码才表示失败。
	if ok, _, err := clipUnlock.Call(h); ok == 0 && err != nil && err != windows.ERROR_SUCCESS {
		return fmt.Errorf("释放剪贴板文本失败：%w", err)
	}
	return nil
}

func (a *Host) Copy(value string) error {
	data, err := windows.UTF16FromString(value)
	if err != nil {
		return fmt.Errorf("不能复制包含空字符的文本")
	}
	owner := mainHandle()
	if owner == 0 {
		return fmt.Errorf("未找到当前终端窗口")
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	h, _, _ := clipAlloc.Call(0x0002, uintptr(len(data))*2) // GMEM_MOVEABLE
	if h == 0 {
		return fmt.Errorf("无法分配剪贴板内存")
	}
	defer func() {
		if h != 0 {
			clipFree.Call(h)
		}
	}()
	if err = transferClipText(h, data, true); err != nil {
		return err
	}
	// 写入时必须传入应用窗口；空窗口句柄可能导致 EmptyClipboard 后无法设置数据。
	if err = openClip(owner); err != nil {
		return err
	}
	defer clipClose.Call()
	if ok, _, _ := clipEmpty.Call(); ok == 0 {
		return fmt.Errorf("无法更新剪贴板")
	}
	if ok, _, _ := clipSet.Call(clipText, h); ok == 0 {
		return fmt.Errorf("Windows 未能写入剪贴板")
	}
	h = 0 // 成功后内存由系统接管。
	return nil
}

func (a *Host) Clipboard() (Clip, error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	var out Clip
	before, _, _ := clipSequence.Call()
	if err := openClip(0); err != nil {
		return out, err
	}
	defer clipClose.Call()
	if now, _, _ := clipSequence.Call(); before != 0 && before != now {
		return Clip{}, fmt.Errorf("剪贴板内容已更改，请重新粘贴")
	}
	if available, _, _ := clipHas.Call(clipFiles); available == 0 {
		if ok, _, _ := clipHas.Call(clipText); ok == 0 {
			return out, fmt.Errorf("剪贴板中没有文本或文件")
		}
		h, _, _ := clipGet.Call(clipText)
		if h == 0 {
			return out, fmt.Errorf("无法读取剪贴板文本")
		}
		bytes, _, _ := clipSize.Call(h)
		if bytes < 2 {
			return out, fmt.Errorf("剪贴板文本为空")
		}
		// 与终端单次写入上限对齐，多读一个结束符，不把超长文本截断发送。
		buf := make([]uint16, min(bytes/2, (1<<20)+1))
		if err := transferClipText(h, buf, false); err != nil {
			return out, err
		}
		for i, c := range buf {
			if c == 0 {
				out.Text = windows.UTF16ToString(buf[:i])
				return out, nil
			}
		}
		return out, fmt.Errorf("剪贴板文本过长或不完整，请分段粘贴")
	}
	h, _, _ := clipGet.Call(clipFiles)
	if h == 0 {
		return out, fmt.Errorf("读取文件列表失败")
	}
	count, _, _ := queryFile.Call(h, 0xffffffff, 0, 0)
	if count < 1 || count > 512 {
		return out, fmt.Errorf("文件数量超限")
	}
	for i := uintptr(0); i < count; i++ {
		n, _, _ := queryFile.Call(h, i, 0, 0)
		if n < 1 || n > 32767 {
			return Clip{}, fmt.Errorf("文件名无效")
		}
		b := make([]uint16, n+1)
		size, _, _ := queryFile.Call(h, i, uintptr(unsafe.Pointer(&b[0])), n+1)
		if size != n {
			return Clip{}, fmt.Errorf("无法读取完整路径")
		}
		out.Files = append(out.Files, windows.UTF16ToString(b))
	}
	return out, nil
}
func main() {
	skip := shiftAtLaunch()
	cfg, err := os.UserConfigDir()
	if err != nil {
		panic(err)
	}
	dir := filepath.Join(cfg, "toshell")
	if err = os.MkdirAll(dir, 0700); err != nil {
		panic(err)
	}
	a := &Host{dir: dir, pauseFile: filepath.Join(os.TempDir(), "toshell-pause-"+rand.Text()), sessions: map[string]*session{}, pending: map[string]bool{}, bus: newBroker(), skipRestore: skip}
	files, _ := fs.Sub(assets, "ui")
	m := win.DefaultMessages()
	m.DownloadPage = "需要 Microsoft Edge WebView2 运行时。点击确定打开微软安装页面。最低版本："
	m.Webview2NotInstalled = "缺少 WebView2 运行时"
	err = wails.Run(&options.App{Title: "toshell", Width: 1180, Height: 770, MinWidth: 780, MinHeight: 450, Frameless: true, BackgroundColour: options.NewRGB(16, 20, 29),
		AssetServer: &assetserver.Options{Assets: files}, Bind: []interface{}{a}, OnStartup: func(ctx context.Context) { a.ctx = ctx }, OnShutdown: a.shutdown,
		OnBeforeClose: func(ctx context.Context) bool {
			if a.quitting.Load() {
				return false
			}
			a.mu.Lock()
			started := len(a.sessions)+len(a.pending) > 0
			a.mu.Unlock()
			if started {
				rt.EventsEmit(ctx, "request-close")
			}
			return started
		},
		DragAndDrop: &options.DragAndDrop{EnableFileDrop: true},
		SingleInstanceLock: &options.SingleInstanceLock{UniqueId: "c41edc0b-d8ff-41da-9045-99d8ce8586b7", OnSecondInstanceLaunch: func(_ options.SecondInstanceData) {
			if a.ctx != nil {
				rt.WindowUnminimise(a.ctx)
				rt.WindowShow(a.ctx)
			}
		}},
		Windows: &win.Options{WebviewUserDataPath: filepath.Join(dir, "WebView2"), Messages: m, WindowClassName: windowClass}})
	if err != nil {
		panic(err)
	}
}
