package detector

// File is one part of a detector: where it is downloaded from, and what it
// has to be.
type File struct {
	URL    string
	Size   int64
	SHA256 string
}

// Release is one version of a detector, with what a person is told before the
// download.
type Release struct {
	Name    string
	Version string
	Author  string
	License string
	// Home is the page of the project, and Terms the text of its license.
	Home  string
	Terms string

	Main   File
	Screen File
	Verify File
	// PassFrom is the least sureness of the screening model that passes a
	// part of a picture on to the main one.
	PassFrom float32
}

// Size is how much a download of the release fetches.
func (r Release) Size() int64 { return r.Main.Size + r.Screen.Size + r.Verify.Size }

// files are the parts of the release, in the order they are downloaded.
func (r Release) files() []File { return []File{r.Screen, r.Main, r.Verify} }

// printGuard is where the models are published, at one commit, so that the
// address always answers the same bytes.
const printGuard = "https://raw.githubusercontent.com/oliverbravery/PrintGuard/" +
	"a88106d8f0a2779e5267d6d9718d855b3e7b5352/models/standard/"

// What the files of the release weigh. Two of them are one network with other
// weights, so they weigh the same.
const (
	modelBytes  = 20_779_219
	screenBytes = 9_959_841
)

// PrintGuard is the detector this module uses: the Standard models of
// PrintGuard 3.2 by Oliver Bravery.
//
// This module holds no copy of them. They are published under the AGPL-3.0 or
// a commercial license of the author, so an administrator downloads them onto
// the server and is shown the license before.
func PrintGuard() Release {
	return Release{
		Name:    "PrintGuard Standard",
		Version: "3.2.0",
		Author:  "Oliver Bravery",
		License: "AGPL-3.0-only",
		Home:    "https://github.com/oliverbravery/PrintGuard",
		Terms:   "https://github.com/oliverbravery/PrintGuard/blob/v3.2.0/models/LICENSE.md",
		Main: File{
			URL:    printGuard + "model.onnx",
			Size:   modelBytes,
			SHA256: "6a6c64c4179fdb6c4a9d451ccefceed09925554c3571368786b8fa5cfa30817b",
		},
		Screen: File{
			URL:    printGuard + "screen.onnx",
			Size:   screenBytes,
			SHA256: "7386a1cc9d506a7e2d37a6dddc1a50a95aa0d2cb947f1701ff35461d105367b2",
		},
		Verify: File{
			URL:    printGuard + "verify.onnx",
			Size:   modelBytes,
			SHA256: "794155073c7229f656cb9875f3f556f58f3ae4a290f9e5cee7504808ecc153a3",
		},
		PassFrom: -0.9619061088562012,
	}
}
