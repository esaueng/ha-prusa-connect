// A module that looks at the stored camera pictures of a running print and
// raises an alert when they look like a failed one.
//
// It carries its own go.mod so that it builds the way a module from somebody
// else's repository builds: against the published sdk alone, outside the
// core's Go module.
//
// Until the sdk is tagged, the replace below binds it to the checkout beside
// this directory. A released module requires a published version and carries no
// replace.
module github.com/esaueng/spaghetti-detection

go 1.26.12

require (
	github.com/google/uuid v1.6.0
	github.com/prusa3d/prusa-connect/sdk v0.0.0-00010101000000-000000000000
)

replace github.com/prusa3d/prusa-connect/sdk => ../../sdk
