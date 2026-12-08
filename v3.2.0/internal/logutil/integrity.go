package logutil

import (
	"bufio"
	"bytes"
	"fmt"
	"hash/crc32"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// IntegrityReport summarizes the results of scanning a log file.
type IntegrityReport struct {
	FilePath      string
	TotalLines    int
	NullLines     int // lines containing NULL (0x00) bytes
	CRCMismatches int // lines with CRC32 that didn't verify
	TruncatedJSON int // lines that look like incomplete JSON (missing closing brace)
	OpenError     string
	Healthy       bool // true if no issues found
}

// ScanLogIntegrity scans log files in the given directory for corruption.
// It checks the most recent N files (sorted by modification time, newest first).
// For each file it detects:
//   - NULL bytes (sign of unflushed OS buffering or power loss)
//   - CRC32 checksum mismatches (sign of bit-rot or partial writes)
//   - Truncated JSON entries (sign of torn writes)
func ScanLogIntegrity(logDir string, maxFiles int) ([]IntegrityReport, error) {
	entries, err := os.ReadDir(logDir)
	if err != nil {
		return nil, fmt.Errorf("scan log integrity: %w", err)
	}

	// Collect .log files
	var logFiles []os.DirEntry
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".log") {
			logFiles = append(logFiles, e)
		}
	}

	// Sort by modification time (newest first) — use info
	type fileInfo struct {
		path    string
		modTime int64
	}
	var files []fileInfo
	for _, e := range logFiles {
		info, err := e.Info()
		if err != nil {
			continue
		}
		files = append(files, fileInfo{
			path:    filepath.Join(logDir, e.Name()),
			modTime: info.ModTime().UnixNano(),
		})
	}
	// Simple sort newest first
	for i := 0; i < len(files); i++ {
		for j := i + 1; j < len(files); j++ {
			if files[j].modTime > files[i].modTime {
				files[i], files[j] = files[j], files[i]
			}
		}
	}

	if maxFiles > 0 && len(files) > maxFiles {
		files = files[:maxFiles]
	}

	var reports []IntegrityReport
	for _, f := range files {
		report := scanFile(f.path)
		if !report.Healthy {
			reports = append(reports, report)
		}
	}
	return reports, nil
}

// scanFile checks a single log file for corruption markers.
func scanFile(path string) IntegrityReport {
	report := IntegrityReport{
		FilePath: path,
		Healthy:  true,
	}

	f, err := os.Open(path)
	if err != nil {
		report.OpenError = err.Error()
		report.Healthy = false
		return report
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	// Allow up to 1 MB per line (log entries can be large with stack traces)
	scanner.Buffer(make([]byte, 0, 1024*1024), 1024*1024)

	for scanner.Scan() {
		line := scanner.Bytes()
		report.TotalLines++

		// Check for NULL bytes
		if bytes.ContainsRune(line, 0) {
			report.NullLines++
			report.Healthy = false
			continue
		}

		// Check CRC32 if present
		if idx := bytes.Index(line, []byte("\t#crc32c=")); idx >= 0 {
			content := line[:idx]
			hexStr := string(line[idx+len("\t#crc32c="):])
			hexStr = strings.TrimSpace(hexStr)
			if len(hexStr) == 8 {
				expected, err := strconv.ParseUint(hexStr, 16, 32)
				if err == nil {
					actual := crc32.Checksum(content, crc32Table)
					if actual != uint32(expected) {
						report.CRCMismatches++
						report.Healthy = false
					}
				}
			}
			// For JSON check, use content before CRC
			line = content
		}

		// Check for truncated JSON (starts with { but doesn't end with })
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) > 0 && trimmed[0] == '{' && trimmed[len(trimmed)-1] != '}' {
			report.TruncatedJSON++
			report.Healthy = false
		}
	}

	return report
}

// FormatIntegrityReports returns a human-readable summary of corruption findings.
func FormatIntegrityReports(reports []IntegrityReport) string {
	if len(reports) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString(fmt.Sprintf("Log integrity scan found issues in %d file(s):\n", len(reports)))
	for _, r := range reports {
		b.WriteString(fmt.Sprintf("  %s (%d lines):", filepath.Base(r.FilePath), r.TotalLines))
		if r.NullLines > 0 {
			b.WriteString(fmt.Sprintf(" %d NULL-corrupted", r.NullLines))
		}
		if r.CRCMismatches > 0 {
			b.WriteString(fmt.Sprintf(" %d CRC-mismatched", r.CRCMismatches))
		}
		if r.TruncatedJSON > 0 {
			b.WriteString(fmt.Sprintf(" %d truncated", r.TruncatedJSON))
		}
		if r.OpenError != "" {
			b.WriteString(" unreadable")
		}
		b.WriteByte('\n')
		if r.OpenError != "" {
			b.WriteString(fmt.Sprintf("      open error: %s\n", r.OpenError))
		}
	}
	return b.String()
}
