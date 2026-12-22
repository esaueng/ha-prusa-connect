package jobs

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/prusa3d/threemf/threemf"

	"github.com/prusa3d/prusa-connect/sdk/storageapi"

	"github.com/prusa3d/server-slicing/internal/gcodemeta"
	"github.com/prusa3d/server-slicing/internal/install"
	"github.com/prusa3d/server-slicing/internal/options"
	"github.com/prusa3d/server-slicing/internal/project"
	"github.com/prusa3d/server-slicing/internal/runner"
	"github.com/prusa3d/server-slicing/internal/settings"
)

// failure is a job that failed for a reason a person reads.
type failure struct {
	problem Problem
}

func (f *failure) Error() string { return string(f.problem.Code) + ": " + f.problem.Message }

func fail(code Code, format string, args ...any) error {
	return &failure{problem: Problem{Code: code, Message: fmt.Sprintf(format, args...)}}
}

// work runs one job from the queue to its end.
func (m *Manager) work(parent context.Context, id string) {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()

	m.mu.Lock()

	job, found := m.jobs[id]
	if !found || job.State != Queued {
		m.mu.Unlock()

		return
	}

	now := m.deps.Now().UTC()
	job.State = Running
	job.StartedAt = &now
	job.Step = "reading the project"
	job.Stage = StageReading
	m.cancels[id] = cancel
	m.touch(job)
	held := *job
	m.mu.Unlock()

	m.save()

	dir := filepath.Join(m.dir, workDir, id)

	result, err := m.slice(ctx, held, dir)

	// The job's files go before it reads as ended, so a page that sees it end
	// finds nothing of it left on disk. The result is in the storage.
	_ = os.RemoveAll(dir)         // scratch files; nothing reads them again
	_ = os.Remove(m.uploadOf(id)) // an uploaded project is kept only until its job ends

	m.mu.Lock()
	delete(m.cancels, id)

	byPerson := m.canceled[id]
	delete(m.canceled, id)

	switch {
	case err == nil:
		job.Result = result
		m.finish(job, Done, nil)
	case byPerson:
		m.finish(job, Canceled, nil)
	case ctx.Err() != nil:
		m.finish(job, Failed, &Problem{Code: CodeInterrupted, Message: "the module stopped while the job was running"})
	default:
		m.finish(job, Failed, problemOf(err))
		m.deps.Log.InfoContext(parent, "a slicing job failed", "job", id, "code", job.Error.Code, "error", err.Error())
	}

	m.mu.Unlock()

	m.save()
}

// problemOf is what a person reads about err.
func problemOf(err error) *Problem {
	if known, ok := errors.AsType[*failure](err); ok {
		problem := known.problem

		return &problem
	}

	if ran, ok := errors.AsType[*runner.RunError](err); ok {
		code := CodeSlicerFailed

		switch {
		case errors.Is(err, runner.ErrNothingToPrint):
			code = CodeNothingToPrint
		case errors.Is(err, runner.ErrNoOutput):
			code = CodeNoOutput
		case errors.Is(err, runner.ErrTimeout):
			code = CodeTimeout
		case errors.Is(err, runner.ErrMemory):
			code = CodeMemory
		}

		return &Problem{Code: code, Message: ran.Reason.Error(), Log: ran.Log}
	}

	return &Problem{
		Code:    CodeInternalFailure,
		Message: "the module failed while slicing. The server's log has the reason",
	}
}

