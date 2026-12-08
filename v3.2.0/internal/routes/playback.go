package routes

import (
	"Eien/TeleStreamBot/internal/utils"
	"encoding/json"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

// PlaybackSession represents an active playback session
type PlaybackSession struct {
	SessionID    string    `json:"session_id"`
	MediaID      int       `json:"media_id"`
	FileName     string    `json:"file_name"`
	Title        string    `json:"title"`
	CurrentTime  float64   `json:"current_time"`
	Duration     float64   `json:"duration"`
	Paused       bool      `json:"paused"`
	Ended        bool      `json:"ended"`
	Volume       float64   `json:"volume"`
	Muted        bool      `json:"muted"`
	PlaybackRate float64   `json:"playback_rate"`
	BufferedPct  float64   `json:"buffered_percent"`
	Fullscreen   bool      `json:"fullscreen"`
	LastUpdate   time.Time `json:"last_update"`
	ClientIP     string    `json:"client_ip"`
}

// MediaMetadata represents detailed media information from FFprobe
type MediaMetadata struct {
	Duration float64         `json:"duration,omitempty"`
	Video    *VideoMetadata  `json:"video,omitempty"`
	Audio    *AudioMetadata  `json:"audio,omitempty"`
	Format   *FormatMetadata `json:"format,omitempty"`
}

type VideoMetadata struct {
	Codec     string  `json:"codec"`
	Width     int     `json:"width"`
	Height    int     `json:"height"`
	Bitrate   int64   `json:"bitrate,omitempty"`
	FPS       float64 `json:"fps,omitempty"`
	FrameRate string  `json:"frame_rate,omitempty"`
}

type AudioMetadata struct {
	Codec      string `json:"codec"`
	Bitrate    int64  `json:"bitrate,omitempty"`
	SampleRate int    `json:"sample_rate,omitempty"`
	Channels   int    `json:"channels,omitempty"`
}

type FormatMetadata struct {
	Name     string `json:"name"`
	Duration string `json:"duration"`
	Size     int64  `json:"size"`
	Bitrate  int64  `json:"bitrate"`
}

// Active playback sessions tracker
var (
	activeSessions     = make(map[string]*PlaybackSession)
	activeSessionsLock sync.RWMutex
)

// UpdatePlaybackSession updates or creates a playback session
func UpdatePlaybackSession(session *PlaybackSession) {
	activeSessionsLock.Lock()
	defer activeSessionsLock.Unlock()

	session.LastUpdate = time.Now()
	activeSessions[session.SessionID] = session

	// Log to console with prominent formatting
	logPlaybackStatus(session)
}

// RemovePlaybackSession removes a playback session
func RemovePlaybackSession(sessionID string) {
	activeSessionsLock.Lock()
	defer activeSessionsLock.Unlock()

	if session, exists := activeSessions[sessionID]; exists {
		utils.Logger.Sugar().Infof("Playback ended: %s (Session: %s)", session.Title, sessionID[:8])
	}
	delete(activeSessions, sessionID)
}

// GetActiveSessions returns all active playback sessions
func GetActiveSessions() []*PlaybackSession {
	activeSessionsLock.RLock()
	defer activeSessionsLock.RUnlock()

	// Clean up stale sessions (no update in 30 seconds)
	now := time.Now()
	for id, session := range activeSessions {
		if now.Sub(session.LastUpdate) > 30*time.Second {
			delete(activeSessions, id)
		}
	}

	sessions := make([]*PlaybackSession, 0, len(activeSessions))
	for _, session := range activeSessions {
		sessions = append(sessions, session)
	}
	return sessions
}

// GetActiveSessionCount returns the number of active sessions
func GetActiveSessionCount() int {
	return len(GetActiveSessions())
}

// logPlaybackStatus logs the playback status in a prominent format
func logPlaybackStatus(session *PlaybackSession) {
	status := "▶️ Playing"
	if session.Paused {
		status = "⏸️ Paused"
	}
	if session.Ended {
		status = "⏹️ Ended"
	}

	progress := 0.0
	if session.Duration > 0 {
		progress = (session.CurrentTime / session.Duration) * 100
	}

	// Only log significant updates (playing state changes or every 10 seconds)
	utils.Logger.Sugar().Debugf("📺 [%s] %s | %s | %.1f%% | Buffer: %.1f%%",
		session.SessionID[:8],
		session.Title,
		status,
		progress,
		session.BufferedPct,
	)
}

// LogActiveStreams logs all active streams in a prominent format
func LogActiveStreams() {
	sessions := GetActiveSessions()
	if len(sessions) == 0 {
		return
	}

	separator := "════════════════════════════════════════════════════════════"
	var sb strings.Builder
	sb.WriteString("\n" + separator + "\n")
	sb.WriteString("📺 ACTIVE STREAMS (" + strconv.Itoa(len(sessions)) + ")\n")
	sb.WriteString(separator + "\n")

	for _, session := range sessions {
		status := "▶️ Playing"
		if session.Paused {
			status = "⏸️ Paused"
		}
		if session.Ended {
			status = "⏹️ Ended"
		}

		progress := 0.0
		if session.Duration > 0 {
			progress = (session.CurrentTime / session.Duration) * 100
		}

		sb.WriteString(fmt.Sprintf("  %s\n", session.Title))
		sb.WriteString(fmt.Sprintf("    Status: %s | Progress: %.1f%% | Buffer: %.1f%%\n",
			status, progress, session.BufferedPct))
		sb.WriteString(fmt.Sprintf("    Time: %s / %s\n",
			formatDuration(session.CurrentTime),
			formatDuration(session.Duration)))
	}
	sb.WriteString(separator)

	utils.Logger.Sugar().Info(sb.String())
}

func formatDuration(seconds float64) string {
	if seconds <= 0 {
		return "0:00"
	}
	h := int(seconds) / 3600
	m := (int(seconds) % 3600) / 60
	s := int(seconds) % 60
	if h > 0 {
		return fmt.Sprintf("%d:%02d:%02d", h, m, s)
	}
	return fmt.Sprintf("%d:%02d", m, s)
}

// FFprobe integration

// FFprobeOutput represents the JSON output from ffprobe
type FFprobeOutput struct {
	Streams []FFprobeStream `json:"streams"`
	Format  FFprobeFormat   `json:"format"`
}

type FFprobeStream struct {
	CodecType    string `json:"codec_type"`
	CodecName    string `json:"codec_name"`
	Width        int    `json:"width,omitempty"`
	Height       int    `json:"height,omitempty"`
	RFrameRate   string `json:"r_frame_rate,omitempty"`
	AvgFrameRate string `json:"avg_frame_rate,omitempty"`
	BitRate      string `json:"bit_rate,omitempty"`
	SampleRate   string `json:"sample_rate,omitempty"`
	Channels     int    `json:"channels,omitempty"`
}

type FFprobeFormat struct {
	Filename   string `json:"filename"`
	FormatName string `json:"format_name"`
	Duration   string `json:"duration"`
	Size       string `json:"size"`
	BitRate    string `json:"bit_rate"`
}

// GetMediaMetadata retrieves metadata for a media file using FFprobe
func GetMediaMetadata(mediaID int) (*MediaMetadata, error) {
	return nil, fmt.Errorf("legacy indexed metadata lookup is disabled (media_id=%d)", mediaID)
}

// probeURL uses FFprobe to analyze a media URL
func probeURL(url string) (*MediaMetadata, error) {
	// Check if ffprobe is available
	ffprobePath := utils.GetFFprobePath()
	if ffprobePath == "" {
		return nil, fmt.Errorf("ffprobe not found")
	}

	// Run ffprobe with JSON output
	cmd := exec.Command(ffprobePath,
		"-v", "quiet",
		"-print_format", "json",
		"-show_format",
		"-show_streams",
		"-analyzeduration", "5000000", // 5 seconds max
		"-probesize", "5000000", // 5MB max
		url,
	)

	output, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("ffprobe error: %v", err)
	}

	var probeOutput FFprobeOutput
	if err := json.Unmarshal(output, &probeOutput); err != nil {
		return nil, fmt.Errorf("failed to parse ffprobe output: %v", err)
	}

	return parseFFprobeOutput(&probeOutput), nil
}

