FROM golang:1.21-alpine3.18 as builder
RUN apk update && apk upgrade --available && sync
WORKDIR /app
COPY . .
RUN CGO_ENABLED=0 go build -o /app/tsb -ldflags="-w -s" ./cmd/tsb

FROM scratch
COPY --from=builder /app/tsb /app/tsb
EXPOSE ${PORT}
ENTRYPOINT ["/app/tsb", "run"]
