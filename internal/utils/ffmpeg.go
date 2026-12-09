package utils

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
)

// FFmpeg paths cache
var (
	ffmpegPath  string
	ffprobePath string
	ffplayPath  string
	ffmpegOnce  sync.Once
)

// initFFmpegPaths finds and caches the paths to FFmpeg binaries
func initFFmpegPaths() {
	ffmpegOnce.Do(func() {
		ffmpegPath = findFFmpegBinary("ffmpeg")
		ffprobePath = findFFmpegBinary("ffprobe")
		ffplayPath = findFFmpegBinary("ffplay")
	})
}

// findFFmpegBinary looks for an FFmpeg binary in the following order:
// 1. ./ffmpeg/bin/ directory (relative to executable)
// 2. System PATH
func findFFmpegBinary(name string) string {
	// Add .exe extension on Windows
	binaryName := name
	if runtime.GOOS == "windows" {
		binaryName = name + ".exe"
	}

	// First, check in ./ffmpeg/bin/ relative to the executable
	exePath, err := os.Executable()
	if err == nil {
		exeDir := filepath.Dir(exePath)
		localPath := filepath.Join(exeDir, "ffmpeg", "bin", binaryName)
		if _, err := os.Stat(localPath); err == nil {
			return localPath
		}
	}

	// Also check relative to current working directory
	cwd, err := os.Getwd()
	if err == nil {
		cwdPath := filepath.Join(cwd, "ffmpeg", "bin", binaryName)
		if _, err := os.Stat(cwdPath); err == nil {
			return cwdPath
		}
	}

	// Fall back to system PATH
	path, err := exec.LookPath(binaryName)
	if err == nil {
		return path
	}

	return ""
}

// GetFFmpegPath returns the path to ffmpeg binary, or empty string if not found
func GetFFmpegPath() string {
	initFFmpegPaths()
	return ffmpegPath
}

// GetFFprobePath returns the path to ffprobe binary, or empty string if not found
func GetFFprobePath() string {
	initFFmpegPaths()
	return ffprobePath
}

// GetFFplayPath returns the path to ffplay binary, or empty string if not found
func GetFFplayPath() string {
	initFFmpegPaths()
	return ffplayPath
}

// IsFFmpegAvailable checks if FFmpeg is available
func IsFFmpegAvailable() bool {
	return GetFFmpegPath() != ""
}

// IsFFprobeAvailable checks if FFprobe is available
func IsFFprobeAvailable() bool {
	return GetFFprobePath() != ""
}

// IsFFplayAvailable checks if FFplay is available
func IsFFplayAvailable() bool {
	return GetFFplayPath() != ""
}

// FFmpegCommand creates an exec.Cmd for ffmpeg with the given arguments
func FFmpegCommand(args ...string) *exec.Cmd {
	path := GetFFmpegPath()
	if path == "" {
		return nil
	}
	return exec.Command(path, args...)
}

// FFprobeCommand creates an exec.Cmd for ffprobe with the given arguments
func FFprobeCommand(args ...string) *exec.Cmd {
	path := GetFFprobePath()
	if path == "" {
		return nil
	}
	return exec.Command(path, args...)
}

// GenerateThumbnailFromURL generates a thumbnail from a video/image URL using FFmpeg
// This is used as a fallback when Telegram API doesn't provide a thumbnail
// For videos: extracts the first available frame (no seeking to avoid HTTP issues)
// For images: creates a resized thumbnail
// Returns the path to the generated thumbnail, or error if failed
func GenerateThumbnailFromURL(mediaURL string, outputPath string, isVideo bool) error {
	if !IsFFmpegAvailable() {
		return &FFmpegNotAvailableError{}
	}

	var args []string

	if isVideo {
		// For HTTP streams from Telegram, seeking causes issues because:
		// 1. The stream doesn't support seeking properly
		// 2. FFmpeg tries to read the entire file to seek
		// 3. This causes HTTP 400 errors and connection drops
		//
		// Solution: Just grab the FIRST frame available (no seeking)
		// This is fast and reliable, though we might get a black frame sometimes
		args = []string{
			// Limit how much to read - just enough to get first frame
			"-t", "5", // Read only first 5 seconds max
			// Input
			"-i", mediaURL,
			// Output options
			"-vframes", "1", // Extract 1 frame
			"-vf", "scale=320:-1:flags=lanczos", // Scale to 320px width
			"-q:v", "2", // High quality JPEG
			"-y", // Overwrite output
			outputPath,
		}
	} else {
		// For images: just resize
		args = []string{
			"-i", mediaURL,
			"-vf", "scale=320:-1:flags=lanczos",
			"-q:v", "2",
			"-y",
			outputPath,
		}
	}

	cmd := FFmpegCommand(args...)
	if cmd == nil {
		return &FFmpegNotAvailableError{}
	}

	// Set timeout context
	output, err := cmd.CombinedOutput()
	if err != nil {
		return &FFmpegError{
			Command: args,
			Output:  string(output),
			Err:     err,
		}
	}

	// Verify the file was created
	if _, statErr := os.Stat(outputPath); os.IsNotExist(statErr) {
		return &FFmpegError{
			Command: args,
			Output:  "Output file was not created",
			Err:     statErr,
		}
	}

	return nil
}

