package commands

import (
	"github.com/celestix/gotgproto/dispatcher"
	"go.uber.org/zap"
)

type command struct {
	log *zap.Logger
}

func Load(log *zap.Logger, dispatcher dispatcher.Dispatcher) {
	log = log.Named("commands")
	defer log.Info("Initialized all command handlers")
	c := &command{log: log}

	// Keep command registration explicit so only required handlers are loaded.
	c.LoadStart(dispatcher)
}
