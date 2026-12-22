package arch_test

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

// `CI OK` is the one result a reader and the branch protection of main read
// for a run of ci.yml. GitHub counts a skipped job as a pass, so three things
// must hold or a red or unchecked change reads as green:
//
//   - `CI OK` needs every other job and always runs
//   - the two jobs that check every change have no condition
//   - every other job skips for one reason only: the paths job answered that
//     none of its areas changed
//
// The `CI OK` script then accepts a skip of any job but those two, without a
// list of jobs and areas of its own. ci_ok_script_test.go runs that script.
// ADR-20261222-qjs says which job runs for which area.
const (
	ciOKJob  = "ci-ok"
	ciOKName = "CI OK"

	// changesJob answers which areas a change touches, from
	// scripts/ci-areas.sh.
	changesJob = "changes"

	// repoJob holds the gates that read the commits or the whole tree.
	repoJob = "repo"

	// ciOKCondition runs the result job whatever happened before it, a
	// cancelled run included.
	ciOKCondition = "always()"

	// cancelledCondition runs the step that fails a cancelled run. GitHub
	// allows the status functions only in an if, never in a step's env.
	cancelledCondition = "cancelled()"

	// extensionsCondition starts one job per extension the change reaches.
	extensionsCondition = "needs." + changesJob + ".outputs.extensions != '[]'"
)

// areaCondition is the only other condition a job may carry: one or more areas
// of the paths job, any of which starts it.
var areaCondition = regexp.MustCompile(
	`^needs\.changes\.outputs\.[a-z_]+ == 'true'( \|\| needs\.changes\.outputs\.[a-z_]+ == 'true')*$`)

// areaName reads the areas out of a condition.
var areaName = regexp.MustCompile(`outputs\.([a-z_]+)`)

type ciWorkflowJobs struct {
	Jobs map[string]struct {
		Name            string            `yaml:"name"`
		If              string            `yaml:"if"`
		Needs           []string          `yaml:"needs"`
		Outputs         map[string]string `yaml:"outputs"`
		TimeoutMinutes  int               `yaml:"timeout-minutes"`
		ContinueOnError any               `yaml:"continue-on-error"`
		Steps           []struct {
			If              string `yaml:"if"`
			Run             string `yaml:"run"`
			ContinueOnError any    `yaml:"continue-on-error"`
		} `yaml:"steps"`
	} `yaml:"jobs"`
}

// readCIWorkflow parses ci.yml.
func readCIWorkflow(t *testing.T) ciWorkflowJobs {
	t.Helper()

	body, err := os.ReadFile(filepath.Join(repoRoot(t), ciWorkflow))
	if err != nil {
		t.Fatalf("reading %s: %v", ciWorkflow, err)
	}

	var workflow ciWorkflowJobs
	if err = yaml.Unmarshal(body, &workflow); err != nil {
		t.Fatalf("parsing %s: %v", ciWorkflow, err)
	}

	return workflow
}

// conditionViolations refuses a job that could skip for a reason `CI OK` does
// not know.
func conditionViolations(id, condition string, needs []string, outputs map[string]string) []string {
	condition = strings.TrimSpace(condition)

	if id == changesJob || id == repoJob {
		if condition != "" || len(needs) > 0 {
			return []string{fmt.Sprintf("job %q has an `if:` or a `needs:`, and it must run on every change", id)}
		}

		return nil
	}

	var violations []string

	// A second need would skip the job when that one fails or skips.
	if !slices.Equal(needs, []string{changesJob}) {
		violations = append(violations, fmt.Sprintf("job %q needs %v, want [%s] alone", id, needs, changesJob))
	}

	if condition != extensionsCondition && !areaCondition.MatchString(condition) {
		violations = append(violations, fmt.Sprintf(
			"job %q has `if: %s`. A job may skip only for the areas of %q: "+
				"`needs.%s.outputs.<area> == 'true'`, joined with ||", id, condition, changesJob, changesJob))
	}

	for _, match := range areaName.FindAllStringSubmatch(condition, -1) {
		if _, ok := outputs[match[1]]; !ok {
			violations = append(violations, fmt.Sprintf(
				"job %q reads the area %q, which job %q does not give, so it never runs", id, match[1], changesJob))
		}
	}

	return violations
}

