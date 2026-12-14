package handler

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestExtractClientIP(t *testing.T) {
	trusted := []netip.Prefix{
		netip.MustParsePrefix("10.0.0.0/24"),
		netip.MustParsePrefix("fd00::/64"),
	}
	tests := []struct {
		name, peer, realIP string
		forwardedFor       []string
		want               string
	}{
		{
			name: "untrusted peer ignores forwarding headers", peer: "198.51.100.1:1234",
			realIP: "203.0.113.7", forwardedFor: []string{"203.0.113.8"}, want: "198.51.100.1",
		},
		{
			name: "trusted peer stops at first untrusted hop", peer: "10.0.0.1:1234",
			forwardedFor: []string{"203.0.113.8, 198.51.100.2, 10.0.0.2"}, want: "198.51.100.2",
		},
		{
			name: "multiple header lines", peer: "10.0.0.1:1234",
			forwardedFor: []string{"203.0.113.8, 198.51.100.2", "10.0.0.2", "10.0.0.3"}, want: "198.51.100.2",
		},
		{
			name: "invalid rightmost hop falls back to peer", peer: "10.0.0.1:1234",
			forwardedFor: []string{"198.51.100.2, invalid"}, want: "10.0.0.1",
		},
		{
			name: "invalid hop keeps nearest established hop", peer: "10.0.0.1:1234",
			forwardedFor: []string{"198.51.100.2, invalid, 10.0.0.2"}, want: "10.0.0.2",
		},
		{
			name: "too many entries across header lines", peer: "10.0.0.1:1234",
			forwardedFor: []string{strings.Repeat("10.0.0.2,", 30) + "10.0.0.2", "198.51.100.2, 10.0.0.3"},
			want:         "198.51.100.2",
		},
		{
			name: "32 entries accepted", peer: "10.0.0.1:1234",
			forwardedFor: []string{"198.51.100.2," + strings.Repeat("10.0.0.2,", 30) + "10.0.0.3"},
			want:         "198.51.100.2",
		},
		{
			name: "oversized combined header", peer: "10.0.0.1:1234",
			forwardedFor: []string{strings.Repeat(" ", 4084) + "10.0.0.2", "10.0.0.3"}, want: "10.0.0.3",
		},
		{
			name: "do not walk a 33rd hop", peer: "10.0.0.1:1234",
			forwardedFor: []string{"198.51.100.2," + strings.Repeat("10.0.0.2,", 31) + "10.0.0.3"}, want: "10.0.0.2",
		},
		{
			name: "oversized line retains rightmost client", peer: "10.0.0.1:1234",
			forwardedFor: []string{strings.Repeat("x", 5000) + ", 198.51.100.2"}, want: "198.51.100.2",
		},
		{
			name: "do not parse clipped address", peer: "10.0.0.1:1234",
			forwardedFor: []string{"198.51.100.2," + strings.Repeat(" ", 4076) + "10.0.0.3"}, want: "10.0.0.3",
		},
		{
			name: "4 KiB accepted", peer: "10.0.0.1:1234",
			forwardedFor: []string{strings.Repeat(" ", 4075) + "198.51.100.2", "10.0.0.3"}, want: "198.51.100.2",
		},
		{
			name: "trusted IPv6 peer and normalized IPv6 client", peer: "[fd00::1]:1234",
			forwardedFor: []string{"2001:0DB8:0:0::5"}, want: "2001:db8::5",
		},
		{
			name: "untrusted IPv6 peer", peer: "[2001:0DB8:0:0::5]:1234",
			forwardedFor: []string{"198.51.100.2"}, want: "2001:db8::5",
		},
		{
			name: "mapped IPv4 peer and entries", peer: "[::ffff:10.0.0.1]:1234",
			forwardedFor: []string{"::ffff:198.51.100.2, ::ffff:10.0.0.2"}, want: "198.51.100.2",
		},
		{
			name: "untrusted mapped IPv4 peer", peer: "[::ffff:198.51.100.2]:1234", want: "198.51.100.2",
		},
		{
			name: "all trusted uses leftmost hop", peer: "10.0.0.1:1234",
			forwardedFor: []string{"10.0.0.2", "fd00::2"}, want: "10.0.0.2",
		},
		{
			name: "trusted peer ignores X-Real-IP", peer: "10.0.0.1:1234",
			realIP: "203.0.113.7", want: "10.0.0.1",
		},
		{
			name: "invalid peers share a bucket", peer: "invalid:1234",
			forwardedFor: []string{"198.51.100.2"}, want: "",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			req.RemoteAddr = tc.peer
			req.Header.Set("X-Real-IP", tc.realIP)
			for _, value := range tc.forwardedFor {
				req.Header.Add("X-Forwarded-For", value)
			}
			if got := extractClientIP(req, trusted); got != tc.want {
				t.Errorf("extractClientIP() = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestIPLimiterCapacityAndLRU(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		lim := newIPLimiter(2, 2)
		for i := range maxLimiterClients {
			if ok, _, _ := lim.allow(strconv.Itoa(i)); !ok {
				t.Fatalf("allow(%d) rejected before capacity", i)
			}
		}

		time.Sleep(time.Second - time.Nanosecond)
		if ok, rem, retry := lim.allow("new"); ok || rem != 0 || retry != 1 {
			t.Errorf("allow(new) at active capacity = (%v, %d, %d), want (false, 0, 1)", ok, rem, retry)
		}
		if ok, rem, _ := lim.allow("0"); !ok || rem != 1 {
			t.Fatalf("allow(0) at capacity = (%v, %d), want (true, 1)", ok, rem)
		}
		if ok, _, _ := lim.allow("0"); !ok {
			t.Fatal("allow(0) rejected with one token remaining")
		}
		if ok, rem, retry := lim.allow("0"); ok || rem != 0 || retry != 1 {
			t.Errorf("allow(0) with exhausted bucket = (%v, %d, %d), want (false, 0, 1)", ok, rem, retry)
		}

		time.Sleep(time.Nanosecond)
		if ok, rem, _ := lim.allow("new"); !ok || rem != 1 {
			t.Fatalf("allow(new) with an idle bucket = (%v, %d), want (true, 1)", ok, rem)
		}
		if lim.clients["1"] != nil || lim.clients["0"] == nil || lim.clients["2"] == nil {
			t.Error("new key should evict only the least recently used bucket (key 1)")
		}
		if ok, _, _ := lim.allow("0"); ok {
			t.Error("allow(0) lost the known client's exhausted bucket after eviction")
		}
		if got, listed := len(lim.clients), lim.recent.Len(); got != maxLimiterClients || listed != got {
			t.Errorf("limiter holds %d map entries and %d list entries, want %d each", got, listed, maxLimiterClients)
		}
	})
}

func TestNewIPLimiterDefaults(t *testing.T) {
	for _, tc := range []struct {
		name      string
		rps       float64
		burst     int
		wantBurst int
		refill    time.Duration
	}{
		{"zero values", 0, 0, 50, 40 * time.Millisecond},
		{"negative rate only", -1, 1, 1, 40 * time.Millisecond},
		{"negative burst only", 2, -1, 50, 500 * time.Millisecond},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				lim := newIPLimiter(tc.rps, tc.burst)
				const client = "198.51.100.1"
				for i := 1; i <= tc.wantBurst; i++ {
					wantRemaining := tc.wantBurst - i
					if ok, remaining, retry := lim.allow(client); !ok || remaining != wantRemaining || retry != 1 {
						t.Fatalf("allow(%q) on call %d = (%v, %d, %d), want (true, %d, 1)", client, i, ok, remaining, retry, wantRemaining)
					}
				}
				time.Sleep(tc.refill - time.Nanosecond)
				if ok, remaining, retry := lim.allow(client); ok || remaining != 0 || retry != 1 {
					t.Errorf("allow(%q) before refill = (%v, %d, %d), want (false, 0, 1)", client, ok, remaining, retry)
				}
				time.Sleep(2 * time.Nanosecond)
				if ok, remaining, retry := lim.allow(client); !ok || remaining != 0 || retry != 1 {
					t.Errorf("allow(%q) after refill = (%v, %d, %d), want (true, 0, 1)", client, ok, remaining, retry)
				}
			})
		})
	}
}

