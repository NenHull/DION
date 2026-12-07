# Transfer test server (Docker)

A Node HTTP server, inside a container, serves and receives the same table of customers in JSON, DION and DXB. A client outside the container checks that the data arrives identical and measures size and time. The server uses only Node and DION, without Express.

```powershell
docker compose -f examples/docker-server/compose.yaml up -d --wait
node examples/docker-server/client.js
docker compose -f examples/docker-server/compose.yaml down
```

The container uses the `node:22-alpine` image with the DION code mounted read-only, so there is no image to build. It listens on port 8787.

| Route | What it does |
|---|---|
| `GET /data?n=&format=json\|dion\|dxb` | A table of `n` customers; answers with gzip if the request accepts it |
| `POST /echo` | An `application/dion` body read by the DION middleware (50mb limit), or `application/json` |
| `POST /echo-small` | The same middleware with a 1kb limit, to test the 413 |
| `POST /signed` | Middleware with `verifySignature`; the key is in `DION_SECRET_KEY` in `compose.yaml` |
| `POST /measure?format=` | Measures only the parse on the server |

`POST /measure?format=dion-table` reads the same DION bytes with `DION.parseTable`, which is columnar. With the accelerator installed, `DION.parse` also uses Rust for a document that is a single `@Table`, and for `@Struct`/`@Route` documents whose shape repeats.

## With the Rust accelerator

The `native` profile starts a second server, on port 8788, with `native/` mounted at `DION_NATIVE_PATH`. The container uses Debian, because the binary is glibc and not musl. Before starting it, build the binary for Linux in a Rust container:

```powershell
$src = "native"; New-Item -ItemType Directory -Force "$src\prebuilds\linux-x64" | Out-Null
docker run --rm -v "$((Resolve-Path $src)):/src:ro" -v "$((Resolve-Path $src))\prebuilds\linux-x64:/out" -v dion-cargo-target:/target -e CARGO_TARGET_DIR=/target rust:1-bookworm sh -c "cargo build --release --locked --manifest-path /src/crates/dion-node/Cargo.toml && cp /target/release/libdion_node.so /out/dion_node.node"
docker compose -f examples/docker-server/compose.yaml --profile native up -d --wait
$env:DION_NATIVE_PATH = "native"; node examples/docker-server/client.js http://localhost:8788
```

To stop both servers: `docker compose -f examples/docker-server/compose.yaml --profile native down`.