// parseFFprobeOutput converts FFprobe output to our metadata format
func parseFFprobeOutput(probe *FFprobeOutput) *MediaMetadata {
	metadata := &MediaMetadata{}

	// Parse duration
	if probe.Format.Duration != "" {
		if dur, err := strconv.ParseFloat(probe.Format.Duration, 64); err == nil {
			metadata.Duration = dur
		}
	}

	// Parse format
	if probe.Format.FormatName != "" {
		size, _ := strconv.ParseInt(probe.Format.Size, 10, 64)
		bitrate, _ := strconv.ParseInt(probe.Format.BitRate, 10, 64)
		metadata.Format = &FormatMetadata{
			Name:     probe.Format.FormatName,
			Duration: probe.Format.Duration,
			Size:     size,
			Bitrate:  bitrate,
		}
	}

	// Parse streams
	for _, stream := range probe.Streams {
		switch stream.CodecType {
		case "video":
			if metadata.Video == nil {
				fps := parseFrameRate(stream.AvgFrameRate)
				if fps == 0 {
					fps = parseFrameRate(stream.RFrameRate)
				}
				bitrate, _ := strconv.ParseInt(stream.BitRate, 10, 64)
				metadata.Video = &VideoMetadata{
					Codec:     stream.CodecName,
					Width:     stream.Width,
					Height:    stream.Height,
					Bitrate:   bitrate,
					FPS:       fps,
					FrameRate: stream.RFrameRate,
				}
			}
		case "audio":
			if metadata.Audio == nil {
				bitrate, _ := strconv.ParseInt(stream.BitRate, 10, 64)
				sampleRate, _ := strconv.Atoi(stream.SampleRate)
				metadata.Audio = &AudioMetadata{
					Codec:      stream.CodecName,
					Bitrate:    bitrate,
					SampleRate: sampleRate,
					Channels:   stream.Channels,
				}
			}
		}
	}

	return metadata
}

// parseFrameRate parses frame rate string like "24000/1001" to float
func parseFrameRate(fps string) float64 {
	if fps == "" || fps == "0/0" {
		return 0
	}
	parts := strings.Split(fps, "/")
	if len(parts) == 2 {
		num, err1 := strconv.ParseFloat(parts[0], 64)
		den, err2 := strconv.ParseFloat(parts[1], 64)
		if err1 == nil && err2 == nil && den > 0 {
			return num / den
		}
	}
	// Try parsing as plain number
	if f, err := strconv.ParseFloat(fps, 64); err == nil {
		return f
	}
	return 0
}
