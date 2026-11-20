FROM golang:1.27.1-alpine@sha256:8a5910f31396cd4d89662f56c68b3ae31d374308270a1c3bd96672ee5ed43414 AS build
RUN apk add --no-cache build-base ca-certificates git
WORKDIR /src
RUN git init && \
    git remote add origin https://github.com/openclaw/wacli.git && \
    git fetch --depth 1 origin a4f23eef7395473931e3a44c93eacd6ebebdc313 && \
    git checkout --detach FETCH_HEAD && \
    test "$(git rev-parse HEAD)" = a4f23eef7395473931e3a44c93eacd6ebebdc313
COPY wacli-avatar.patch /tmp/wacli-avatar.patch
RUN sed -i 's/\r$//' /tmp/wacli-avatar.patch && \
    git apply --check /tmp/wacli-avatar.patch && git apply /tmp/wacli-avatar.patch && rm /tmp/wacli-avatar.patch
COPY wacli-avatar_test.go /src/cmd/wacli/riverchat_avatar_test.go
RUN CGO_ENABLED=1 CGO_CFLAGS="-Wno-error=missing-braces" go test -tags sqlite_fts5 ./cmd/wacli -run '^TestUnavailableProfilePicture' -count=1
ENV GOMAXPROCS=2
RUN go mod download
COPY wacli-protocol.patch /tmp/wacli-protocol.patch
COPY wacli-protocol_test.go /src/internal/wa/riverchat_protocol_test.go
RUN sed -i 's/\r$//' /tmp/wacli-protocol.patch && \
    git apply --check --unidiff-zero /tmp/wacli-protocol.patch && \
    git apply --unidiff-zero /tmp/wacli-protocol.patch
RUN CGO_ENABLED=1 CGO_CFLAGS="-Wno-error=missing-braces" go test -tags sqlite_fts5 ./internal/wa -count=1
COPY wacli-revoke-integration_test.go /src/internal/app/riverchat_revoke_integration_test.go
RUN CGO_ENABLED=1 CGO_CFLAGS="-Wno-error=missing-braces" go test -tags sqlite_fts5 ./internal/app -run '^TestRiverChatIncomingRevokeStoredInReceiverChat$' -count=1
COPY wacli-identity_test.go /src/internal/store/riverchat_identity_test.go
RUN CGO_ENABLED=1 CGO_CFLAGS="-Wno-error=missing-braces" go test -tags sqlite_fts5 ./internal/store -run '^TestRiverChatMigration' -count=1
RUN CGO_ENABLED=1 CGO_CFLAGS="-Wno-error=missing-braces" GOOS=linux \
    go build -p 2 -tags sqlite_fts5 -trimpath -ldflags="-s -w" -o /out/wacli ./cmd/wacli

FROM scratch AS artifact
COPY --from=build /out/wacli /wacli
