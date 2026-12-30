package main

import (
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/windows"
)

type TerminalCheck struct {
	Result      string
	PowerShell7 bool
	SSH         bool
	SFTP        bool
}

func installed(path string) bool {
	st, e := os.Stat(path)
	return e == nil && st.Mode().IsRegular()
}

// 用户手动发起。只运行固定的、无配置的本机测试，不借用工作区或连接远程服务器。
func (a *Host) CheckTerminal() (TerminalCheck, error) {
	if !a.checking.CompareAndSwap(false, true) {
		return TerminalCheck{}, fmt.Errorf("本机自检正在运行")
	}
	a.mu.Lock()
	if a.quitting.Load() {
		a.mu.Unlock()
		a.checking.Store(false)
		return TerminalCheck{}, fmt.Errorf("应用正在退出")
	}
	a.workers.Add(1)
	a.mu.Unlock()
	defer a.workers.Done()
	defer a.checking.Store(false)
	system, e := windows.GetSystemDirectory()
	if e != nil {
		return TerminalCheck{}, fmt.Errorf("无法定位系统目录")
	}
	res := TerminalCheck{PowerShell7: installed(filepath.Join(os.Getenv("ProgramFiles"), "PowerShell", "7", "pwsh.exe")), SSH: installed(filepath.Join(system, "OpenSSH", "ssh.exe")), SFTP: installed(filepath.Join(system, "OpenSSH", "sftp.exe"))}
	exe := filepath.Join(system, "WindowsPowerShell", "v1.0", "powershell.exe")
	if !installed(exe) {
		res.Result = "missing"
		return res, nil
	}
	// 独立管道，输入与期望输出不同；仅有终端回显不能判为通过。
	const check = "if ([Console]::ReadLine() -ceq 'toshell-ping') { [Console]::WriteLine('TOSHELL_CHECK_OK'); exit 17 }; exit 19"
	args := []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-Command", check}
	c, e := startConsole(exe, args, Request{Dir: system, Cols: 100, Rows: 30}, "")
	if e != nil {
		res.Result = "launch"
		return res, nil
	}
	s := &session{stream: newBroker().open("check"), p: c}
	defer s.cancel()
	finished := make(chan struct{})
	go func() { s.run(); close(finished) }()
	write := make(chan error, 1)
	go func() { _, e := c.input.WriteString("toshell-ping\r"); write <- e }()
	timer := time.NewTimer(10 * time.Second)
	defer timer.Stop()
	tick := time.NewTicker(150 * time.Millisecond)
	defer tick.Stop()
	var tail string
	matched := false
	for {
		select {
		case <-timer.C:
			res.Result = "timeout"
			return res, nil
		case <-tick.C:
			if a.quitting.Load() {
				res.Result = "cancelled"
				return res, nil
			}
		case e := <-write:
			if e != nil {
				res.Result = "write"
				return res, nil
			}
		case p := <-s.out:
			switch p.Kind {
			case "data":
				raw, err := base64.StdEncoding.DecodeString(p.Text)
				if err != nil {
					continue
				}
				tail += string(raw)
				if strings.Contains(tail, "TOSHELL_CHECK_OK") {
					matched = true
				}
				if len(tail) > 32 {
					tail = tail[len(tail)-32:]
				}
			case "exit":
				<-finished
				res.Result = "reply"
				if p.Text == "17" && matched {
					res.Result = "ok"
				}
				return res, nil
			}
		}
	}
}
