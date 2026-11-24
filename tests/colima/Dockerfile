FROM golang:1.26-bookworm AS go
FROM mcr.microsoft.com/playwright:v1.65.1-noble
COPY --from=go /usr/local/go /usr/local/go
ENV PATH=/usr/local/go/bin:$PATH
RUN apt-get update -qq && apt-get install -y --no-install-recommends g++ mpv ffmpeg \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