// slice does the work of one job and answers its result.
func (m *Manager) slice(ctx context.Context, job Job, dir string) (*Result, error) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, fmt.Errorf("make the job's directory: %w", err)
	}

	input, err := m.fetch(ctx, job, dir)
	if err != nil {
		return nil, err
	}

	m.step(job.ID, 0, StagePreparing, "preparing the project", "")

	prepared, config, err := m.prepare(ctx, job, input, dir)
	if err != nil {
		return nil, err
	}

	chosen, err := m.chooseSlicer(job.Slicer, job.configured(), prepared.Major())
	if err != nil {
		if job.configured() {
			return nil, fail(CodeNoSlicer, "%s", stlSlicerRequired)
		}

		return nil, chooseFailure(err, prepared)
	}

	release := m.deps.Slicers.Acquire(chosen.Name())
	defer release()

	m.step(job.ID, 0, StageStarting, "starting PrusaSlicer", chosen.Name())

	ran, err := m.deps.Run(ctx, runner.Spec{
		Binary:        chosen.Binary,
		Args:          chosen.Args,
		Input:         prepared.Path,
		Dir:           filepath.Join(dir, "slicer"),
		Config:        config,
		KeepPlacement: job.KeepPlacement,
		Format:        job.Format,
		Threads:       m.limits.Threads,
		Timeout:       m.limits.Timeout,
		MemoryBytes:   m.limits.MemoryBytes,
	}, func(percent int, step string) { m.step(job.ID, percent, StageSlicing, step, "") })
	if err != nil {
		return nil, err
	}

	meta, err := gcodemeta.Read(ran.Output)
	if err != nil {
		m.deps.Log.WarnContext(
			ctx,
			"the G-code the slicer wrote could not be read for its details",
			"job",
			job.ID,
			"error",
			err,
		)
	}

	ran, pictured, pictureWarnings := picture(ran, meta, input, config, dir)
	if pictured {
		// The pictures are read back from the file the printer receives.
		if read, readErr := gcodemeta.Read(ran.Output); readErr == nil {
			meta.Thumbnails = read.Thumbnails
		}
	}

	if job.configured() && !job.stl() {
		if err = everyObjectPrinted(meta.Labels, prepared, job.settingsName()); err != nil {
			return nil, err
		}
	}

	m.step(job.ID, runner.Finished, StageWriting, "writing the G-code", "")

	written, err := m.deliver(ctx, job, ran)
	if err != nil {
		return nil, err
	}

	result := &Result{
		Storage: job.Output.Storage, Path: written.Path, Size: written.Size, SHA256: written.SHA256,
		Format: ran.Format, Slicer: chosen.Name(),
		DurationMS: ran.Duration.Milliseconds(), PeakMemoryBytes: ran.PeakBytes,
		EstimatedSeconds: meta.EstimatedSeconds, FilamentMM: meta.FilamentMM, FilamentG: meta.FilamentG,
		FilamentType: meta.FilamentType, PrinterModel: meta.PrinterModel, NozzleMM: meta.NozzleMM,
		LayerHeightMM: meta.LayerHeightMM, Objects: objectsOf(meta.Objects, prepared),
		Thumbnails: meta.Thumbnails,
	}

	if result.Thumbnails == nil {
		result.Thumbnails = []gcodemeta.Thumbnail{}
	}

	if prepared.Warning != "" {
		result.Warnings = append(result.Warnings, prepared.Warning)
	}

	result.Warnings = append(result.Warnings, pictureWarnings...)

	if job.Format != "" && job.Format != ran.Format {
		result.Warnings = append(result.Warnings, fmt.Sprintf(
			"%s was asked for and PrusaSlicer %s wrote %s", job.Format, chosen.Name(), ran.Format))
	}

	return result, nil
}

func (m *Manager) prepare(ctx context.Context, job Job, input, dir string) (project.Prepared, string, error) {
	var config string

	if job.configured() {
		written, err := m.writeProfile(ctx, job, dir)
		if err != nil {
			return project.Prepared{}, "", err
		}

		config = written

		if job.stl() {
			return project.Prepared{Path: input}, config, nil
		}
	}

	var (
		prepared project.Prepared
		err      error
	)

	if job.configured() {
		prepared, err = project.ForProfile(ctx, input, filepath.Join(dir, "prepared.3mf"), threemf.Limits{})
	} else {
		prepared, err = m.deps.Preparer.Prepare(ctx, input, filepath.Join(dir, "prepared.3mf"), job.Selection)
	}

	var (
		foreign     *project.NotPrusaSlicerError
		risky       *project.UnsafeSettingsError
		unprintable *project.UnprintableError
		painted     *threemf.PaintError
	)

	switch {
	case errors.As(err, &painted):
		err = fail(CodeNotAProject, "%s", painted.Error())
	case errors.As(err, &unprintable):
		err = fail(CodeSelection, "%s", unprintable.Error())
	case errors.As(err, &foreign):
		err = fail(CodeNotPrusaSlicer, "%s", foreign.Error())
	case errors.As(err, &risky):
		err = fail(CodeNotAProject, "%s", risky.Error())
	case errors.Is(err, project.ErrNotAProject):
		err = fail(CodeNotAProject, "the file is not a 3MF project this module reads")
	case errors.Is(err, project.ErrSelection) && job.Selection.Whole():
		err = fail(CodeNothingToPrint, "no printable object stands whole on the first bed: %s", err.Error())
	case errors.Is(err, project.ErrSelection):
		err = fail(CodeSelection, "%s", err.Error())
	}

	if err == nil && job.configured() {
		err = checkObjectSettings(ctx, prepared.Path)
	}

	return prepared, config, err
}

