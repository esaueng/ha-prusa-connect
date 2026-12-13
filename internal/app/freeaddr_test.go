package app

import (
	"net"
	"os"
	"runtime"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// TestFreeAddrStaysOutOfTheEphemeralRange pins what stopAndWait relies on: a
// port freeAddr hands a core is never one the system offers to a listener that
// binds port 0. Inside that range a parallel test was once given a port the
// moment a core closed it, and the core was blamed for a listener it had shut.
func TestFreeAddrStaysOutOfTheEphemeralRange(t *testing.T) {
	t.Parallel()

	if runtime.GOOS == "linux" {
		raw, err := os.ReadFile("/proc/sys/net/ipv4/ip_local_port_range")
		require.NoError(t, err)

		fields := strings.Fields(string(raw))
		require.Len(t, fields, 2, "ip_local_port_range reads %q", raw)

		low, err := strconv.Atoi(fields[0])
		require.NoError(t, err)

		high, err := strconv.Atoi(fields[1])
		require.NoError(t, err)

		require.True(t, high < testPortLow || low >= testPortHigh,
			"testPorts [%d, %d) overlaps this system's ephemeral range %d-%d",
			testPortLow, testPortHigh, low, high)
	}

	for range 50 {
		_, port, err := net.SplitHostPort(freeAddr(t))
		require.NoError(t, err)

		number, err := strconv.Atoi(port)
		require.NoError(t, err)

		require.GreaterOrEqual(t, number, testPortLow)
		require.Less(t, number, testPortHigh)
	}
}
