package main

import (
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"
	"unsafe"

	"github.com/UserExistsError/conpty"
	"golang.org/x/sys/windows"
)

// 读写管道、伪控制台和进程句柄各有唯一的关闭方。结束控制台时不能同时关闭仍在读的句柄。
type console struct {
	input, output *os.File
	process       windows.Handle
	mu            sync.Mutex
	handle        windows.Handle
}

func childEnvironment(pauseFile string) ([]uint16, error) {
	vars := []string{"TERM=xterm-256color", "COLORTERM=truecolor"}
	if pauseFile != "" {
		vars = append(vars, "TOSHELL_PAUSE_PATH="+pauseFile)
	}
	for _, v := range os.Environ() {
		key, _, _ := strings.Cut(v, "=")
		switch strings.ToUpper(key) {
		case "TERM", "COLORTERM", "TOSHELL_PAUSE_PATH":
			continue
		}
		vars = append(vars, v)
	}
	sort.Slice(vars, func(i, j int) bool { return strings.ToUpper(vars[i]) < strings.ToUpper(vars[j]) })
	result := make([]uint16, 0, 4096)
	for _, v := range vars {
		u, e := windows.UTF16FromString(v)
		if e != nil {
			return nil, e
		}
		result = append(result, u...)
	}
	return append(result, 0), nil
}
func consolePipe() (*os.File, *os.File, error) {
	// ConPTY 使用同步管道；端点不应由并行启动的其他子进程继承。
	var r, w windows.Handle
	if err := windows.CreatePipe(&r, &w, nil, 0); err != nil {
		return nil, nil, err
	}
	return os.NewFile(uintptr(r), "console-read"), os.NewFile(uintptr(w), "console-write"), nil
}
func startConsole(exe string, args []string, r Request, pauseFile string) (*console, error) {
	if !conpty.IsConPtyAvailable() {
		return nil, conpty.ErrConPtyUnsupported
	}
	app, e := windows.UTF16PtrFromString(exe)
	if e != nil {
		return nil, e
	}
	cmd, e := windows.UTF16PtrFromString(windows.ComposeCommandLine(append([]string{exe}, args...)))
	if e != nil {
		return nil, e
	}
	dir, e := windows.UTF16PtrFromString(r.Dir)
	if e != nil {
		return nil, e
	}
	env, e := childEnvironment(pauseFile)
	if e != nil {
		return nil, e
	}
	attrs, e := windows.NewProcThreadAttributeList(1)
	if e != nil {
		return nil, e
	}
	defer attrs.Delete()
	inRead, inWrite, e := consolePipe()
	if e != nil {
		return nil, e
	}
	defer inRead.Close()
	outRead, outWrite, e := consolePipe()
	if e != nil {
		inWrite.Close()
		return nil, e
	}
	defer outWrite.Close()
	c := &console{input: inWrite, output: outRead}
	defer func() {
		if c.process == 0 {
			outRead.Close()
			inWrite.Close()
			c.closeConsole()
		}
	}()
	size := windows.Coord{X: int16(r.Cols), Y: int16(r.Rows)}
	e = windows.CreatePseudoConsole(size, windows.Handle(inRead.Fd()), windows.Handle(outWrite.Fd()), 0, &c.handle)
	if e != nil {
		return nil, e
	}
	// 此属性要求传递 HPCON 的值本身，而非指向 HPCON 的指针。
	h := *(*unsafe.Pointer)(unsafe.Pointer(&c.handle))
	if e = attrs.Update(windows.PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, h, unsafe.Sizeof(c.handle)); e != nil {
		return nil, e
	}
	si := windows.StartupInfoEx{ProcThreadAttributeList: attrs.List()}
	si.Cb = uint32(unsafe.Sizeof(si))
	var pi windows.ProcessInformation
	flags := uint32(windows.EXTENDED_STARTUPINFO_PRESENT | windows.CREATE_UNICODE_ENVIRONMENT)
	if e = windows.CreateProcess(app, cmd, nil, nil, false, flags, &env[0], dir, &si.StartupInfo, &pi); e != nil {
		return nil, e
	}
	windows.CloseHandle(pi.Thread)
	c.process = pi.Process
	return c, nil
}
func (c *console) resize(cols, rows int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.handle != 0 {
		windows.ResizePseudoConsole(c.handle, windows.Coord{X: int16(cols), Y: int16(rows)})
	}
}
func (c *console) closeConsole() {
	c.mu.Lock()
	h := c.handle
	c.handle = 0
	c.mu.Unlock()
	if h != 0 {
		windows.ClosePseudoConsole(h)
	}
}
func (c *console) wait() (uint32, error) {
	defer windows.CloseHandle(c.process)
	status, e := windows.WaitForSingleObject(c.process, windows.INFINITE)
	if e != nil {
		return 0, e
	}
	if status != windows.WAIT_OBJECT_0 {
		return 0, fmt.Errorf("进程等待结果异常：%d", status)
	}
	var code uint32
	e = windows.GetExitCodeProcess(c.process, &code)
	return code, e
}