// writeProfile writes the saved profile the job names, with the job's
// settings over it, into the job's directory and answers its path. The
// command line loads it after the project, so for every key it names it wins
// over the project's own Slic3r_PE.config. An object's own settings win over
// both.
func (m *Manager) writeProfile(ctx context.Context, job Job, dir string) (string, error) {
	profile, err := m.configOf(ctx, job)
	if err != nil {
		return "", err
	}

	switch {
	case !job.stl():
		profile = settings.ForProject(profile, job.Settings)
	case job.Settings != nil:
		profile = job.Settings.Apply(profile)
	}

	config := filepath.Join(dir, "profile.ini")
	if err = os.WriteFile(config, []byte(profile), 0o600); err != nil {
		return "", fmt.Errorf("write the STL profile: %w", err)
	}

	return config, nil
}

// checkObjectSettings refuses a project whose objects or parts name a
// setting PrusaSlicer does not read there, or a value it does not read.
// PrusaSlicer stops reading such a project with a message that names
// neither the object nor the setting.
func checkObjectSettings(ctx context.Context, path string) error {
	file, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("open the prepared project: %w", err)
	}

	defer func() { _ = file.Close() }() // read-only

	info, err := file.Stat()
	if err != nil {
		return fmt.Errorf("open the prepared project: %w", err)
	}

	objects, err := threemf.ModelSettings(ctx, file, info.Size(), threemf.Limits{})
	if err != nil {
		return fail(CodeNotAProject, "the settings of the project's objects do not read: %s", err.Error())
	}

	for _, object := range objects {
		if err = checkObject(object); err != nil {
			return err
		}
	}

	return nil
}

// checkObject holds the settings of one object and of each of its parts to
// PrusaSlicer's definitions.
func checkObject(object threemf.ObjectSettings) error {
	for _, setting := range object.Settings {
		if err := options.Check(options.OnObject, setting.Key, setting.Value); err != nil {
			return settingFailure(object.Name, err)
		}
	}

	for _, part := range object.Parts {
		if len(part.Settings) > 0 && !settingsApply(part.Type) {
			return fail(CodeSettingInvalid, "the %s %q of the object %q has settings, and PrusaSlicer "+
				"reads settings only on model parts and modifiers", part.Type, part.Name, object.Name)
		}

		for _, setting := range part.Settings {
			if err := options.Check(options.OnPart, setting.Key, setting.Value); err != nil {
				return settingFailure(object.Name+" / "+part.Name, err)
			}
		}
	}

	return nil
}

// everyObjectPrinted refuses the G-code of a project sliced with a profile
// when it labels fewer object copies than the project prints. PrusaSlicer
// leaves out a copy that is not printable, such as one outside the
// profile's print volume, and still writes the rest. It labels every copy of
// an object with a model part, so the counts are compared; the names it
// gives are its own and are not matched.
func everyObjectPrinted(labels int, prepared project.Prepared, slicedWith string) error {
	want := prepared.Labelled()
	if labels >= want {
		return nil
	}

	code := CodeSelection
	if labels == 0 {
		code = CodeNothingToPrint
	}

	return fail(code, "the G-code labels %d of the project's %d objects (%s). An object it leaves out may stand "+
		"outside the print volume of %s", labels, want,
		strings.Join(quoted(prepared.Names()), ", "), slicedWith)
}

func quoted(names []string) []string {
	out := make([]string, len(names))
	for i, name := range names {
		out[i] = fmt.Sprintf("%q", name)
	}

	return out
}

// settingsApply reports whether PrusaSlicer reads the settings of a part of
// this type. A negative volume and a support tool change no region.
func settingsApply(kind threemf.PartType) bool {
	return kind == threemf.PartModel || kind == threemf.PartModifier
}

func settingFailure(where string, err error) error {
	return fail(CodeSettingInvalid, "the object %q: %s", where,
		strings.TrimPrefix(err.Error(), options.ErrSetting.Error()+": "))
}

func chooseFailure(err error, prepared project.Prepared) error {
	switch {
	case errors.Is(err, install.ErrTooOld):
		return fail(CodeSlicerTooOld, "the project was saved by %s, and %s", prepared.Application(), err.Error())
	default:
		return fail(CodeNoSlicer, "%s", err.Error())
	}
}

// stl reports a job that slices an STL file, which needs a saved profile
// and is never read as a project.
func (j Job) stl() bool {
	return strings.EqualFold(path.Ext(j.Source.Name()), ".stl")
}

