package generic

import (
	"github.com/prusa3d/prusa-connect/adapters/camera/streamstill"
	"github.com/prusa3d/prusa-connect/sdk/cameraapi"
)

// StillsFrom makes the stills of camera's stream come from stream, which
// stands in for the camera. It is false when camera takes no stills from its
// stream.
func StillsFrom(camera cameraapi.Camera, stream streamstill.Stream) bool {
	c, ok := camera.(*Camera)
	if !ok || c.fromStream == nil {
		return false
	}

	fromStream, err := streamstill.New(stream)
	if err != nil {
		return false
	}

	c.fromStream = fromStream

	return true
}
