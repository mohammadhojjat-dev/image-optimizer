package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
)

type optimizeResult struct {
	SchemaVersion int  `json:"schemaVersion"`
	Ok            bool `json:"ok"`
	ThresholdMet  bool `json:"thresholdMet"`
}

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintf(os.Stderr, "Usage: %s <input_path> <output_path>\n", os.Args[0])
		os.Exit(2)
	}

	inputPath := os.Args[1]
	outputPath := os.Args[2]
	binary := os.Getenv("IMAGE_OPTIMIZER_CLI")
	if binary == "" {
		binary = "image-optimizer-ssim"
	}

	cmd := exec.Command(binary, inputPath, "--output", outputPath, "--width", "800", "--json")
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()
	if stderr.Len() > 0 {
		_, _ = os.Stderr.Write(stderr.Bytes())
	}
	if stdout.Len() > 0 {
		_, _ = os.Stdout.Write(stdout.Bytes())
	}

	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			os.Exit(exitErr.ExitCode())
		}
		fmt.Fprintf(os.Stderr, "Failed to execute %s: %v\n", binary, err)
		os.Exit(1)
	}

	var res optimizeResult
	if err := json.Unmarshal(stdout.Bytes(), &res); err != nil {
		fmt.Fprintf(os.Stderr, "Invalid JSON output from %s: %v\n", binary, err)
		os.Exit(1)
	}
	if res.SchemaVersion != 1 {
		fmt.Fprintln(os.Stderr, "Unexpected or missing schemaVersion (expected 1)")
		os.Exit(1)
	}
	if !res.Ok {
		fmt.Fprintln(os.Stderr, "Optimization failed (ok=false)")
		os.Exit(1)
	}
	if !res.ThresholdMet {
		fmt.Fprintln(os.Stderr, "Best-effort miss: SSIM threshold was not met (thresholdMet=false)")
	}
}