// fetch puts the project into the job's directory. A project in a storage is
// read as the module, once the server said the person may still read it.
func (m *Manager) fetch(ctx context.Context, job Job, dir string) (string, error) {
	input := filepath.Join(dir, "input.3mf")
	if job.stl() {
		input = filepath.Join(dir, "input.stl")
	}
	if job.Source.Upload != "" {
		upload := m.uploadOf(job.ID)
		if !job.stl() {
			return upload, nil
		}
		if err := os.Rename(upload, input); err != nil {
			return "", fmt.Errorf("prepare the uploaded STL: %w", err)
		}

		return input, nil
	}

	if may, err := m.may(ctx, job.By, "read_storage"); err != nil || !may {
		return "", fail(CodeSourceDenied, "the person who asked for the job may no longer read the storage %s",
			job.Source.Storage)
	}

	file, err := os.OpenFile(input, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", fmt.Errorf("make the project file: %w", err)
	}

	err = m.copyFrom(ctx, job.Source, file)
	if closeErr := file.Close(); err == nil && closeErr != nil {
		err = fmt.Errorf("write the project file: %w", closeErr)
	}

	if err != nil {
		return "", err
	}

	return input, nil
}

// copyFrom walks a file in a storage in the largest ranges the host serves.
func (m *Manager) copyFrom(ctx context.Context, source Source, into *os.File) error {
	var offset int64

	for {
		chunk, err := m.deps.Files.Read(ctx, storageapi.ReadParams{
			Storage: source.Storage, Path: source.Path, Offset: offset, Length: storageapi.MaxReadBytes,
		})

		switch {
		case errors.Is(err, storageapi.ErrNoFile):
			return fail(
				CodeSourceNotFound,
				"the project %s is no longer in the storage %s",
				source.Path,
				source.Storage,
			)
		case errors.Is(err, storageapi.ErrDenied):
			return fail(
				CodeSourceDenied,
				"the module may not read the storage %s. An administrator grants it read_storage",
				source.Storage,
			)
		case err != nil:
			return fmt.Errorf("read the project: %w", err)
		}

		if chunk.Size > m.limits.MaxInputBytes {
			return fail(
				CodeSourceTooLarge,
				"the project is %d bytes and the limit is %d",
				chunk.Size,
				m.limits.MaxInputBytes,
			)
		}

		if _, err = into.Write(chunk.Data); err != nil {
			return fmt.Errorf("write the project file: %w", err)
		}

		offset += int64(len(chunk.Data))

		if chunk.EOF || len(chunk.Data) == 0 {
			return nil
		}
	}
}

// deliver writes the G-code into the storage, as the module, once the server
// said the person may still write there.
func (m *Manager) deliver(ctx context.Context, job Job, ran runner.Result) (storageapi.Written, error) {
	target := OutputPath(job.Output, ran.Format)

	if may, err := m.may(ctx, job.By, "write_storage"); err != nil || !may {
		return storageapi.Written{}, fail(CodeOutputDenied,
			"the person who asked for the job may no longer write into the storage %s", job.Output.Storage)
	}

	if !job.Overwrite {
		_, err := m.deps.Files.Stat(ctx, storageapi.StatParams{Storage: job.Output.Storage, Path: target})

		switch {
		case err == nil:
			return storageapi.Written{}, &failure{problem: Problem{
				Code: CodeOutputExists,
				Message: fmt.Sprintf("%s is in the storage %s already. Ask to overwrite it, or name another file",
					target, job.Output.Storage),
				Existing: &File{Storage: job.Output.Storage, Path: target},
			}}
		case !errors.Is(err, storageapi.ErrNoFile):
			return storageapi.Written{}, fail(CodeOutputFailed, "the module could not check whether %s exists: %s",
				target, err.Error())
		}
	}

	file, err := os.Open(ran.Output)
	if err != nil {
		return storageapi.Written{}, fmt.Errorf("open the G-code: %w", err)
	}

	defer func() { _ = file.Close() }() // read-only

	written, err := m.write(ctx, job.ID, storageapi.WriteParams{
		Storage: job.Output.Storage, Path: target, Size: ran.Size,
	}, file)

	switch {
	case errors.Is(err, storageapi.ErrDenied):
		return storageapi.Written{}, fail(
			CodeOutputDenied,
			"the module may not write into the storage %s. An administrator grants it write_storage",
			job.Output.Storage,
		)
	case err != nil:
		return storageapi.Written{}, fail(CodeOutputFailed, "the G-code could not be written into the storage %s: %s",
			job.Output.Storage, err.Error())
	}

	return written, nil
}

