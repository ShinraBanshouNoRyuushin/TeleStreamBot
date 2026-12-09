package utils

import (
	"fmt"
	"os"
	"strings"
)

// ============================================================================
// Filesystem Corruption Detection & Recovery
// ============================================================================
//
// Handles multiple types of filesystem-level corruption on Windows:
//
// 1. WOF (Windows Overlay Filter) — corrupts NTFS-compressed file Resource
//    Tables, making files permanently unreadable. Error signature:
//    "The WOF driver encountered a corruption in the compressed file's
//    Resource Table."
//
// 2. NTFS metadata corruption — bad sectors, journal overflow, MFT damage.
//    Error signatures: "disk I/O error", "data error (cyclic redundancy
//    check)", "the file or directory is corrupted and unreadable".
//
// 3. Antivirus/security interference — files locked or quarantined.
//    Error signatures: "Access is denied", "being used by another process".
//
// All of these happen at the OS/filesystem level and are NOT caused by
// application code. The only recovery is to delete the corrupted auxiliary
// files and let the application recreate them.
//
// Prevention:
//   - Run 'compact /u /s' on the project folder to disable NTFS compression
//   - Run 'chkdsk /f' if seeing CRC or I/O errors
//   - Exclude the project folder from antivirus real-time scanning
// ============================================================================

// Corruption error signatures (case-insensitive matching via strings.Contains)
var corruptionSignatures = []string{
	// WOF driver corruption
	"WOF driver encountered a corruption",
	"compressed file's Resource Table",
	// NTFS / disk-level corruption
	"disk I/O error",
	"data error (cyclic redundancy check)",
	"the file or directory is corrupted and unreadable",
	"the volume for a file has been externally altered",
	"the disk structure is corrupted and unreadable",
	"insufficient system resources exist to complete the requested service",
	// SQLite-specific I/O codes (error code 266 = SQLITE_IOERR_READ)
	"(266)",
	"(778)",  // SQLITE_IOERR_SHORT_READ
	"(1290)", // SQLITE_IOERR_WRITE
	"(1802)", // SQLITE_IOERR_FSYNC
}

// IsWOFError checks if an error is caused by Windows Overlay Filter corruption
func IsWOFError(err error) bool {
	if err == nil {
		return false
	}
	errStr := err.Error()
	return strings.Contains(errStr, "WOF driver encountered a corruption") ||
		strings.Contains(errStr, "compressed file's Resource Table")
}

// IsFilesystemCorruptionError checks if an error matches ANY known filesystem
// corruption pattern (WOF, NTFS, disk I/O, etc.)
func IsFilesystemCorruptionError(err error) bool {
	if err == nil {
		return false
	}
	errStr := strings.ToLower(err.Error())
	for _, sig := range corruptionSignatures {
		if strings.Contains(errStr, strings.ToLower(sig)) {
			return true
		}
	}
	return false
}

// IsFileWOFCorrupted tests if a file is WOF-corrupted by attempting to read it.
// Returns true if the file exists but cannot be read due to WOF corruption.
func IsFileWOFCorrupted(path string) bool {
	return IsFileCorrupted(path) // Now delegates to the broader check
}

// IsFileCorrupted tests if a file is corrupted at the filesystem level by
// attempting to read it. Returns true if the file exists but produces any
// known corruption error when read.
func IsFileCorrupted(path string) bool {
	info, err := os.Stat(path)
	if err != nil {
		return IsFilesystemCorruptionError(err)
	}
	if info.Size() == 0 {
		return false // Empty file is not corrupted
	}

	// Try to read a small portion of the file
	f, err := os.Open(path)
	if err != nil {
		return IsFilesystemCorruptionError(err)
	}
	defer f.Close()

	buf := make([]byte, 512)
	_, err = f.Read(buf)
	if err != nil {
		return IsFilesystemCorruptionError(err)
	}

	return false
}

// CleanWOFCorruptedFiles checks and removes corrupted files from the given paths.
// Returns the list of files that were successfully deleted.
// Detects ALL types of filesystem corruption, not just WOF.
func CleanWOFCorruptedFiles(paths ...string) []string {
	return CleanCorruptedFiles(paths...)
}

// CleanCorruptedFiles checks and removes filesystem-corrupted files.
// Returns the list of files that were successfully deleted.
func CleanCorruptedFiles(paths ...string) []string {
	var cleaned []string
	for _, path := range paths {
		if IsFileCorrupted(path) {
			if err := os.Remove(path); err == nil {
				cleaned = append(cleaned, path)
			}
		}
	}
	return cleaned
}

// FormatWOFWarning creates a formatted warning message about filesystem corruption
func FormatWOFWarning(cleanedFiles []string) string {
	return FormatCorruptionWarning(cleanedFiles)
}

// FormatCorruptionWarning creates a formatted warning about filesystem corruption
func FormatCorruptionWarning(cleanedFiles []string) string {
	if len(cleanedFiles) == 0 {
		return ""
	}
	msg := fmt.Sprintf("\n⚠️  Filesystem corruption detected in %d file(s):\n", len(cleanedFiles))
	for _, f := range cleanedFiles {
		msg += fmt.Sprintf("   - %s (deleted for recovery)\n", f)
	}
	msg += "\n   This is an OS-level filesystem issue, NOT a bug in this application.\n"
	msg += "   To prevent future corruption:\n"
	msg += "     1. Disable NTFS compression:  compact /u /s /a /i \"<project_folder>\"\n"
	msg += "     2. Check disk integrity:       chkdsk /f <drive_letter>:\n"
	msg += "     3. Exclude folder from antivirus real-time scanning\n"
	return msg
}
