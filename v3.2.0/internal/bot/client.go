package bot

import (
	"Eien/TeleStreamBot/config"
	"Eien/TeleStreamBot/internal/commands"
	"context"
	"time"

	"go.uber.org/zap"

	"github.com/celestix/gotgproto"
	"github.com/celestix/gotgproto/sessionMaker"
	"github.com/glebarez/sqlite"
)

var Bot *gotgproto.Client

func StartClient(log *zap.Logger) (*gotgproto.Client, error) {
	UpdateBotRateLimit(config.ValueOf.BotRateRPS, config.ValueOf.BotRateBurst)

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	resultChan := make(chan struct {
		client *gotgproto.Client
		err    error
	}, 1)
	go func(ctx context.Context) {
		opts := ApplyResilientMTProtoOpts(&gotgproto.ClientOpts{
			Session: sessionMaker.SqlSession(
				sqlite.Open("telestreambot.session"),
			),
			DisableCopyright: true,
			Middlewares:      GetFloodMiddleware(log),
		})
		client, err := gotgproto.NewClient(
			int(config.ValueOf.ApiID),
			config.ValueOf.ApiHash,
			gotgproto.ClientTypeBot(config.ValueOf.BotToken),
			opts,
		)
		resultChan <- struct {
			client *gotgproto.Client
			err    error
		}{client, err}
	}(ctx)

	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case result := <-resultChan:
		if result.err != nil {
			return nil, result.err
		}
		commands.Load(log, result.client.Dispatcher)
		log.Info("Client started", zap.String("username", result.client.Self.Username))
		Bot = result.client
		return result.client, nil
	}
}
