use std::process::{Command, Stdio};

use axum::{
    extract::Query,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;

use crate::state::OPAL_LIVE_URL;

fn resolve_app_url(headers: &HeaderMap) -> String {
    if let Some(host_val) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) {
        let host: String = host_val
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '-'))
            .collect();
        if !host.is_empty() && !host.contains("127.0.0.1") && !host.contains("localhost") {
            return format!("https://{host}");
        }
    }
    OPAL_LIVE_URL.to_string()
}

fn linux_launcher_body(app_url: &str) -> String {
    format!(
        r#"#!/usr/bin/env bash
# Opal Music — Universal Linux Installer & Launcher (Ubuntu, Debian, Fedora, Arch, Manjaro, Mint, openSUSE, NixOS)
set -e
APP_URL="{app_url}"
BIN_DIR="$HOME/.local/bin"
APP_DIR="$HOME/.local/share/applications"
ICON_DIR="$HOME/.local/share/icons"
ICON_PATH="$ICON_DIR/opal-music.jpg"
mkdir -p "$BIN_DIR" "$APP_DIR" "$ICON_DIR"
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$APP_URL/assets/ocean-glass.jpg" -o "$ICON_PATH" || true
elif command -v wget >/dev/null 2>&1; then
  wget -qO "$ICON_PATH" "$APP_URL/assets/ocean-glass.jpg" || true
fi
cat > "$BIN_DIR/opal-music" <<'EOF'
#!/usr/bin/env bash
APP_URL="{app_url}"
for bin in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge microsoft-edge-stable brave-browser brave vivaldi vivaldi-stable opera; do
  if command -v "$bin" >/dev/null 2>&1; then
    nohup "$bin" --app="$APP_URL" --ozone-platform-hint=auto --class=opal-music >/dev/null 2>&1 &
    exit 0
  fi
done
if command -v flatpak >/dev/null 2>&1; then
  for fid in com.google.Chrome org.chromium.Chromium com.brave.Browser com.microsoft.Edge com.vivaldi.Vivaldi com.opera.Opera; do
    if flatpak info "$fid" >/dev/null 2>&1; then
      nohup flatpak run "$fid" --app="$APP_URL" --ozone-platform-hint=auto --class=opal-music >/dev/null 2>&1 &
      exit 0
    fi
  done
  for ffid in org.mozilla.firefox io.gitlab.librewolf-community app.zen_browser.zen one.ablaze.floorp; do
    if flatpak info "$ffid" >/dev/null 2>&1; then
      nohup flatpak run "$ffid" --new-window "$APP_URL" >/dev/null 2>&1 &
      exit 0
    fi
  done
fi
for ff in firefox firefox-esr librewolf floorp zen-browser falkon epiphany; do
  if command -v "$ff" >/dev/null 2>&1; then
    if [ "$ff" = "epiphany" ] || [ "$ff" = "falkon" ]; then
      nohup "$ff" "$APP_URL" >/dev/null 2>&1 &
    else
      nohup "$ff" --new-window "$APP_URL" >/dev/null 2>&1 &
    fi
    exit 0
  fi
done
xdg-open "$APP_URL" >/dev/null 2>&1 &
EOF
chmod +x "$BIN_DIR/opal-music"
cat > "$APP_DIR/opal-music.desktop" <<DESKTOP
[Desktop Entry]
Name=Opal Music
Comment=3D Liquid Glass Music Player & Listening Parties
Exec=$BIN_DIR/opal-music
Icon=$ICON_PATH
StartupWMClass=opal-music
Terminal=false
Type=Application
Categories=AudioVideo;Audio;Music;Player;
DESKTOP
if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true; fi
echo "Installed Opal Music! Launch from your app menu or run: $BIN_DIR/opal-music"
"$BIN_DIR/opal-music" || true
"#
    )
}

pub async fn install_sh(headers: HeaderMap) -> Response {
    let app_url = resolve_app_url(&headers);
    let body = linux_launcher_body(&app_url);
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        body,
    )
        .into_response()
}

