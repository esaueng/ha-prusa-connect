package arch_test

import (
	"encoding/json"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"
)

// ciOKScript reads the script of the step that gives the verdict out of the
// `CI OK` job, so the case below runs the text CI runs.
func ciOKScript(t *testing.T, workflow ciWorkflowJobs) string {
	t.Helper()

	for _, step := range workflow.Jobs[ciOKJob].Steps {
		if strings.Contains(step.Run, "$NEEDS") {
			return step.Run
		}
	}

	t.Fatalf("no step of %q in %s reads $NEEDS", ciOKJob, ciWorkflow)

	return ""
}

// TestTheCIOKScriptFailsEveryRunThatIsNotGreen runs the verdict script over
// every job of ci.yml, with one job at a time ending in each way a job can. A
// run is green only when every job succeeded, or skipped where it may.
func TestTheCIOKScriptFailsEveryRunThatIsNotGreen(t *testing.T) {
	t.Parallel()

	bash := lookUpBash(t)

	if _, err := exec.LookPath("jq"); err != nil {
		t.Skipf("no jq on PATH, so the CI OK script cannot be run here: %v", err)
	}

	workflow := readCIWorkflow(t)
	script := ciOKScript(t, workflow)
	needs := workflow.Jobs[ciOKJob].Needs

	requireScanned(t, "jobs "+ciOKJob+" needs", len(needs), 10)

	// verdict runs the script with one job ending as given and every other
	// one ending as the rest did.
	verdict := func(t *testing.T, id, ending, rest string, answers map[string]string) (bool, string) {
		t.Helper()

		results := map[string]map[string]any{}

		for _, need := range needs {
			results[need] = map[string]any{"result": rest}
			if need == changesJob || need == repoJob {
				results[need]["result"] = "success"
			}
		}

		results[changesJob]["outputs"] = answers

		if id != "" {
			results[id]["result"] = ending
		}

		encoded, err := json.Marshal(results)
		if err != nil {
			t.Fatal(err)
		}

		cmd := exec.CommandContext(t.Context(), bash, "-c", script)
		cmd.Env = append(os.Environ(), "NEEDS="+string(encoded))

		output, runErr := cmd.CombinedOutput()

		return runErr == nil, string(output)
	}

	// answered is what the paths job gives, with one answer set or left out.
	answered := func(name, answer string) map[string]string {
		answers := map[string]string{extensionsOutput: `["materials"]`}
		for _, area := range ciAreas {
			answers[area] = "false"
		}

		if name != "" {
			answers[name] = answer
		}

		if answer == "" {
			delete(answers, name)
		}

		return answers
	}

	// An answer GitHub dropped skips a job as a false one does.
	for _, name := range append(slices.Clone(ciAreas), extensionsOutput) {
		for _, answer := range []string{"", "maybe"} {
			if green, output := verdict(t, "", "", "skipped", answered(name, answer)); green {
				t.Errorf("the paths job answered %q for %s and the run is green:\n%s", answer, name, output)
			}
		}
	}

	if green, output := verdict(t, "", "", "skipped", answered(extensionsOutput, "[]")); !green {
		t.Errorf("no extension changed and the run is red:\n%s", output)
	}

	for _, rest := range []string{"success", "skipped"} {
		if green, output := verdict(t, "", "", rest, answered("", "")); !green {
			t.Errorf("the other jobs ended as %s and the run is red:\n%s", rest, output)
		}

		for _, id := range needs {
			for _, ending := range []string{"failure", "cancelled", "skipped"} {
				want := ending == "skipped" && id != changesJob && id != repoJob

				green, output := verdict(t, id, ending, rest, answered("", ""))
				if green != want {
					t.Errorf("%s ended as %s, the others as %s: green=%t, want %t. What the script printed:\n%s",
						id, ending, rest, green, want, output)
				}

				if !green && !strings.Contains(output, id+" ended as "+ending) {
					t.Errorf("%s ended as %s and the script does not say so:\n%s", id, ending, output)
				}
			}
		}
	}
}
