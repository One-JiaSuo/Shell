package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestFairDrain(t *testing.T) {
	b := newBroker()
	var streams []*stream
	full := strings.Repeat("x", base64.StdEncoding.EncodedLen(readChunk))
	for i := range 64 {
		s := b.open(fmt.Sprint(i))
		streams = append(streams, s)
		for range 3 {
			s.enqueue("data", full)
		}
	}
	seen := map[string]bool{}
	for len(seen) < 64 {
		batch := b.pull(streams)
		if len(batch) == 0 || len(batch) > batchCount || len(batch)*len(full) > batchBytes+len(full) {
			t.Fatal("单次分发超出上限或无进展")
		}
		for _, p := range batch {
			if len(seen) < 64 && seen[p.ID] {
				t.Fatal("所有窗格轮到前重复取包")
			}
			seen[p.ID] = true
		}
	}
}
func TestStreamRoundTrip(t *testing.T) {
	b := newBroker()
	var streams []*stream
	expected := map[string]string{}
	got := map[string]*bytes.Buffer{}
	complete := map[string]bool{}
	for i := range 20 {
		id := fmt.Sprint(i)
		s := b.open(id)
		streams = append(streams, s)
		defer s.cancel()
		payload := strings.Repeat(fmt.Sprintf("窗格 %02d · 模拟输出 %s\r\n", i, strings.Repeat("数据", 8)), 11000)
		expected[id] = payload
		got[id] = &bytes.Buffer{}
		go func() { s.read(strings.NewReader(payload)); s.enqueue("exit", "0") }()
	}
	deadline := time.Now().Add(10 * time.Second)
	for len(complete) < 20 {
		if time.Now().After(deadline) {
			t.Fatal("输出未排空")
		}
		b.wait()
		for _, p := range b.pull(streams) {
			if complete[p.ID] {
				t.Fatal("退出后仍有输出")
			}
			if p.Kind == "exit" {
				if got[p.ID].String() != expected[p.ID] {
					t.Fatalf("窗格 %s 缺字节或混入其他输出", p.ID)
				}
				complete[p.ID] = true
				continue
			}
			buf, e := base64.StdEncoding.DecodeString(p.Text)
			if e != nil {
				t.Fatal(e)
			}
			got[p.ID].Write(buf)
		}
	}
	t.Log("20 路并发，逐字节核对 220000 行和退出顺序")
}
func TestCancelBlockedQueue(t *testing.T) {
	s := newBroker().open("stalled")
	for range streamDepth {
		s.enqueue("data", "full")
	}
	done := make(chan struct{})
	go func() { s.read(strings.NewReader(strings.Repeat("a", 1<<20))); close(done) }()
	s.cancel()
	s.cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("取消后管道仍被阻塞")
	}
}
func TestPauseScrubsPending(t *testing.T) {
	b := newBroker()
	s := b.open("p")
	s.enqueue("start", "before")
	b.setPaused(true)
	s.enqueue("start", "during")
	s.enqueue("data", "output")
	b.setPaused(false)
	s.enqueue("start", "after")
	batch := b.pull([]*stream{s})
	if len(batch) != 4 || batch[0].Text != "" || batch[1].Text != "" || batch[2].Text != "output" || batch[3].Text != "after" {
		t.Fatal("暂停范围不正确")
	}
}
