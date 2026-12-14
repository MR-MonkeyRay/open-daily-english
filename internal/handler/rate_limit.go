package handler

import (
	"container/list"
	"math"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	maxForwardedForBytes   = 4 * 1024
	maxForwardedForEntries = 32
	maxLimiterClients      = 8192
)

func peerIP(remoteAddr string) netip.Addr {
	host := remoteAddr
	if addr, _, err := net.SplitHostPort(host); err == nil {
		host = addr
	}
	client, _ := netip.ParseAddr(host)
	return client.WithZone("").Unmap()
}

func extractClientIP(r *http.Request, trustedProxies []netip.Prefix) string {
	client := peerIP(r.RemoteAddr)
	if !client.IsValid() {
		// Requests without a valid peer share a bucket and cannot use forwarding headers.
		return ""
	}
	if !isTrustedProxy(client, trustedProxies) {
		return client.String()
	}

	remaining, hops := maxForwardedForBytes, maxForwardedForEntries
	for _, value := range slices.Backward(r.Header.Values("X-Forwarded-For")) {
		clipped := len(value) > remaining
		if clipped {
			value = value[len(value)-remaining:]
		}
		for hops > 0 {
			comma := strings.LastIndexByte(value, ',')
			if comma < 0 && clipped {
				return client.String() // The next entry was cut by the byte limit.
			}
			hop, err := netip.ParseAddr(strings.TrimSpace(value[comma+1:]))
			if err != nil {
				return client.String()
			}
			client = hop.WithZone("").Unmap()
			if !isTrustedProxy(client, trustedProxies) {
				return client.String()
			}
			hops--
			if comma < 0 {
				break
			}
			// Debit the consumed suffix and separator before looking farther left.
			remaining -= len(value) - comma
			value = value[:comma]
		}
		remaining -= len(value) + 1 // Include the separator between fields.
		if remaining <= 0 || hops == 0 {
			break
		}
	}
	return client.String()
}

func isTrustedProxy(addr netip.Addr, prefixes []netip.Prefix) bool {
	for _, prefix := range prefixes {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

type bucketState struct {
	ip     string
	tokens float64
	last   time.Time
}

type ipLimiter struct {
	mu      sync.Mutex
	rps     float64
	burst   int
	clients map[string]*list.Element
	recent  list.List // Most recently used first.
}

func newIPLimiter(rps float64, burst int) *ipLimiter {
	if rps <= 0 {
		rps = 25
	}
	if burst <= 0 {
		burst = 50
	}
	return &ipLimiter{
		rps:     rps,
		burst:   burst,
		clients: make(map[string]*list.Element),
	}
}

func (l *ipLimiter) allow(ip string) (bool, int, int) {
	if addr, err := netip.ParseAddr(ip); err == nil {
		addr = addr.WithZone("").Unmap()
		if addr.Is6() {
			ip = netip.PrefixFrom(addr, 64).Masked().String()
		} else {
			ip = addr.String()
		}
	}
	l.mu.Lock()
	defer l.mu.Unlock()

	now := time.Now()
	var st *bucketState
	elem, exists := l.clients[ip]
	if !exists {
		if len(l.clients) == maxLimiterClients {
			oldest := l.recent.Back()
			st := oldest.Value.(*bucketState)
			// Evict only after the oldest bucket would have completely refilled.
			if now.Sub(st.last).Seconds() < float64(l.burst)/l.rps {
				return false, 0, 1
			}
			delete(l.clients, st.ip)
			l.recent.Remove(oldest)
		}
		st = &bucketState{ip: ip, tokens: float64(l.burst)}
		l.clients[ip] = l.recent.PushFront(st)
	} else {
		st = elem.Value.(*bucketState)
		l.recent.MoveToFront(elem)
		elapsed := now.Sub(st.last).Seconds()
		st.tokens = math.Min(float64(l.burst), st.tokens+elapsed*l.rps)
	}
	st.last = now
	allowed := st.tokens >= 1
	if allowed {
		st.tokens--
	}
	if missing := 1 - st.tokens; missing > l.rps {
		seconds := math.Ceil(missing / l.rps)
		if seconds >= math.MaxInt {
			return allowed, 0, math.MaxInt
		}
		return allowed, 0, int(seconds)
	}
	return allowed, int(st.tokens), 1
}
