package main

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestShellArgs(t *testing.T) {
	for _, s := range []string{"ssh", "sftp"} {
		f := "-p"
		if s == "sftp" {
			f = "-P"
		}
		v, err := remoteArgs(Request{Shell: s, Host: "dev@demo.invalid", Port: 2200})
		if err != nil || !reflect.DeepEqual(v, []string{f, "2200", "dev@demo.invalid"}) {
			t.Fatal(v, err)
		}
	}
	for _, h := range []string{"-bad", "x y", "name&invalid", ""} {
		if _, e := remoteArgs(Request{Shell: "ssh", Host: h}); e == nil {
			t.Fatal(h)
		}
	}
}
func TestProject(t *testing.T) {
	d := t.TempDir()
	p := filepath.Join(d, "package.json")
	if e := os.WriteFile(p, []byte("{\"scripts\":{\"build:app\":\"text\",\"--help\":\"skip\",\"a;b\":\"skip\"}}"), 0600); e != nil {
		t.Fatal(e)
	}
	sub := filepath.Join(d, "src")
	os.Mkdir(sub, 0700)
	got := localChoices("scripts", sub, "")
	if !reflect.DeepEqual(got, []string{"build:app"}) {
		t.Fatal(got)
	}
	if got := localChoices("folders", d, "s"); len(got) != 1 || got[0] != "src\\" {
		t.Fatal(got)
	}
}
func TestRecovery(t *testing.T) {
	p := filepath.Join(t.TempDir(), "state.json")
	if writeJSON(p, "{\"version\":1}") != nil || writeJSON(p, "{") == nil {
		t.Fatal("快照校验")
	}
	b, e := os.ReadFile(p)
	if e != nil || string(b) != "{\"version\":1}" {
		t.Fatal("旧布局丢失")
	}
}
func TestMissingWorkspaceDoesNotSwitchDirectory(t *testing.T) {
	d := t.TempDir()
	if got, e := launchDirectory(d); e != nil || got != d {
		t.Fatal(got, e)
	}
	if got, e := launchDirectory(filepath.Join(d, "not-present")); got != "" || e == nil {
		t.Fatal("失效目录不应静默切换", got)
	}
	if got, e := launchDirectory("relative"); got != "" || e == nil {
		t.Fatal("相对路径不应作为已恢复的目录")
	}
}
