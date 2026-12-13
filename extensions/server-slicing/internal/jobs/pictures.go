package jobs

import (
	"archive/zip"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/prusa3d/server-slicing/internal/gcodemeta"
	"github.com/prusa3d/server-slicing/internal/runner"
	"github.com/prusa3d/server-slicing/internal/thumbnails"
)

// picture writes the plate's pictures into the G-code a run wrote, when the
// project carries them and the slicer wrote none. The sizes are the
// thumbnails setting of the config the job wrote, or else of the project.
// The pictures are something to show, never something to print, so a
// problem with them is a warning on the result and never a failed job.
// written reports a copy of the G-code with the pictures in it.
func picture(
	ran runner.Result,
	meta gcodemeta.Meta,
	input, config, dir string,
) (_ runner.Result, written bool, warnings []string) {
	if len(meta.Thumbnails) > 0 || !strings.EqualFold(filepath.Ext(input), ".3mf") {
		return ran, false, nil
	}

	project, err := zip.OpenReader(input)
	if err != nil {
		return ran, false, nil
	}

	defer func() { _ = project.Close() }() // read-only

	setting, format := "", ""
	if config != "" {
		if file, openErr := os.Open(config); openErr == nil {
			setting, format = thumbnails.Setting(file)
			_ = file.Close() // read-only
		}
	}

	if setting == "" {
		setting, format = thumbnails.ProjectSetting(&project.Reader)
	}

	sizes := thumbnails.Parse(setting, format)
	if len(sizes) == 0 {
		return ran, false, nil
	}

	pictures, missing, err := thumbnails.FromProject(&project.Reader, sizes)

	switch {
	case err != nil:
		return ran, false, []string{"the pictures of the plate were not written into the G-code: " + err.Error()}
	case len(pictures) == 0:
		// A project saved by another program carries none, and the G-code
		// stays as PrusaSlicer wrote it.
		return ran, false, nil
	}

	copied, err := writePictures(ran, pictures, dir)
	if err != nil {
		return ran, false, []string{"the pictures of the plate were not written into the G-code: " + err.Error()}
	}

	for _, size := range missing {
		warnings = append(warnings, fmt.Sprintf(
			"the printer preset asks for a %dx%d picture and the project carries none", size.Width, size.Height))
	}

	return copied, true, warnings
}

// writePictures writes a copy of the run's G-code with the pictures in it, and
// answers the run with that copy as its output.
func writePictures(ran runner.Result, pictures []thumbnails.Picture, dir string) (runner.Result, error) {
	source, err := os.Open(ran.Output)
	if err != nil {
		return ran, err
	}

	defer func() { _ = source.Close() }() // read-only

	name := filepath.Join(dir, "pictured"+ran.Format.Extension())

	into, err := os.Create(name)
	if err != nil {
		return ran, err
	}

	if ran.Format == runner.Binary {
		err = thumbnails.WriteBinary(source, into, pictures)
	} else {
		err = thumbnails.WriteText(source, into, pictures)
	}

	// A full disk is reported at the close of a write, on some file systems
	// there alone.
	if closeErr := into.Close(); err == nil {
		err = closeErr
	}

	if err != nil {
		return ran, errors.Join(err, os.Remove(name))
	}

	info, err := os.Stat(name)
	if err != nil {
		return ran, err
	}

	ran.Output, ran.Size = name, info.Size()

	return ran, nil
}