// write puts the G-code of a job into its file, and marks the job whose file
// that was. Two jobs may write one file. They take turns, so the one that
// wrote last is the one with no mark.
func (m *Manager) write(
	ctx context.Context, id string, params storageapi.WriteParams, body io.Reader,
) (storageapi.Written, error) {
	file := File{Storage: params.Storage, Path: params.Path}

	mine, err := m.turn(ctx, file)
	if err != nil {
		return storageapi.Written{}, err
	}

	// The storage does not say when the new bytes took the place of the old, so
	// the old ones count until the write began.
	began := m.deps.Now().UTC()

	written, err := m.deps.Files.Write(ctx, params, body)
	if err == nil {
		if written.Path == "" {
			written.Path = params.Path
		}

		m.markWritten(id, File{Storage: params.Storage, Path: written.Path}, began)
	}

	m.mu.Lock()
	delete(m.writing, file)
	close(mine)
	m.mu.Unlock()

	return written, err //nolint:wrapcheck // the caller tells the refusals of a storage apart.
}

// markWritten records that the job with this id wrote the file in a write that
// began then, over the file of every job that wrote it before.
func (m *Manager) markWritten(id string, file File, began time.Time) {
	replaced := false

	m.mu.Lock()

	for _, other := range m.jobs {
		if other.wrote == file && other.ReplacedAt == nil {
			other.ReplacedAt = &began
			replaced = true
		}
	}

	if job, found := m.jobs[id]; found {
		job.wrote = file
	}

	m.mu.Unlock()

	// The file is another one now, whatever becomes of this job.
	if replaced {
		m.save()
	}
}

// turn waits until no other job writes the file. The caller closes the channel
// once it has written.
func (m *Manager) turn(ctx context.Context, file File) (chan struct{}, error) {
	for {
		m.mu.Lock()

		busy, held := m.writing[file]
		if !held {
			mine := make(chan struct{})
			m.writing[file] = mine
			m.mu.Unlock()

			return mine, nil
		}

		m.mu.Unlock()

		select {
		case <-busy:
		case <-ctx.Done():
			return nil, fmt.Errorf("wait for another job to write %s: %w", file.Path, ctx.Err())
		}
	}
}

// markReplaced marks the jobs of a version that did not. They say when each of
// them ran and not when it wrote, so a job keeps its file only when each other
// one that wrote it had ended before this one started. Two that ran at once are
// both marked: which of them wrote last is not known. A file a job of this
// version wrote has one job without a mark, and nothing changes.
func markReplaced(held []*Job) {
	open := map[File][]*Job{}

	for _, job := range held {
		if job.wrote != (File{}) && job.FinishedAt != nil && job.ReplacedAt == nil {
			open[job.wrote] = append(open[job.wrote], job)
		}
	}

	for _, sharing := range open {
		for _, job := range sharing {
			for _, other := range sharing {
				if other == job || other.FinishedAt.Before(startOf(job)) {
					continue
				}

				if from := startOf(other); job.ReplacedAt == nil || from.Before(*job.ReplacedAt) {
					job.ReplacedAt = &from
				}
			}
		}
	}
}

// startOf is when the job began to run.
func startOf(job *Job) time.Time {
	if job.StartedAt == nil {
		return job.CreatedAt
	}

	return *job.StartedAt
}

// step records how far a running job is. A percent of -1 keeps the last one.
func (m *Manager) step(id string, percent int, stage Stage, step, slicer string) {
	m.mu.Lock()
	defer m.mu.Unlock()

	job, found := m.jobs[id]
	// A job a person canceled stays in the stage that says so.
	if !found || job.State != Running || job.Stage == StageStopping {
		return
	}

	before := markOf(job)

	if percent >= 0 {
		job.Progress = percent
	}

	job.Stage = stage

	if step != "" {
		job.Step = step
	}

	if slicer != "" {
		job.Slicer = slicer
	}

	if markOf(job) != before {
		m.touch(job)
	}
}

// mark is what a reader of a running job sees move.
type mark struct {
	progress     int
	stage        Stage
	step, slicer string
}

func markOf(job *Job) mark { return mark{job.Progress, job.Stage, job.Step, job.Slicer} }

// objectsOf is the objects the G-code labels, each with the build item it
// came from when the project accounts for it.
func objectsOf(labels []threemf.LabelledObject, prepared project.Prepared) []Object {
	matched := prepared.Labels(labels)
	out := make([]Object, 0, len(labels))

	for _, label := range labels {
		held := Object{ID: label.ID, Name: label.Name, Polygon: label.Polygon}

		if match, ok := matched[label.ID]; ok {
			item, instance := match.Item, match.Instance
			held.Item, held.Instance = &item, &instance
		}

		out = append(out, held)
	}

	return out
}
