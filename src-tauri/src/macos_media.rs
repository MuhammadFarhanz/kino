// macOS Now Playing & Media Keys integration.
//
// Exposes the same public API as `mpris.rs` so the embedded player can update
// macOS Control Center / Lock Screen metadata and receive hardware media key
// and Control Center transport commands.

use std::ffi::{c_char, CString};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use crate::embedded;

const CMD_PLAY: i32 = 1;
const CMD_PAUSE: i32 = 2;
const CMD_TOGGLE: i32 = 3;
const CMD_STOP: i32 = 4;
const CMD_NEXT: i32 = 5;
const CMD_SEEK: i32 = 6;

extern "C" {
    fn kino_media_start();
    fn kino_media_update(
        title: *const c_char,
        artist: *const c_char,
        duration: f64,
        position: f64,
        rate: f64,
        paused: bool,
        has_next: bool,
    );
    fn kino_media_clear();
}

#[derive(Clone, Debug, Default)]
pub struct MediaSnapshot {
    pub title: String,
    pub length: f64,
    pub position: f64,
    #[allow(dead_code)]
    pub volume: f64,
    pub rate: f64,
    pub paused: bool,
    pub has_next: bool,
    pub event: Option<&'static str>,
}

#[derive(Clone, Debug, Default)]
pub struct ItemSnapshot {
    #[allow(dead_code)]
    pub id: String,
    pub title: String,
    pub subtitle: String,
    #[allow(dead_code)]
    pub art: String,
}

#[derive(Clone, Debug, Default)]
struct State {
    active: bool,
    item_dirty: bool,
    item: ItemSnapshot,
    media: MediaSnapshot,
    last_push_at: Option<Instant>,
    last_push_pos: f64,
}

static STATE: OnceLock<Mutex<State>> = OnceLock::new();

fn state() -> &'static Mutex<State> {
    STATE.get_or_init(|| Mutex::new(State::default()))
}

fn cstring_sanitized(s: &str) -> CString {
    CString::new(s).unwrap_or_else(|_| {
        let cleaned: String = s.chars().filter(|&c| c != '\0').collect();
        CString::new(cleaned).unwrap_or_default()
    })
}

fn push_now_playing(
    title: &str,
    artist: &str,
    duration: f64,
    position: f64,
    rate: f64,
    paused: bool,
    has_next: bool,
) {
    let c_title = cstring_sanitized(title);
    let c_artist = cstring_sanitized(artist);
    unsafe {
        kino_media_update(
            c_title.as_ptr(),
            c_artist.as_ptr(),
            duration,
            position,
            rate,
            paused,
            has_next,
        );
    }
}

/// Register macOS remote command handlers. Safe to call once; later calls are no-ops.
pub fn start() {
    unsafe {
        kino_media_start();
    }
}

/// Set the item that is about to play (before the file is loaded).
pub fn set_item(item: ItemSnapshot) {
    if let Ok(mut s) = state().lock() {
        s.item = item;
        s.active = true;
        s.item_dirty = true;
        s.media = MediaSnapshot::default();
        s.last_push_at = None;
        s.last_push_pos = 0.0;
    }
}

/// Snapshot the player sends when a file loads, state changes, or progress ticks.
pub fn set_state(snapshot: MediaSnapshot) {
    let update = {
        let Ok(mut s) = state().lock() else { return };
        let was_active = s.active;
        let prev = s.media.clone();

        let position_drifted = match s.last_push_at {
            None => true,
            Some(at) => {
                let expected = if prev.paused {
                    s.last_push_pos
                } else {
                    let prev_rate = if prev.rate > 0.0 { prev.rate } else { 1.0 };
                    s.last_push_pos + at.elapsed().as_secs_f64() * prev_rate
                };
                (snapshot.position - expected).abs() > 1.5
            }
        };

        let should_push = !was_active
            || s.item_dirty
            || snapshot.event.is_some()
            || prev.paused != snapshot.paused
            || prev.has_next != snapshot.has_next
            || (prev.rate - snapshot.rate).abs() > 0.01
            || (prev.length - snapshot.length).abs() > 0.5
            || prev.title != snapshot.title
            || position_drifted;

        s.active = true;
        s.media = snapshot.clone();

        if should_push {
            s.item_dirty = false;
            s.last_push_at = Some(Instant::now());
            s.last_push_pos = snapshot.position;

            let title = if !s.item.title.is_empty() {
                s.item.title.clone()
            } else {
                snapshot.title.clone()
            };
            let artist = s.item.subtitle.clone();
            let rate = if snapshot.rate > 0.0 {
                snapshot.rate
            } else {
                1.0
            };
            Some((
                title,
                artist,
                snapshot.length,
                snapshot.position,
                rate,
                snapshot.paused,
                snapshot.has_next,
            ))
        } else {
            None
        }
    };

    if let Some((title, artist, duration, position, rate, paused, has_next)) = update {
        push_now_playing(&title, &artist, duration, position, rate, paused, has_next);
    }
}

/// The player closed: report Stopped and clear Now Playing metadata.
pub fn stopped() {
    if let Ok(mut s) = state().lock() {
        s.active = false;
        s.item_dirty = false;
        s.media = MediaSnapshot::default();
        s.last_push_at = None;
        s.last_push_pos = 0.0;
    }
    unsafe {
        kino_media_clear();
    }
}

/// Callback invoked by `macos_media.m` when a remote command fires from
/// macOS Control Center or hardware media keys.
#[no_mangle]
pub extern "C" fn kino_media_on_command(cmd_id: i32, arg: f64) {
    let _ = std::panic::catch_unwind(|| match cmd_id {
        CMD_PLAY => {
            let _ = embedded::player_command("set pause no");
        }
        CMD_PAUSE => {
            let _ = embedded::player_command("set pause yes");
        }
        CMD_TOGGLE => {
            let _ = embedded::player_command("cycle pause");
        }
        CMD_STOP => {
            let _ = embedded::player_command("quit");
        }
        CMD_NEXT => {
            embedded::request_next();
        }
        CMD_SEEK => {
            if arg.is_finite() && arg >= 0.0 {
                let _ = embedded::player_command(&format!("seek {:.3} absolute", arg));
            }
        }
        _ => {}
    });
}