// ciOKViolations reads one workflow and returns what it refuses, and the
// number of jobs it read. It takes the body so the case below can prove the
// rule fires without a workflow file to break.
func ciOKViolations(body []byte) (violations []string, jobs int, err error) {
	var workflow ciWorkflowJobs
	if err = yaml.Unmarshal(body, &workflow); err != nil {
		return nil, 0, fmt.Errorf("parsing the workflow: %w", err)
	}

	result, ok := workflow.Jobs[ciOKJob]
	if !ok {
		return []string{fmt.Sprintf("there is no job %q. It is the one result for the run.", ciOKJob)},
			len(workflow.Jobs), nil
	}

	if result.Name != ciOKName {
		violations = append(violations, fmt.Sprintf("job %q is named %q, want %q", ciOKJob, result.Name, ciOKName))
	}

	if strings.TrimSpace(result.If) != ciOKCondition {
		violations = append(violations, fmt.Sprintf("job %q has `if: %s`, want `if: %s`",
			ciOKJob, result.If, ciOKCondition))
	}

	failsCancelled := false

	for _, step := range result.Steps {
		switch strings.TrimSpace(step.If) {
		case "":
		case cancelledCondition:
			failsCancelled = failsCancelled || strings.Contains(step.Run, "exit 1")
		default:
			violations = append(violations, fmt.Sprintf(
				"a step of %q has `if: %s`, so the verdict could be skipped", ciOKJob, step.If))
		}
	}

	if !failsCancelled {
		violations = append(violations, fmt.Sprintf(
			"no step of %q runs under `if: %s` and exits 1, so a cancelled run reads as a pass",
			ciOKJob, cancelledCondition))
	}

	for id, job := range workflow.Jobs {
		if job.TimeoutMinutes <= 0 {
			violations = append(violations, fmt.Sprintf("job %q has no timeout-minutes", id))
		}

		if job.ContinueOnError != nil {
			violations = append(violations, fmt.Sprintf(
				"job %q has continue-on-error, so its failure reads as a pass", id))
		}

		for _, step := range job.Steps {
			if step.ContinueOnError != nil {
				violations = append(violations, fmt.Sprintf(
					"a step of job %q has continue-on-error, so its failure reads as a pass", id))
			}
		}

		if id == ciOKJob {
			continue
		}

		violations = append(violations,
			conditionViolations(id, job.If, job.Needs, workflow.Jobs[changesJob].Outputs)...)

		if !slices.Contains(result.Needs, id) {
			violations = append(violations, fmt.Sprintf(
				"job %q is missing from %s's needs, so it can fail while the run reports green", id, ciOKJob))
		}
	}

	for _, id := range result.Needs {
		if _, isJob := workflow.Jobs[id]; !isJob {
			violations = append(violations, fmt.Sprintf("%s needs %q, which is not a job", ciOKJob, id))
		}
	}

	sort.Strings(violations)

	return violations, len(workflow.Jobs), nil
}

func TestCIOKNeedsEveryJobAndEveryJobHasATimeout(t *testing.T) {
	t.Parallel()

	body, err := os.ReadFile(filepath.Join(repoRoot(t), ciWorkflow))
	if err != nil {
		t.Fatalf("reading %s: %v", ciWorkflow, err)
	}

	violations, jobs, err := ciOKViolations(body)
	if err != nil {
		t.Fatalf("%s: %v", ciWorkflow, err)
	}

	requireScanned(t, "jobs in "+ciWorkflow, jobs, 10)

	if len(violations) > 0 {
		t.Errorf("%s:\n  %s", ciWorkflow, strings.Join(violations, "\n  "))
	}
}

