package main

import (
	"encoding/base64"
	"io"
	"sync"
	"sync/atomic"
	"time"
)

const (
	readChunk   = 16 << 10
	batchBytes  = 384 << 10
	batchCount  = 128
	streamDepth = 32
)

type packet struct {
	ID, Kind, Text string
	epoch          uint64
}

// 奇数代表示暂停。已经入队、但跨过暂停边界的命令也不能恢复成明文。
type broker struct {
	ready      chan struct{}
	generation atomic.Uint64
	drain      sync.Mutex
	cursor     int
}

func newBroker() *broker { return &broker{ready: make(chan struct{}, 1)} }
func (b *broker) notify() {
	select {
	case b.ready <- struct{}{}:
	default:
	}
}
func (b *broker) setPaused(on bool) {
	if (b.generation.Load()&1 != 0) != on {
		b.generation.Add(1)
	}
}

type stream struct {
	id   string
	bus  *broker
	out  chan packet
	done chan struct{}
	once sync.Once
}

func (b *broker) open(id string) *stream {
	return &stream{id: id, bus: b, out: make(chan packet, streamDepth), done: make(chan struct{})}
}
func (s *stream) cancel() { s.once.Do(func() { close(s.done) }) }
func (s *stream) enqueue(kind, value string) {
	epoch := s.bus.generation.Load()
	if kind == "start" && epoch&1 != 0 {
		kind, value = "busy", ""
	}
	select {
	case <-s.done:
	case s.out <- packet{s.id, kind, value, epoch}:
		s.bus.notify()
	}
}
func (s *stream) read(r io.Reader) {
	buf := make([]byte, readChunk)
	for {
		n, e := r.Read(buf)
		if n > 0 {
			// ClosePseudoConsole 在旧版 Windows 上需要另一线程一直排空输出管道。
			select {
			case <-s.done:
			default:
				s.enqueue("data", base64.StdEncoding.EncodeToString(buf[:n]))
			}
		}
		if e != nil || n == 0 {
			return
		}
	}
}
func (b *broker) wait() {
	select {
	case <-b.ready:
		return
	default:
	}
	timer := time.NewTimer(250 * time.Millisecond)
	defer timer.Stop()
	select {
	case <-b.ready:
	case <-timer.C:
	}
}

// 调用方提供稳定顺序的快照。以轮次取包，避免大量日志挤占其余窗格的交互。
func (b *broker) pull(list []*stream) []packet {
	b.drain.Lock()
	defer b.drain.Unlock()
	packets := make([]packet, 0, 16)
	if len(list) == 0 {
		return packets
	}
	bytes := 0
	for {
		start := len(packets)
		for range list {
			i := b.cursor % len(list)
			b.cursor = (i + 1) % len(list)
			s := list[i]
			select {
			case p := <-s.out:
				if p.Kind == "start" && (p.epoch != b.generation.Load() || p.epoch&1 != 0) {
					p.Kind, p.Text = "busy", ""
				}
				packets = append(packets, p)
				bytes += len(p.Text)
				if bytes >= batchBytes || len(packets) >= batchCount {
					b.notify()
					return packets
				}
			default:
			}
		}
		if len(packets) == start {
			return packets
		}
	}
}
