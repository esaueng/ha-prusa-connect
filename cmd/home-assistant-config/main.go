// Command home-assistant-config prepares the persisted Home Assistant server configuration.
package main

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/prusa3d/prusa-connect/internal/app/config"
	"github.com/prusa3d/prusa-connect/internal/app/resource"
	"github.com/prusa3d/prusa-connect/internal/kernel/atomicfile"
	"github.com/prusa3d/prusa-connect/internal/kernel/ref"
)

const (
	privateFileMode = 0o600
	yamlIndent      = 2
)

func main() {
	if err := addRecordDatabase("config.yaml", "/usr/local/share/ha-prusa-connect/server.yaml"); err != nil {
		fmt.Fprintln(os.Stderr, "Prepare the Home Assistant server configuration:", err)
		os.Exit(1)
	}
}

func addRecordDatabase(path, defaults string) error {
	core, err := config.Load(path)
	if err != nil {
		return err
	}

	doc, err := resource.Load(resource.Paths{File: path, Overlay: core.Overlay})
	if err != nil {
		return err
	}
	if declaresDatabase(doc) {
		return nil
	}

	target, err := filepath.EvalSymlinks(path)
	if err != nil {
		return err
	}
	original, err := os.ReadFile(target)
	if err != nil {
		return err
	}

	root, err := readMapping(original)
	if err != nil {
		return err
	}
	resources := mappingValue(root, "resources")
	if resources != nil {
		var kinds map[string]yaml.Node
		if err = resources.Decode(&kinds); err != nil {
			return err
		}
		if _, declared := kinds["db"]; declared {
			return nil
		}
	}

	template, err := os.ReadFile(defaults)
	if err != nil {
		return err
	}
	seed, err := readMapping(template)
	if err != nil {
		return err
	}
	db := mappingValue(mappingValue(seed, "resources"), "db")
	if db == nil {
		return errors.New("the app defaults must declare resources.db")
	}

	if resources == nil {
		resources = &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
		root.Content = append(root.Content, yamlKey("resources"), resources)
	}
	if resources.Kind == yaml.AliasNode {
		*resources = *resources.Alias
		resources.Anchor = ""
		resources.Content = append([]*yaml.Node(nil), resources.Content...)
	}
	resources.Kind, resources.Tag, resources.Value = yaml.MappingNode, "!!map", ""
	resources.Content = append(resources.Content, yamlKey("db"), db)

	var output bytes.Buffer
	encoder := yaml.NewEncoder(&output)
	encoder.SetIndent(yamlIndent)
	if err = encoder.Encode(root); err != nil {
		return err
	}
	if err = encoder.Close(); err != nil {
		return err
	}

	return replaceConfig(target, original, output.Bytes())
}

func replaceConfig(path string, original, next []byte) error {
	staged, err := atomicfile.Stage(path, next, privateFileMode)
	if err != nil {
		return err
	}
	defer func() { _ = staged.Discard() }()

	current, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if !bytes.Equal(current, original) {
		return errors.New("the server configuration changed while preparing the record database")
	}

	return staged.Commit()
}

func declaresDatabase(doc resource.Document) bool {
	for _, instance := range doc.Instances {
		if instance.Ref.Kind() == ref.KindDB {
			return true
		}
	}
	for _, failure := range doc.Failures {
		if strings.HasPrefix(failure.Key, "resources.db.") {
			return true
		}
	}

	return false
}

func readMapping(data []byte) (*yaml.Node, error) {
	var document yaml.Node
	if err := yaml.Unmarshal(data, &document); err != nil {
		return nil, err
	}
	if len(document.Content) == 0 {
		return &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}, nil
	}
	root := document.Content[0]
	if root.Kind != yaml.MappingNode {
		return nil, errors.New("the server configuration must be a YAML mapping")
	}

	return root, nil
}

func mappingValue(mapping *yaml.Node, key string) *yaml.Node {
	if mapping == nil {
		return nil
	}
	for index := 0; index+1 < len(mapping.Content); index += 2 {
		if mapping.Content[index].Value == key {
			return mapping.Content[index+1]
		}
	}

	return nil
}

func yamlKey(key string) *yaml.Node {
	return &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key}
}