// ciOKCase is a workflow the gate accepts. Each case below breaks one line of
// it.
const ciOKCase = `jobs:
  changes:
    timeout-minutes: 1
    outputs:
      go: x
      web: x
      extensions: x
  repo:
    timeout-minutes: 1
  test:
    timeout-minutes: 1
    needs: [ changes ]
    if: needs.changes.outputs.go == 'true' || needs.changes.outputs.web == 'true'
    steps:
      - run: make test
  each:
    timeout-minutes: 1
    needs: [ changes ]
    if: needs.changes.outputs.extensions != '[]'
  ci-ok:
    name: CI OK
    timeout-minutes: 1
    if: always()
    needs: [ changes, repo, test, each ]
    steps:
      - if: cancelled()
        run: exit 1
      - run: verdict
`

// TestTheCIOKGateRefusesWhatWouldReadAsAPass proves each rule fires.
func TestTheCIOKGateRefusesWhatWouldReadAsAPass(t *testing.T) {
	t.Parallel()

	const goOrWeb = "if: needs.changes.outputs.go == 'true' || needs.changes.outputs.web == 'true'"

	for name, change := range map[string]struct{ old, new string }{
		"a job left out of needs":            {"[ changes, repo, test, each ]", "[ changes, repo, each ]"},
		"a need that is no job":              {"[ changes, repo, test, each ]", "[ changes, repo, test, each, gone ]"},
		"the result job under another name":  {"name: CI OK", "name: OK"},
		"!cancelled() on the result job":     {"if: always()", "if: ${{ !cancelled() }}"},
		"no condition on the result job":     {"    if: always()\n", ""},
		"a verdict step that can skip":       {"- run: verdict", "- if: success()\n        run: verdict"},
		"no step for a cancelled run":        {"      - if: cancelled()\n        run: exit 1\n", ""},
		"a job with no timeout":              {"  repo:\n    timeout-minutes: 1", "  repo:\n    name: x"},
		"a condition on the paths job":       {"  changes:\n", "  changes:\n    if: github.event_name == 'push'\n"},
		"a condition on the repository job":  {"  repo:\n", "  repo:\n    if: github.event_name == 'push'\n"},
		"the repository job behind another":  {"  repo:\n", "  repo:\n    needs: [ changes ]\n"},
		"a job with no condition":            {"    " + goOrWeb + "\n", ""},
		"a job that skips for the event":     {goOrWeb, "if: github.event_name == 'push'"},
		"an area and the event":              {goOrWeb, goOrWeb + " && github.event_name == 'push'"},
		"an area that must not have changed": {goOrWeb, "if: needs.changes.outputs.go != 'true'"},
		"an area the paths job does not give": {
			goOrWeb, "if: needs.changes.outputs.image == 'true'",
		},
		"a job behind a job that may skip": {
			"    needs: [ changes ]\n    " + goOrWeb, "    needs: [ changes, each ]\n    " + goOrWeb,
		},
		"a job whose failure is ignored":  {"  test:\n", "  test:\n    continue-on-error: true\n"},
		"a step whose failure is ignored": {"- run: make test", "- run: make test\n        continue-on-error: true"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			if strings.Count(ciOKCase, change.old) != 1 {
				t.Fatalf("the case holds %q %d times, want once", change.old, strings.Count(ciOKCase, change.old))
			}

			found, _, err := ciOKViolations([]byte(strings.Replace(ciOKCase, change.old, change.new, 1)))
			if err != nil {
				t.Fatal(err)
			}

			if len(found) == 0 {
				t.Error("the gate accepted it")
			}
		})
	}

	found, _, err := ciOKViolations([]byte(ciOKCase))
	if err != nil {
		t.Fatal(err)
	}

	if len(found) > 0 {
		t.Errorf("the gate refused the case that breaks nothing: %v", found)
	}
}
