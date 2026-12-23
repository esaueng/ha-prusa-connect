package arch_test

import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// firstLentPort is where Linux starts lending local ports to outgoing
// connections (net.ipv4.ip_local_port_range, 32768 to 60999 by default).
const firstLentPort = 32768

// brokerFixtures are the brokers `make test-adapters` starts. Each default host
// port is written once per reader, and a reader that names another port finds no
// broker and skips.
var brokerFixtures = []struct { //nolint:gochecknoglobals // the fixture set this gate reads.
	variable string
	compose  []string
	tests    []string
}{
	{
		variable: "MQTT_FIXTURE_PORT",
		compose:  []string{"docker/mosquitto-fixture/mosquitto-fixture.local.yml"},
		tests: []string{
			"adapters/events/mqtt/broker_test.go",
			"internal/app/mqtttools_test.go",
			"test/e2e/commandmqtt_test.go",
		},
	},
	{
		variable: "AMQP_FIXTURE_PORT",
		compose:  []string{"docker/rabbitmq-fixture/rabbitmq-fixture.local.yml"},
		tests:    []string{"adapters/events/amqp/amqp_test.go"},
	},
	{
		variable: "KAFKA_FIXTURE_PORT",
		compose: []string{
			"docker/redpanda-fixture/redpanda-fixture.local.yml",
			"docker/redpanda-fixture/redpanda-fixture.yml",
		},
		tests: []string{"adapters/events/kafka/kafka_test.go"},
	},
}

// defaultBrokerPattern captures the port of the address a suite falls back to.
var defaultBrokerPattern = regexp.MustCompile(
	`(?m)^\s*(?:const )?(?:defaultTestBroker|mqttDefaultBroker)\s*=\s*"127\.0\.0\.1:([0-9]+)"`,
)

// TestABrokerFixtureTakesAPortLinuxLendsToNobody holds the default ports below
// the range the kernel lends out. A CI run lost RabbitMQ to `address already in
// use` when another program on the runner held its port at that moment.
//
// It also holds every place that writes a default to the same number, because a
// suite skips when nothing answers and the run stays green without a broker.
func TestABrokerFixtureTakesAPortLinuxLendsToNobody(t *testing.T) {
	t.Parallel()

	root := repoRoot(t)
	taken := map[string]string{}

	for _, fixture := range brokerFixtures {
		example := regexp.MustCompile(`(?m)^` + fixture.variable + `=([0-9]+)$`)
		want := onlyPort(t, read(t, root, ".env.example"), ".env.example", example)

		if port, err := strconv.Atoi(want); err != nil || port <= 1024 || port >= firstLentPort {
			t.Errorf(
				".env.example sets %s to %s, want a port above 1024 and below %d",
				fixture.variable,
				want,
				firstLentPort,
			)
		}

		if other, twice := taken[want]; twice {
			t.Errorf(".env.example gives %s to both %s and %s, which run together", want, other, fixture.variable)
		}

		taken[want] = fixture.variable

		interpolated := regexp.MustCompile(`(?m)^[^#\n]*\$\{` + fixture.variable + `:-([0-9]+)\}`)
		for _, path := range fixture.compose {
			if got := onlyPort(t, read(t, root, path), path, interpolated); got != want {
				t.Errorf("%s defaults %s to %s, and .env.example to %s", path, fixture.variable, got, want)
			}
		}

		for _, path := range fixture.tests {
			if got := onlyPort(t, read(t, root, path), path, defaultBrokerPattern); got != want {
				t.Errorf("%s looks for its broker on %s, and %s is %s", path, got, fixture.variable, want)
			}
		}
	}
}

// TestTheAdapterSuitesAreToldWhereTheirBrokersAre runs `make test-adapters`
// against a docker and a go that only answer. A .env from before the default
// ports moved still publishes the old ones, and suites that look on the new
// ones skip and leave the run green.
func TestTheAdapterSuitesAreToldWhereTheirBrokersAre(t *testing.T) {
	t.Parallel()

	commands := t.TempDir()
	stubs := map[string]string{
		"docker": `case "$*" in
*" rm "*) echo "removed: $*" >&2 ;;
*" port mosquitto-fixture 1883") echo 0.0.0.0:51883 ;;
*" port rabbitmq-fixture 5672") echo "[::]:55672" ;;
*" port redpanda-fixture 9092") [ -z "$NO_KAFKA" ] && echo 0.0.0.0:59092 ;;
esac`,
		"go": `[ "$1" = test ] || exit 0
echo "suites: $PCL_MQTT_TEST_BROKER $PCL_AMQP_TEST_BROKER $PCL_KAFKA_TEST_BROKER"`,
	}

	for name, body := range stubs {
		if err := os.WriteFile(filepath.Join(commands, name), []byte("#!/bin/sh\n"+body+"\n"), 0o700); err != nil {
			t.Fatal(err)
		}
	}

	env := []string{
		// An outer make hands its own variables down in these, and they would win
		// over the PATH that keeps the real docker out of this test.
		"MAKEFLAGS=", "MFLAGS=", "MAKEOVERRIDES=", "GNUMAKEFLAGS=",
		"PATH=" + commands + string(os.PathListSeparator) + os.Getenv("PATH"),
		"PCL_MQTT_TEST_BROKER=", "PCL_AMQP_TEST_BROKER=", "PCL_KAFKA_TEST_BROKER=", "NO_KAFKA=",
	}

	const removed = "rm -sfv mosquitto-fixture rabbitmq-fixture redpanda-fixture"

	output, err := runMakeWith(t, env, "test-adapters", "TAGS=")
	if err != nil {
		t.Fatalf("make test-adapters failed: %v\n%s", err, output)
	}

	const told = "suites: 127.0.0.1:51883 127.0.0.1:55672 127.0.0.1:59092\n"
	if got := strings.Count(output, told); got != 2 {
		t.Errorf("%d of the 2 test runs were told the published ports\n%s", got, output)
	}

	if !strings.Contains(output, removed) {
		t.Errorf("the brokers were not removed after the run\n%s", output)
	}

	output, err = runMakeWith(t, append(env, "PCL_AMQP_TEST_BROKER=broker:1"), "test-adapters", "TAGS=")
	if err != nil || !strings.Contains(output, "127.0.0.1:51883 broker:1 127.0.0.1:59092") {
		t.Errorf("a broker the caller names must reach the suites: %v\n%s", err, output)
	}

	output, err = runMakeWith(t, append(env, "NO_KAFKA=1"), "test-adapters", "TAGS=")
	if err == nil || strings.Contains(output, "suites:") || !strings.Contains(output, removed) {
		t.Errorf("a broker with no published port must fail the run and still be removed: %v\n%s", err, output)
	}
}

// onlyPort returns the one port pattern captures in text. None means the gate
// reads nothing, and two different ones leave no single default to compare.
func onlyPort(t *testing.T, text, path string, pattern *regexp.Regexp) string {
	t.Helper()

	found := map[string]bool{}
	port := ""

	for _, match := range pattern.FindAllStringSubmatch(text, -1) {
		port = match[1]
		found[port] = true
	}

	if len(found) != 1 {
		t.Fatalf("%s names %d ports for %s, want 1", path, len(found), strings.TrimPrefix(pattern.String(), `(?m)^`))
	}

	return port
}
