// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package corpus

import (
	"errors"
	"slices"
	"testing"
)

func collect[T any](t *testing.T, stream func(func(T, error) bool)) ([]T, error) {
	t.Helper()
	var got []T
	for record, err := range stream {
		if err != nil {
			return got, err
		}
		got = append(got, record)
	}
	return got, nil
}

func TestConcatPreservesOrder(t *testing.T) {
	got, err := collect(t, Concat(Slice([]int{1, 2}), Slice[int](nil), Slice([]int{3})))
	if err != nil || !slices.Equal(got, []int{1, 2, 3}) {
		t.Fatalf("Concat = %v, %v; want [1 2 3], nil", got, err)
	}
}

func TestConcatStopsAtFirstError(t *testing.T) {
	boom := errors.New("boom")
	failing := func(yield func(int, error) bool) {
		if yield(1, nil) {
			yield(0, boom)
		}
	}
	reached := false
	after := func(yield func(int, error) bool) { reached = true }
	got, err := collect(t, Concat(failing, after))
	if !errors.Is(err, boom) || !slices.Equal(got, []int{1}) || reached {
		t.Fatalf("Concat = %v, %v, reached=%v; want [1], boom, false", got, err, reached)
	}
}

func TestConcatStopsWhenConsumerStops(t *testing.T) {
	var got []int
	for record, err := range Concat(Slice([]int{1, 2}), Slice([]int{3})) {
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, record)
		if record == 2 {
			break
		}
	}
	if !slices.Equal(got, []int{1, 2}) {
		t.Fatalf("got %v; want [1 2]", got)
	}
}