pub async fn install_ps1(headers: HeaderMap) -> Response {
    let app_url = resolve_app_url(&headers);
    let ps1 = format!(
        "$ErrorActionPreference = \"Stop\"\r\n$AppUrl = \"{app_url}\"\r\nWrite-Host \"Open $AppUrl in Edge or Chrome and install as app!\" -ForegroundColor Cyan\r\nStart-Process $AppUrl\r\n"
    );
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        ps1,
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct OsQuery {
    pub os: Option<String>,
}

pub async fn desktop_launcher(Query(params): Query<OsQuery>) -> Response {
    match params.os.as_deref().unwrap_or("").to_lowercase().as_str() {
        "linux" => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "application/octet-stream".to_string()),
                (header::CONTENT_DISPOSITION, "attachment; filename=\"Opal-Music-Linux.sh\"".to_string()),
            ],
            linux_launcher_body(OPAL_LIVE_URL),
        )
            .into_response(),
        "mac" => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "application/octet-stream".to_string()),
                (header::CONTENT_DISPOSITION, "attachment; filename=\"Opal-Music-Mac.command\"".to_string()),
            ],
            format!("#!/usr/bin/env bash\nAPP_URL=\"{OPAL_LIVE_URL}\"\nif [ -d \"/Applications/Google Chrome.app\" ]; then\n  open -na \"Google Chrome\" --args --app=\"$APP_URL\"\nelif [ -d \"/Applications/Microsoft Edge.app\" ]; then\n  open -na \"Microsoft Edge\" --args --app=\"$APP_URL\"\nelse\n  open \"$APP_URL\"\nfi\n"),
        )
            .into_response(),
        "win" => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "application/octet-stream".to_string()),
                (header::CONTENT_DISPOSITION, "attachment; filename=\"Opal-Music-Windows.bat\"".to_string()),
            ],
            format!("@echo off\r\nset \"APP_URL={OPAL_LIVE_URL}\"\r\nwhere msedge >nul 2>&1 && (start \"\" msedge --app=\"%APP_URL%\" & exit /b 0)\r\nwhere chrome >nul 2>&1 && (start \"\" chrome --app=\"%APP_URL%\" & exit /b 0)\r\nstart \"\" \"%APP_URL%\"\r\n"),
        )
            .into_response(),
        _ => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Choose os=mac, win, or linux." })),
        )
            .into_response(),
    }
}

pub async fn downloads_disabled() -> Response {
    (
        StatusCode::GONE,
        Json(json!({ "error": "Downloads are disabled. Stream this track in Opal instead." })),
    )
        .into_response()
}

/// Launch Opal Music inside a standalone app-mode browser window on Linux, macOS, or Windows.
pub fn open_native_app_window(app_url: &str) {
    #[cfg(target_os = "linux")]
    {
        let chromium_bins = [
            "google-chrome",
            "google-chrome-stable",
            "chromium",
            "chromium-browser",
            "microsoft-edge",
            "brave-browser",
            "vivaldi",
            "opera",
        ];
        for bin in chromium_bins {
            if Command::new(bin)
                .args([
                    &format!("--app={app_url}"),
                    "--ozone-platform-hint=auto",
                    "--class=opal-music",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .is_ok()
            {
                return;
            }
        }
        for ff in ["firefox", "firefox-esr", "librewolf", "floorp", "zen-browser"] {
            if Command::new(ff)
                .args(["--new-window", app_url])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .is_ok()
            {
                return;
            }
        }
        let _ = Command::new("xdg-open").arg(app_url).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        if Command::new("open")
            .args(["-na", "Google Chrome", "--args", &format!("--app={app_url}")])
            .spawn()
            .is_err()
        {
            let _ = Command::new("open").arg(app_url).spawn();
        }
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("cmd")
            .args(["/C", "start", "", app_url])
            .spawn();
    }
}
