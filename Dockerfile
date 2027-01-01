# Build only the Rust server; the browser controller is compiled to Wasm and
# served from public/opal-web.wasm. No Node runtime is required in the image.
FROM rust:1.85-bookworm AS rust-build
WORKDIR /build
COPY rust ./rust
COPY public/catalog.json ./public/catalog.json
RUN rustc --edition=2021 rust/server/main.rs -O -o /opal-server

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=rust-build /opal-server /usr/local/bin/opal-server
COPY public ./public
ENV PORT=8080 OPAL_PUBLIC_DIR=/app/public
EXPOSE 8080
CMD ["/usr/local/bin/opal-server"]
