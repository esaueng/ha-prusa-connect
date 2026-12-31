package vision

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"testing"

	"github.com/esaueng/spaghetti-detection/internal/onnx"
)

// patterned is a picture with detail in every pixel. The test of the resize
// draws the same one in Pillow.
func patterned(width, height int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, width, height))

	for y := range height {
		for x := range width {
			img.SetRGBA(x, y, color.RGBA{
				R: uint8((x*x*3 + y*7) % 256), G: uint8((x*11 + y*y) % 256), B: uint8(x * y % 256), A: 255,
			})
		}
	}

	return img
}

// The digests are of Image.resize with BILINEAR in Pillow 13, which is how
// the pictures the models learned from were made.
func TestAResizeGivesTheBytesPillowGives(t *testing.T) {
	t.Parallel()

	r := rasterOf(patterned(97, 61))

	for _, want := range []struct {
		width, height int
		digest        string
	}{
		{41, 26, "bc7431460e019ecb02aa6f18a962c55b55da7f39da1e01885e58068ed3fc2608"},
		{97, 20, "7508ad9ecac22f0e4eb72187bdbd3ad411b3c71eae5398ab9963902306c10a71"},
		{30, 61, "e10b7b5f5f2f088c5b29ad76d0c48c3bc2e4e748261a73ee0f5189c4369e192c"},
		{200, 133, "d794cc83a5881d75e2ec0027a780312f2d389c79bc68ecc09dc002c830498e07"},
	} {
		sum := sha256.Sum256(r.resize(want.width, want.height).pixels)
		if got := hex.EncodeToString(sum[:]); got != want.digest {
			t.Errorf("%dx%d gives %s", want.width, want.height, got)
		}
	}
}

func TestTheSquaresCoverThePicture(t *testing.T) {
	t.Parallel()

	for _, c := range []struct{ width, height, squares int }{
		{100, 100, 1}, {1920, 1080, 2}, {1080, 1920, 2}, {640, 480, 2}, {300, 100, 4},
	} {
		got := squares(rasterOf(patterned(c.width, c.height)))
		if len(got) != c.squares {
			t.Errorf("%dx%d is cut into %d squares and not %d", c.width, c.height, len(got), c.squares)
		}

		side := min(c.width, c.height)
		for _, s := range got {
			if s.width != side || s.height != side {
				t.Errorf("a square of %dx%d is %dx%d", c.width, c.height, s.width, s.height)
			}
		}

		// The last pixel of the picture is the last one of the last square.
		whole, last := rasterOf(patterned(c.width, c.height)).pixels, got[len(got)-1].pixels
		if !bytes.Equal(whole[len(whole)-channels:], last[len(last)-channels:]) {
			t.Errorf("the squares of %dx%d stop before its edge", c.width, c.height)
		}
	}
}

// answers is a model that gives fixed answers, one after the other, and
// notes the sizes it was asked about.
type answers struct {
	give  [][]float32
	sizes [][]int
}

func (a *answers) Run(_ context.Context, in *onnx.Tensor) (*onnx.Tensor, error) {
	a.sizes = append(a.sizes, in.Shape)
	out := a.give[0]
	a.give = a.give[1:]

	return &onnx.Tensor{Shape: []int{len(out)}, Floats: out}, nil
}

// A picture of 16:9 is two squares. The first is not passed on, so the main
// model sees the second alone, and its answer is the score.
func TestTheScoreIsTheWorstSquareTheScreenPassesOn(t *testing.T) {
	t.Parallel()

	screen := &answers{give: [][]float32{{0.1, -3}, {0.9, 2}}}
	main := &answers{give: [][]float32{{0.75}}}

	got, err := Scorer{Main: main, Screen: screen, PassFrom: -1}.Score(t.Context(), patterned(1280, 720))
	if err != nil || got != 0.75 {
		t.Fatalf("the score is %v %v", got, err)
	}

	if len(screen.sizes) != 2 || screen.sizes[0][2] != screenSide || len(main.sizes) != 1 ||
		main.sizes[0][3] != mainSide {
		t.Fatalf("the models saw %v and %v", screen.sizes, main.sizes)
	}
}

func TestASliverIsNoPicture(t *testing.T) {
	t.Parallel()

	for _, size := range [][2]int{{40, 40}, {1000, 100}} {
		if _, err := (Scorer{}).Score(t.Context(), patterned(size[0], size[1])); !errors.Is(err, ErrPicture) {
			t.Errorf("a picture of %v answered %v", size, err)
		}
	}
}

func TestAnAnswerOutsideTheScaleIsRefused(t *testing.T) {
	t.Parallel()

	for _, bad := range [][]float32{{1.5}, {-0.1}, {0.2, 0.3}} {
		verify := &answers{give: [][]float32{bad}}
		if _, err := (Scorer{Verify: verify}).Confirm(
			t.Context(),
			patterned(100, 100),
		); !errors.Is(
			err,
			onnx.ErrShape,
		) {
			t.Errorf("the answer %v gave %v", bad, err)
		}
	}
}

func TestDecodeReadsWhatACameraStores(t *testing.T) {
	t.Parallel()

	var asJPEG, asPNG bytes.Buffer
	if err := errors.Join(
		jpeg.Encode(&asJPEG, patterned(64, 48), nil),
		png.Encode(&asPNG, patterned(64, 48)),
	); err != nil {
		t.Fatal(err)
	}

	for name, data := range map[string][]byte{"jpeg": asJPEG.Bytes(), "png": asPNG.Bytes()} {
		img, err := Decode(data)
		if err != nil || img.Bounds().Dx() != 64 || img.Bounds().Dy() != 48 {
			t.Errorf("%s: %v %v", name, img, err)
		}
	}

	if _, err := Decode([]byte("<html>")); !errors.Is(err, ErrFormat) {
		t.Errorf("a page answered %v", err)
	}

	// The size a file claims is refused before anything is unpacked.
	huge := asPNG.Bytes()
	copy(huge[16:24], []byte{0, 1, 0, 0, 0, 1, 0, 0})

	if _, err := Decode(huge); !errors.Is(err, ErrFormat) {
		t.Errorf("a picture of 65536 by 65536 answered %v", err)
	}
}

func TestAShownPictureFitsAPage(t *testing.T) {
	t.Parallel()

	data, err := Shown(patterned(2560, 1440))
	if err != nil {
		t.Fatal(err)
	}

	img, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil || img.Bounds().Dx() != shownSide || img.Bounds().Dy() != 720 {
		t.Fatalf("it is %v %v", img.Bounds(), err)
	}
}
