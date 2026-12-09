package routes

import (
	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
)

type Route struct {
	Name   string
	Engine *gin.Engine
}

func (r *Route) Init(engine *gin.Engine) {
	r.Engine = engine
}

type allRoutes struct {
	log *zap.Logger
}

func Load(log *zap.Logger, r *gin.Engine) {
	log = log.Named("routes")
	defer log.Sugar().Info("Loaded all API Routes")
	route := &Route{Name: "/", Engine: r}
	route.Init(r)
	a := &allRoutes{log}

	// Explicit route loading keeps control-room startup focused on active
	// modules and avoids unintended side effects.
	a.LoadUI(route)
	a.LoadHome(route)
	a.LoadChannelBrowser(route)
	a.LoadWebSocket(route)
	a.LoadTranscodeRoute(route)
	a.LoadConfigAPI(route)
}
