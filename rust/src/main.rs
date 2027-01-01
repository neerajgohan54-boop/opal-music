mod routes_catalog;
mod routes_music;
mod routes_platform;
mod state;
mod util;
mod youtube;

use std::{
    env,
    net::SocketAddr,
    path::{Path, PathBuf},
};

use axum::{
    extract::Request,
    http::{header, HeaderValue},
    middleware::{self, Next},
    response::Response,
    routing::get,
    Router,
};
use tower_http::{
    compression::CompressionLayer,
    services::{ServeDir, ServeFile},
};

use crate::state::AppState;

struct CliConfig {
    host: String,
    port: u16,
    open_app: bool,
    public_dir: PathBuf,
}

fn find_public_dir(override_dir: Option<String>) -> PathBuf {
    if let Some(d) = override_dir {
        let p = PathBuf::from(d);
        if p.join("index.html").exists() {
            return p;
        }
    }
    if let Ok(cwd) = env::current_dir() {
        let c1 = cwd.join("public");
        if c1.join("index.html").exists() {
            return c1;
        }
        let c2 = cwd.join("../public");
        if c2.join("index.html").exists() {
            return c2;
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(parent) = exe.parent() {
            for rel in ["public", "../public", "../../public", "../../../public"] {
                let cand = parent.join(rel);
                if cand.join("index.html").exists() {
                    return cand;
                }
            }
        }
    }
    Path::new("public").to_path_buf()
}

fn parse_args() -> CliConfig {
    let mut host = if env::var("K_SERVICE").is_ok() {
        "0.0.0.0".to_string()
    } else {
        "127.0.0.1".to_string()
    };
    let mut port: u16 = env::var("PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(8080);
    let mut open_app = false;
    let mut public_override = None;

    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--app" | "--open" => open_app = true,
            "--host" => {
                if let Some(h) = args.next() {
                    host = h;
                }
            }
            "--port" => {
                if let Some(p) = args.next().and_then(|s| s.parse().ok()) {
                    port = p;
                }
            }
            "--public-dir" => {
                public_override = args.next();
            }
            "--help" | "-h" => {
                println!(
                    "Opal Music (Rust axum server + native launcher)\n\nUSAGE:\n  opal-music [OPTIONS]\n\nOPTIONS:\n  --app, --open         Launch Opal in a standalone app window\n  --port <PORT>         Bind port (default: $PORT or 8080)\n  --host <ADDR>         Bind address (default: 127.0.0.1)\n  --public-dir <PATH>   Path to built Opal public/ assets\n  -h, --help            Print this help"
                );
                std::process::exit(0);
            }
            _ => {}
        }
    }

    CliConfig {
        host,
        port,
        open_app,
        public_dir: find_public_dir(public_override),
    }
}

async fn security_headers(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    res
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        let mut sig = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("failed to install SIGTERM handler");
        sig.recv().await;
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

#[tokio::main]
async fn main() {
    let cfg = parse_args();
    if !cfg.public_dir.join("index.html").exists() {
        eprintln!(
            "Warning: could not find index.html under {:?}. Pass --public-dir <path-to-public>.",
            cfg.public_dir
        );
    }

    let state = AppState::new();
    let index_file = cfg.public_dir.join("index.html");
    let static_service = ServeDir::new(&cfg.public_dir).not_found_service(ServeFile::new(index_file));

    let app = Router::new()
        .route("/api/health", get(routes_music::health))
        .route("/api/ytm-status", get(routes_music::ytm_status))
        .route("/api/trending", get(routes_music::trending))
        .route("/api/music-search", get(routes_music::music_search))
        .route("/api/album-tracks", get(routes_music::album_tracks))
        .route("/api/artwork", get(routes_music::artwork))
        .route("/api/artwork-proxy", get(routes_music::artwork_proxy))
        .route("/api/lyrics", get(routes_music::lyrics))
        .route("/api/yt-oembed", get(routes_music::yt_oembed))
        .route("/api/yt-search", get(routes_music::yt_search))
        .route("/api/related", get(routes_music::related))
        .route("/api/for-you", get(routes_music::for_you))
        .route("/api/top-charts", get(routes_catalog::top_charts))
        .route("/api/latest-releases", get(routes_catalog::latest_releases))
        .route("/api/editorial-playlists", get(routes_catalog::editorial_playlists))
        .route("/api/editorial-playlist", get(routes_catalog::editorial_playlist))
        .route("/api/genre-playlist", get(routes_catalog::genre_playlist))
        .route("/api/import-playlist", get(routes_catalog::import_playlist))
        .route("/api/spotify-oembed", get(routes_catalog::spotify_oembed))
        .route("/api/video-suggestions", get(routes_catalog::video_suggestions))
        .route("/api/video-catalog", get(routes_catalog::video_catalog))
        .route("/api/desktop-launcher", get(routes_platform::desktop_launcher))
        .route("/install.sh", get(routes_platform::install_sh))
        .route("/install.ps1", get(routes_platform::install_ps1))
        .route("/api/audius-download", get(routes_platform::downloads_disabled))
        .route("/api/artwork-download", get(routes_platform::downloads_disabled))
        .fallback_service(static_service)
        .layer(CompressionLayer::new())
        .layer(middleware::from_fn(security_headers))
        .with_state(state);

    let addr: SocketAddr = format!("{}:{}", cfg.host, cfg.port)
        .parse()
        .expect("invalid host/port");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .unwrap_or_else(|e| panic!("failed to bind {addr}: {e}"));
    let local_url = format!("http://{addr}");
    println!("Opal Music (Rust) serving {:?} at {local_url}", cfg.public_dir);

    if cfg.open_app {
        let open_url = local_url.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            routes_platform::open_native_app_window(&open_url);
        });
    }

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("server error");
}
