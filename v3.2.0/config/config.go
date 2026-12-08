package config

import (
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"

	"Eien/TeleStreamBot/internal/trace"

	"github.com/joho/godotenv"
	"github.com/kelseyhightower/envconfig"
	"go.uber.org/zap"
)

var ValueOf = &config{}

type allowedUsers []int64

func (au *allowedUsers) Decode(value string) error {
	if value == "" {
		return nil
	}
	ids := strings.Split(string(value), ",")
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		idInt, err := strconv.ParseInt(id, 10, 64)
		if err != nil {
			return err
		}
		*au = append(*au, idInt)
	}
	return nil
}

// WebPlaybackMode defines how the web player handles unsupported codecs
// 0 = Auto (try native, fallback to transcode, user can choose WASM)
// 1 = Native only (browser's built-in player, no fallbacks)
// 2 = Transcode (server-side transcoding for unsupported codecs)
// 3 = WASM (browser-based WASM decoder for full quality)
type WebPlaybackMode int

const (
	PlaybackModeAuto      WebPlaybackMode = 0
	PlaybackModeNative    WebPlaybackMode = 1
	PlaybackModeTranscode WebPlaybackMode = 2
	PlaybackModeWASM      WebPlaybackMode = 3
)

type config struct {
	ApiID                    int32           `envconfig:"API_ID" required:"true"`
	ApiHash                  string          `envconfig:"API_HASH" required:"true"`
	BotToken                 string          `envconfig:"BOT_TOKEN" required:"true"`
	LogChannelID             int64           `envconfig:"LOG_CHANNEL" required:"true"`
	UserSession              string          `envconfig:"USER_SESSION" default:""`
	UserbotEnabled           bool            `envconfig:"USERBOT_ENABLED" default:"false"`
	UserbotMutate            bool            `envconfig:"USERBOT_ENABLE_MUTATIONS" default:"false"`
	UserbotRateMode          string          `envconfig:"USERBOT_RATE_MODE" default:"rps"`
	UserbotAbsoluteInterval  int             `envconfig:"USERBOT_ABSOLUTE_INTERVAL_MS" default:"0"`
	UserbotRateRPS           float64         `envconfig:"USERBOT_RATE_RPS" default:"0.7"`
	UserbotBurst             int             `envconfig:"USERBOT_BURST" default:"2"`
	UserbotUploadWorkers     int             `envconfig:"USERBOT_UPLOAD_WORKERS" default:"0"`
	UserbotUploadSessions    int             `envconfig:"USERBOT_UPLOAD_SESSIONS" default:"0"`
	UserbotUploadThreads     int             `envconfig:"USERBOT_UPLOAD_THREADS" default:"8"`
	UserbotUploadConnections int             `envconfig:"USERBOT_UPLOAD_CONNECTIONS" default:"8"`
	UserbotAllowed           allowedUsers    `envconfig:"USERBOT_ALLOWED_CHATS"`
	BotRateRPS               float64         `envconfig:"BOT_RATE_RPS" default:"10"`
	BotRateBurst             int             `envconfig:"BOT_RATE_BURST" default:"10"`
	StreamPrefetchChunks     int             `envconfig:"STREAM_PREFETCH_CHUNKS" default:"4"`
	StreamChunkSizeKB        int             `envconfig:"STREAM_CHUNK_SIZE_KB" default:"1024"`
	StreamAdaptiveFallback   bool            `envconfig:"STREAM_ADAPTIVE_FALLBACK" default:"true"`
	Dev                      bool            `envconfig:"DEV" default:"false"`
	Port                     int             `envconfig:"PORT" default:"8080"`
	Host                     string          `envconfig:"HOST" default:""`
	HashLength               int             `envconfig:"HASH_LENGTH" default:"6"`
	UseSessionFile           bool            `envconfig:"USE_SESSION_FILE" default:"true"`
	UsePublicIP              bool            `envconfig:"USE_PUBLIC_IP" default:"false"`
	GUI                      int             `envconfig:"GUI" default:"0"`
	AllowedUsers             allowedUsers    `envconfig:"ALLOWED_USERS"`
	WebPlayback              WebPlaybackMode `envconfig:"WEB_PLAYBACK" default:"0"`
	MultiTokens              []string
}

var botTokenRegex = regexp.MustCompile(`MULTI\_TOKEN\d+=(.*)`)

func (c *config) loadFromEnvFile(log *zap.Logger) {
	envPath := filepath.Clean("telestreambot.env")
	log.Sugar().Infof("Trying to load ENV vars from %s", envPath)
	err := godotenv.Load(envPath)
	if err != nil {
		if os.IsNotExist(err) {
			log.Sugar().Errorf("ENV file not found: %s", envPath)
			log.Sugar().Info("Please create telestreambot.env file")
			log.Sugar().Info("For more info, refer: https://github.com/Eien/TeleStreamBot/tree/golang#setting-up-things")
			log.Sugar().Info("Please ignore this message if you are hosting it in a service like Heroku or other alternatives.")
		} else {
			log.Fatal("Unknown error while parsing env file.", zap.Error(err))
		}
	}
}

