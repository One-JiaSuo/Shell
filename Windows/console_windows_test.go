package main

import (
	"encoding/base64"
	"golang.org/x/sys/windows"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 仅在 Windows 上执行，启动测试自有的 CMD，不向已有终端写入任何内容。
func TestWindowsConPTY(t *testing.T) {
	system, e := windows.GetSystemDirectory()
	if e != nil {
		t.Fatal(e)
	}
	c, e := startConsole(filepath.Join(system, "cmd.exe"), []string{"/D", "/Q", "/K"}, Request{Dir: t.TempDir(), Cols: 100, Rows: 30}, "")
	if e != nil {
		t.Fatal(e)
	}
	bus := newBroker()
	s := &session{stream: bus.open("isolated"), p: c}
	defer s.cancel()
	go s.run()
	c.resize(92, 26)
	if _, e = c.input.WriteString("echo TOSHELL_&echo END_TEST\r\nexit /b 17\r\n"); e != nil {
		t.Fatal(e)
	}
	var output strings.Builder
	until := time.Now().Add(12 * time.Second)
	for time.Now().Before(until) {
		bus.wait()
		for _, p := range bus.pull([]*stream{s.stream}) {
			if p.Kind == "exit" {
				if p.Text != "17" || !strings.Contains(output.String(), "END_TEST") {
					t.Fatal("退出码或输出不符", p.Text, output.String())
				}
				return
			}
			b, e := base64.StdEncoding.DecodeString(p.Text)
			if e != nil {
				t.Fatal(e)
			}
			output.Write(b)
		}
	}
	t.Fatal("未收到进程退出事件")
}
func TestWindowsTerminalCheck(t *testing.T) {
	a := &Host{}
	result, e := a.CheckTerminal()
	if e != nil || result.Result != "ok" {
		t.Fatalf("系统 PowerShell 自检未通过：%+v %v", result, e)
	}
	if len(a.sessions) != 0 || a.checking.Load() {
		t.Fatal("自检影响工作区或仍处于运行状态")
	}
}
