package routes

import (
	"encoding/json"
	"net/http"
	"sort"
)

// Code is one error this module answers with. A program that calls the module
// branches on Name. A person reads Title.
type Code struct {
	Name   string
	Status int
	// Title is the English phrase for this code. It never varies.
	Title string
	// Retryable says whether sending the same request again could work.
	Retryable bool
}

// The codes this module answers with.
//
//nolint:gochecknoglobals // the code table; a const cannot hold a struct.
var (
	Invalid = Code{Name: "spaghetti-detection/INVALID", Status: http.StatusUnprocessableEntity,
		Title: "the request could not be read"}
	NotFound = Code{Name: "spaghetti-detection/NOT_FOUND", Status: http.StatusNotFound,
		Title: "there is nothing here with that id"}
	NoPrincipal = Code{Name: "spaghetti-detection/NO_PRINCIPAL", Status: http.StatusForbidden,
		Title: "the request carries no signed-in person"}
	NotReady = Code{Name: "spaghetti-detection/NOT_READY", Status: http.StatusServiceUnavailable,
		Title: "the module is still starting", Retryable: true}
	NoData = Code{Name: "spaghetti-detection/NO_DATA", Status: http.StatusConflict,
		Title: "the module was given no folder to keep its files in"}
	NotAdministrator = Code{Name: "spaghetti-detection/NOT_ADMINISTRATOR", Status: http.StatusForbidden,
		Title: "only an administrator may change the detector"}
	NotOperator = Code{Name: "spaghetti-detection/NOT_OPERATOR", Status: http.StatusForbidden,
		Title: "you may not operate this printer"}
	AccessUnknown = Code{Name: "spaghetti-detection/ACCESS_UNKNOWN", Status: http.StatusServiceUnavailable,
		Title: "the server could not say what you may do", Retryable: true}
	DownloadRunning = Code{Name: "spaghetti-detection/DOWNLOAD_RUNNING", Status: http.StatusConflict,
		Title: "the detector is already being downloaded"}
	StoreFailed = Code{Name: "spaghetti-detection/STORE_FAILED", Status: http.StatusServiceUnavailable,
		Title: "the files of the module could not be read or written", Retryable: true}
)

// Codes answers every code this module can return, sorted by name. The test
// that holds openapi.json to this list reads it.
func Codes() []Code {
	held := []Code{
		Invalid, NotFound, NoPrincipal, NotReady, NoData, NotAdministrator, NotOperator, AccessUnknown,
		DownloadRunning, StoreFailed,
	}

	sort.Slice(held, func(a, b int) bool { return held[a].Name < held[b].Name })

	return held
}

// problem is one error, in the body shape RFC 9457 defines. The client SDK
// reads it: code reaches ApiError.code and detail reaches ApiError.message.
type problem struct {
	Type      string         `json:"type"`
	Status    int            `json:"status"`
	Code      string         `json:"code"`
	Title     string         `json:"title"`
	Detail    string         `json:"detail"`
	Params    map[string]any `json:"params"`
	Retryable bool           `json:"retryable"`
}

// refuse writes one refusal.
func refuse(w http.ResponseWriter, code Code, detail string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(code.Status)

	_ = json.NewEncoder(w).Encode(problem{ //nolint:errchkjson // the caller has gone when this fails.
		Type: "about:blank", Status: code.Status, Code: code.Name, Title: code.Title,
		Detail: detail, Params: map[string]any{}, Retryable: code.Retryable,
	})
}

// answer writes a JSON body.
func answer(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)

	_ = json.NewEncoder(w).Encode(value) //nolint:errchkjson // the caller has gone when this fails.
}