func TestIPLimiterResetAccountsForPartialRefill(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		lim := newIPLimiter(0.25, 2)
		const client = "198.51.100.1"
		if ok, remaining, reset := lim.allow(client); !ok || remaining != 1 || reset != 1 {
			t.Fatalf("first request = (%v, %d, %d), want (true, 1, 1)", ok, remaining, reset)
		}
		time.Sleep(1500 * time.Millisecond)
		if ok, remaining, reset := lim.allow(client); !ok || remaining != 0 || reset != 3 {
			t.Errorf("after partial refill = (%v, %d, %d), want (true, 0, 3)", ok, remaining, reset)
		}
	})
}

func TestIPLimiterBucketsIPv6By64(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		lim := newIPLimiter(1, 1)
		for _, tc := range []struct {
			ip   string
			want bool
		}{
			{"2001:db8:abcd:1234::1", true},
			{"2001:db8:abcd:1234:8000::1", false},
			{"2001:db8:abcd:1235::1", true},
			{"198.51.100.1", true},
			{"::ffff:198.51.100.1", false},
			{"198.51.100.2", true},
		} {
			if got, _, _ := lim.allow(tc.ip); got != tc.want {
				t.Errorf("allow(%s) = %t, want %t", tc.ip, got, tc.want)
			}
		}
	})
}
