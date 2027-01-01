use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

use reqwest::Client;
use serde_json::Value;
use tokio::sync::RwLock;

pub const OPAL_LIVE_URL: &str = "https://opal-music-664763866138.asia-south1.run.app";

#[derive(Clone)]
pub struct TtlCache {
    inner: Arc<RwLock<HashMap<String, (Instant, Value)>>>,
    ttl: Duration,
    max_entries: usize,
}

impl TtlCache {
    pub fn new(ttl_secs: u64, max_entries: usize) -> Self {
        Self {
            inner: Arc::new(RwLock::new(HashMap::new())),
            ttl: Duration::from_secs(ttl_secs),
            max_entries,
        }
    }

    pub async fn get(&self, key: &str) -> Option<Value> {
        let map = self.inner.read().await;
        let (at, val) = map.get(key)?;
        if at.elapsed() <= self.ttl {
            Some(val.clone())
        } else {
            None
        }
    }

    pub async fn set(&self, key: String, val: Value) {
        let mut map = self.inner.write().await;
        if map.len() >= self.max_entries {
            // Evict expired entries first, then oldest entry if still full.
            map.retain(|_, (at, _)| at.elapsed() <= self.ttl);
            if map.len() >= self.max_entries {
                if let Some(oldest_key) = map
                    .iter()
                    .min_by_key(|(_, (at, _))| *at)
                    .map(|(k, _)| k.clone())
                {
                    map.remove(&oldest_key);
                }
            }
        }
        map.insert(key, (Instant::now(), val));
    }
}

#[derive(Clone)]
pub struct AppState {
    pub http: Client,
    pub search_cache: TtlCache,
    pub related_cache: TtlCache,
    pub yt_mix_cache: TtlCache,
    pub yt_search_cache: TtlCache,
    pub for_you_cache: TtlCache,
    pub artwork_cache: TtlCache,
    pub lyrics_cache: TtlCache,
    pub top_charts_cache: TtlCache,
    pub latest_releases_cache: TtlCache,
    pub editorial_cache: TtlCache,
    pub genre_pl_cache: TtlCache,
    pub import_pl_cache: TtlCache,
    pub spotify_oembed_cache: TtlCache,
    pub video_sug_cache: TtlCache,
    pub video_cat_cache: TtlCache,
    pub editorial_playlists: Arc<Vec<Value>>,
}

impl AppState {
    pub fn new() -> Self {
        let http = Client::builder()
            .user_agent("OpalMusic/1.0 (+https://opal-music.cloud.run)")
            .timeout(Duration::from_secs(9))
            .connect_timeout(Duration::from_secs(4))
            .pool_max_idle_per_host(12)
            .gzip(true)
            .build()
            .expect("failed to build HTTP client");

        let raw_playlists = include_str!("../data/editorial_playlists.json");
        let editorial_playlists: Vec<Value> =
            serde_json::from_str(raw_playlists).unwrap_or_default();

        Self {
            http,
            search_cache: TtlCache::new(10 * 60, 40),
            related_cache: TtlCache::new(15 * 60, 64),
            yt_mix_cache: TtlCache::new(20 * 60, 80),
            yt_search_cache: TtlCache::new(6 * 60 * 60, 500),
            for_you_cache: TtlCache::new(10 * 60, 64),
            artwork_cache: TtlCache::new(24 * 60 * 60, 300),
            lyrics_cache: TtlCache::new(24 * 60 * 60, 200),
            top_charts_cache: TtlCache::new(30 * 60, 16),
            latest_releases_cache: TtlCache::new(30 * 60, 16),
            editorial_cache: TtlCache::new(30 * 60, 48),
            genre_pl_cache: TtlCache::new(30 * 60, 48),
            import_pl_cache: TtlCache::new(20 * 60, 32),
            spotify_oembed_cache: TtlCache::new(6 * 60 * 60, 120),
            video_sug_cache: TtlCache::new(20 * 60, 80),
            video_cat_cache: TtlCache::new(20 * 60, 16),
            editorial_playlists: Arc::new(editorial_playlists),
        }
    }
}