// GenerateThumbnailFromBytes generates a thumbnail from video bytes using FFmpeg
// This downloads a portion of the video to a temp file first, avoiding HTTP streaming issues
func GenerateThumbnailFromBytes(data []byte, outputPath string, isVideo bool) error {
	if !IsFFmpegAvailable() {
		return &FFmpegNotAvailableError{}
	}

	// Write data to a temp file
	tempFile, err := os.CreateTemp("", "thumbnail_source_*.mkv")
	if err != nil {
		return err
	}
	tempPath := tempFile.Name()
	defer os.Remove(tempPath) // Clean up temp file

	if _, err := tempFile.Write(data); err != nil {
		tempFile.Close()
		return err
	}
	tempFile.Close()

	var args []string

	if isVideo {
		args = []string{
			"-i", tempPath,
			"-vframes", "1",
			"-vf", "scale=320:-1:flags=lanczos",
			"-q:v", "2",
			"-y",
			outputPath,
		}
	} else {
		args = []string{
			"-i", tempPath,
			"-vf", "scale=320:-1:flags=lanczos",
			"-q:v", "2",
			"-y",
			outputPath,
		}
	}

	cmd := FFmpegCommand(args...)
	if cmd == nil {
		return &FFmpegNotAvailableError{}
	}

	output, err := cmd.CombinedOutput()
	if err != nil {
		return &FFmpegError{
			Command: args,
			Output:  string(output),
			Err:     err,
		}
	}

	// Verify the file was created
	if _, statErr := os.Stat(outputPath); os.IsNotExist(statErr) {
		return &FFmpegError{
			Command: args,
			Output:  "Output file was not created",
			Err:     statErr,
		}
	}

	return nil
}

// GenerateThumbnailFromStream generates a thumbnail from a piped video stream
// This is useful when we need to process streaming data
func GenerateThumbnailFromStream(reader func() ([]byte, error), outputPath string, isVideo bool) error {
	if !IsFFmpegAvailable() {
		return &FFmpegNotAvailableError{}
	}

	var args []string

	if isVideo {
		args = []string{
			"-ss", "1",
			"-i", "pipe:0", // Read from stdin
			"-vframes", "1",
			"-vf", "scale=320:-1:flags=lanczos",
			"-q:v", "2",
			"-y",
			outputPath,
		}
	} else {
		args = []string{
			"-i", "pipe:0",
			"-vf", "scale=320:-1:flags=lanczos",
			"-q:v", "2",
			"-y",
			outputPath,
		}
	}

	cmd := FFmpegCommand(args...)
	if cmd == nil {
		return &FFmpegNotAvailableError{}
	}

	// Get stdin pipe
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}

	// Start command
	if err := cmd.Start(); err != nil {
		return err
	}

	// Write data to stdin in chunks
	go func() {
		defer stdin.Close()
		for {
			chunk, err := reader()
			if err != nil || len(chunk) == 0 {
				break
			}
			stdin.Write(chunk)
		}
	}()

	// Wait for completion
	if err := cmd.Wait(); err != nil {
		return &FFmpegError{
			Command: args,
			Output:  "FFmpeg process failed",
			Err:     err,
		}
	}

	return nil
}

// GenerateThumbnailFromStreamURL generates a thumbnail from an HTTP stream URL
// Uses the exact command: ffmpeg -ss 0 -i "URL" -frames:v 1 -q:v 2 output.jpg
// This extracts just the first frame with minimal data download
func GenerateThumbnailFromStreamURL(streamURL string, outputPath string) error {
	if !IsFFmpegAvailable() {
		return &FFmpegNotAvailableError{}
	}

	// Command: ffmpeg -ss 0 -i "URL" -frames:v 1 -q:v 2 output.jpg
	// -ss 0 before input = fast input seeking, starts from beginning
	// -frames:v 1 = extract only 1 frame (first available frame)
	// -q:v 2 = high quality JPEG output
	args := []string{
		"-ss", "0",
		"-i", streamURL,
		"-frames:v", "1",
		"-q:v", "2",
		"-y", // Overwrite output
		outputPath,
	}

	cmd := FFmpegCommand(args...)
	if cmd == nil {
		return &FFmpegNotAvailableError{}
	}

	output, err := cmd.CombinedOutput()
	if err != nil {
		return &FFmpegError{
			Command: args,
			Output:  string(output),
			Err:     err,
		}
	}

	// Verify the file was created
	if _, statErr := os.Stat(outputPath); os.IsNotExist(statErr) {
		return &FFmpegError{
			Command: args,
			Output:  "Output file was not created",
			Err:     statErr,
		}
	}

	return nil
}

// FFmpegError represents an error from FFmpeg execution
type FFmpegError struct {
	Command []string
	Output  string
	Err     error
}

func (e *FFmpegError) Error() string {
	return "ffmpeg error: " + e.Err.Error() + " - " + e.Output
}

// FFmpegNotAvailableError indicates FFmpeg is not installed
type FFmpegNotAvailableError struct{}

func (e *FFmpegNotAvailableError) Error() string {
	return "ffmpeg is not available on this system"
}