func (c *config) setupEnvVars(log *zap.Logger) {
	c.loadFromEnvFile(log)
	err := envconfig.Process("", c)
	if err != nil {
		log.Fatal("Error while parsing env variables", zap.Error(err))
	}
	var ipBlocked bool
	ip, err := getIP(c.UsePublicIP)
	if err != nil {
		log.Error("Error while getting IP", zap.Error(err))
		ipBlocked = true
	}
	if c.Host == "" {
		c.Host = "http://" + ip + ":" + strconv.Itoa(c.Port)
		if c.UsePublicIP {
			if ipBlocked {
				log.Sugar().Warn("Can't get public IP, using local IP")
			} else {
				log.Sugar().Warn("You are using a public IP, please be aware of the security risks while exposing your IP to the internet.")
				log.Sugar().Warn("Use 'HOST' variable to set a domain name")
			}
		}
		log.Sugar().Info("HOST not set, automatically set to " + c.Host)
	}
	val := reflect.ValueOf(c).Elem()
	for _, env := range os.Environ() {
		if strings.HasPrefix(env, "MULTI_TOKEN") {
			if matches := botTokenRegex.FindStringSubmatch(env); len(matches) > 1 {
				tok := strings.TrimSpace(matches[1])
				if tok != "" {
					c.MultiTokens = append(c.MultiTokens, tok)
				}
			}
		}
	}
	c.MultiTokens = NormalizeWorkerBotTokens(c.MultiTokens, c.BotToken)
	val.FieldByName("MultiTokens").Set(reflect.ValueOf(c.MultiTokens))
}

func Load(log *zap.Logger) {
	log = log.Named("Config")
	defer log.Info("Loaded config")
	ValueOf.setupEnvVars(log)
	bootstrapUserbotRuntimeSettings(log)
	ValueOf.LogChannelID = int64(stripInt(log, int(ValueOf.LogChannelID)))
	if ValueOf.HashLength == 0 {
		log.Sugar().Info("HASH_LENGTH can't be 0, defaulting to 6")
		ValueOf.HashLength = 6
	}
	if ValueOf.HashLength > 32 {
		log.Sugar().Info("HASH_LENGTH can't be more than 32, changing to 32")
		ValueOf.HashLength = 32
	}
	if ValueOf.HashLength < 5 {
		log.Sugar().Info("HASH_LENGTH can't be less than 5, defaulting to 6")
		ValueOf.HashLength = 6
	}
	trace.Get().Trace("Config", "Configuration loaded", map[string]interface{}{
		"port":                     ValueOf.Port,
		"host":                     ValueOf.Host,
		"hash_length":              ValueOf.HashLength,
		"gui_enabled":              ValueOf.GUI == 1,
		"dev_mode":                 ValueOf.Dev,
		"worker_count":             len(ValueOf.MultiTokens),
		"bot_rate_rps":             ValueOf.BotRateRPS,
		"bot_rate_burst":           ValueOf.BotRateBurst,
		"stream_prefetch_chunks":   ValueOf.StreamPrefetchChunks,
		"stream_chunk_size_kb":     ValueOf.StreamChunkSizeKB,
		"stream_adaptive_fallback": ValueOf.StreamAdaptiveFallback,
		"userbot":                  ValueOf.UserbotEnabled,
	})
}

func getIP(public bool) (string, error) {
	var ip string
	var err error
	if public {
		ip, err = GetPublicIP()
	} else {
		ip, err = getInternalIP()
	}
	if ip == "" {
		ip = "localhost"
	}
	if err != nil {
		return "localhost", err
	}
	return ip, nil
}

// https://stackoverflow.com/a/23558495/15807350
func getInternalIP() (string, error) {
	conn, err := net.Dial("udp", "8.8.8.8:80")
	if err != nil {
		return "", errors.New("no internet connection")
	}
	defer conn.Close()
	localAddr := conn.LocalAddr().(*net.UDPAddr)
	return localAddr.IP.String(), nil
}

func GetPublicIP() (string, error) {
	resp, err := http.Get("https://api.ipify.org?format=text")
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	ip, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", err
	}
	if !checkIfIpAccessible(string(ip)) {
		return string(ip), errors.New("PORT is blocked by firewall")
	}
	return string(ip), nil
}

func checkIfIpAccessible(ip string) bool {
	conn, err := net.Dial("tcp", ip+":80")
	if err != nil {
		return false
	}
	defer conn.Close()
	return true
}

func stripInt(log *zap.Logger, a int) int {
	strA := strconv.Itoa(abs(a))
	lastDigits := strings.Replace(strA, "100", "", 1)
	result, err := strconv.Atoi(lastDigits)
	if err != nil {
		log.Sugar().Fatalln(err)
		return 0
	}
	return result
}

func abs(x int) int {
	if x < 0 {
		return -x
	}
	return x
}
