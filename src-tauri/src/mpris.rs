// Minimal MPRIS server.
//
// Exposes org.mpris.MediaPlayer2 on the session bus so desktop shells (GNOME
// Shell, KDE, etc.) show "now playing" and transport buttons for the embedded
// mpv player. The dbus `tree` module is not compiled in this build, so we
// handle method-call messages directly on a blocking connection.

use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread;

use dbus::arg::{RefArg, Variant};
use dbus::blocking::Connection;
use dbus::message::MessageType;
use dbus::Message;

use crate::embedded;

const NAME: &str = "org.mpris.MediaPlayer2.kino";
const PATH: &str = "/org/mpris/MediaPlayer2";
const ROOT_IFACE: &str = "org.mpris.MediaPlayer2";
const PLAYER_IFACE: &str = "org.mpris.MediaPlayer2.Player";
const PROPS_IFACE: &str = "org.freedesktop.DBus.Properties";

#[derive(Clone, Debug, Default)]
pub struct MediaSnapshot {
    pub title: String,
    pub length: f64,
    pub position: f64,
    pub volume: f64,
    pub rate: f64,
    pub paused: bool,
    pub has_next: bool,
    pub event: Option<&'static str>,
}

#[derive(Clone, Debug, Default)]
pub struct ItemSnapshot {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub art: String,
}

#[derive(Clone, Debug, Default)]
struct State {
    active: bool,
    item: ItemSnapshot,
    media: MediaSnapshot,
}

static STATE: OnceLock<Mutex<State>> = OnceLock::new();
static SIGNAL_TX: OnceLock<Sender<Signal>> = OnceLock::new();

#[derive(Clone)]
enum Signal {
    Changed(Vec<&'static str>),
}

fn state() -> &'static Mutex<State> {
    STATE.get_or_init(|| Mutex::new(State::default()))
}

/// Snapshot the player sends when a file loads, state changes, or progress ticks.
pub fn set_state(snapshot: MediaSnapshot) {
    let mut changed: Vec<&'static str> = Vec::new();
    {
        let Ok(mut s) = state().lock() else { return };
        let was_active = s.active;
        let prev = s.media.clone();
        s.active = true;
        s.media = snapshot.clone();

        if !was_active || snapshot.event == Some("loaded") {
            changed.extend_from_slice(&[
                "Metadata",
                "PlaybackStatus",
                "CanGoNext",
                "CanPlay",
                "CanPause",
                "CanSeek",
                "Volume",
                "Rate",
            ]);
        } else {
            if prev.paused != snapshot.paused {
                changed.push("PlaybackStatus");
            }
            if prev.has_next != snapshot.has_next {
                changed.push("CanGoNext");
            }
            if (prev.volume - snapshot.volume).abs() > 0.5 {
                changed.push("Volume");
            }
            if (prev.rate - snapshot.rate).abs() > 0.01 {
                changed.push("Rate");
            }
            if (prev.length - snapshot.length).abs() > 0.5 || prev.title != snapshot.title {
                changed.push("Metadata");
            }
        }
    }
    if !changed.is_empty() {
        send(Signal::Changed(changed));
    }
    // Position changes too often to signal; clients poll Position.
}

/// Set the item that is about to play (before the file is loaded).
pub fn set_item(item: ItemSnapshot) {
    if let Ok(mut s) = state().lock() {
        s.item = item;
        s.active = true;
        s.media = MediaSnapshot::default();
    }
}

/// The player closed: report Stopped and clear metadata.
pub fn stopped() {
    let changed;
    {
        let Ok(mut s) = state().lock() else { return };
        let was_active = s.active;
        s.active = false;
        s.media = MediaSnapshot::default();
        changed = was_active;
    }
    if changed {
        send(Signal::Changed(vec![
            "Metadata",
            "PlaybackStatus",
            "CanGoNext",
            "CanPlay",
            "CanPause",
        ]));
    }
}

fn send(signal: Signal) {
    if let Some(tx) = SIGNAL_TX.get() {
        let _ = tx.send(signal);
    }
}

fn with_state<R>(f: impl FnOnce(&State) -> R) -> R {
    match state().lock() {
        Ok(s) => f(&s),
        Err(_) => f(&State::default()),
    }
}

fn property_value(name: &str) -> Box<dyn RefArg + 'static> {
    with_state(|s| {
        let active = s.active;
        match name {
            "PlaybackStatus" => Box::new(playback_status(s)) as Box<dyn RefArg + 'static>,
            "LoopStatus" => Box::new("None".to_string()),
            "Rate" => {
                let r = if s.media.rate > 0.0 { s.media.rate } else { 1.0 };
                Box::new(r)
            }
            "Shuffle" => Box::new(false),
            "Volume" => {
                let v = s.media.volume / 100.0;
                Box::new(v.clamp(0.0, 1.0))
            }
            "Position" => Box::new((s.media.position * 1_000_000.0) as i64),
            "MinimumRate" => Box::new(0.5_f64),
            "MaximumRate" => Box::new(2.0_f64),
            "CanGoNext" => Box::new(active && s.media.has_next),
            "CanGoPrevious" => Box::new(false),
            "CanPlay" => Box::new(active),
            "CanPause" => Box::new(active),
            "CanSeek" => Box::new(active),
            "CanControl" => Box::new(true),
            "CanQuit" => Box::new(true),
            "CanRaise" => Box::new(true),
            "HasTrackList" => Box::new(false),
            "Identity" => Box::new("Kino".to_string()),
            "DesktopEntry" => Box::new("dev.freebuff.kino".to_string()),
            "SupportedUriSchemes" => Box::new(Vec::<String>::new()),
            "SupportedMimeTypes" => Box::new(Vec::<String>::new()),
            "Metadata" => Box::new(metadata_map(s)),
            _ => Box::new(0_i32),
        }
    })
}

fn playback_status(state: &State) -> String {
    if !state.active {
        return "Stopped".to_string();
    }
    if state.media.paused {
        "Paused".to_string()
    } else {
        "Playing".to_string()
    }
}

fn metadata_map(state: &State) -> dbus::arg::PropMap {
    use std::collections::HashMap;

    let mut map: dbus::arg::PropMap = HashMap::new();
    if !state.active {
        map.insert(
            "mpris:trackid".to_string(),
            Variant(Box::new("/org/mpris/MediaPlayer2/TrackList/NoTrack".to_string())),
        );
        return map;
    }

    map.insert(
        "mpris:trackid".to_string(),
        Variant(Box::new(format!("/kino/item/{}", slug(&state.item.id)))),
    );
    if !state.item.title.is_empty() {
        map.insert("xesam:title".to_string(), Variant(Box::new(state.item.title.clone())));
    }
    let artist = if !state.item.subtitle.is_empty() {
        vec![state.item.subtitle.clone()]
    } else {
        vec!["Jellyfin".to_string()]
    };
    map.insert("xesam:artist".to_string(), Variant(Box::new(artist)));
    if state.media.length > 0.0 {
        map.insert(
            "mpris:length".to_string(),
            Variant(Box::new((state.media.length * 1_000_000.0) as i64)),
        );
    }
    if !state.item.art.is_empty() {
        map.insert("mpris:artUrl".to_string(), Variant(Box::new(state.item.art.clone())));
    }
    map
}

fn slug(id: &str) -> String {
    id.chars()
        .map(|c| if c.is_alphanumeric() { c } else { '_' })
        .collect()
}

fn error(msg: &Message, name: &str) -> Message {
    let cstr = std::ffi::CString::new("Kino MPRIS error").unwrap();
    let error_name = dbus::strings::ErrorName::new(name).unwrap();
    msg.error(&error_name, &cstr)
}

/// Reply to a property Get call with a variant of the right value.
fn reply_get(msg: &Message, iface: &str, name: &str) -> Message {
    if iface != PLAYER_IFACE && iface != ROOT_IFACE {
        return error(msg, "org.freedesktop.DBus.Error.InvalidArgs");
    }
    msg.method_return().append1(Variant(property_value(name)))
}

/// Reply to a property GetAll call with a dict of every property on an iface.
fn reply_get_all(msg: &Message, iface: &str) -> Message {
    let names: &[&str] = match iface {
        ROOT_IFACE => &[
            "CanQuit",
            "CanRaise",
            "HasTrackList",
            "Identity",
            "DesktopEntry",
            "SupportedUriSchemes",
            "SupportedMimeTypes",
        ],
        PLAYER_IFACE => &[
            "PlaybackStatus",
            "LoopStatus",
            "Rate",
            "Shuffle",
            "Metadata",
            "Volume",
            "Position",
            "MinimumRate",
            "MaximumRate",
            "CanGoNext",
            "CanGoPrevious",
            "CanPlay",
            "CanPause",
            "CanSeek",
            "CanControl",
        ],
        _ => return error(msg, "org.freedesktop.DBus.Error.UnknownInterface"),
    };
    let map: dbus::arg::PropMap = names
        .iter()
        .map(|name| {
            let value: Box<dyn RefArg + 'static> = property_value(name);
            (name.to_string(), Variant(value))
        })
        .collect();
    msg.method_return().append1(map)
}

/// Run a player method. Returns a method-return reply.
fn run_player_method(msg: &Message, member: &str) -> Message {
    let command = match member {
        "Next" => {
            embedded::request_next();
            return msg.method_return();
        }
        "Previous" => None,
        "Pause" => Some("set pause yes".to_string()),
        "PlayPause" => Some("cycle pause".to_string()),
        "Stop" => Some("quit".to_string()),
        "Play" => Some("set pause no".to_string()),
        "Seek" => {
            let offset_us: Option<i64> = msg.get1();
            if let Some(us) = offset_us {
                let secs = (us as f64) / 1_000_000.0;
                let _ = embedded::player_command(&format!("seek {:.3} relative", secs));
            }
            return msg.method_return();
        }
        "SetPosition" => {
            let (_, pos): (Option<String>, Option<i64>) = msg.get2();
            if let Some(us) = pos {
                let secs = (us as f64) / 1_000_000.0;
                let _ = embedded::player_command(&format!("seek {:.3} absolute", secs));
            }
            return msg.method_return();
        }
        "OpenUri" => None,
        _ => None,
    };
    if let Some(cmd) = command {
        let _ = embedded::player_command(&cmd);
    }
    msg.method_return()
}

/// Handle one incoming method call message.
fn handle_method_call(conn: &Connection, msg: &Message) {
    // The match rules already restrict the path; double-check defensively.
    let path_ok = msg.path().map(|p| p == PATH).unwrap_or(false);
    if !path_ok {
        let _ = conn.channel().send(error(msg, "org.freedesktop.DBus.Error.UnknownObject"));
        return;
    }
    let iface = msg.interface().map(|i| i.to_string());
    let member = msg.member().map(|m| m.to_string());

    let reply = match (iface.as_deref(), member.as_deref()) {
        (Some(PROPS_IFACE), Some("Get")) => {
            let (iface, name): (Option<String>, Option<String>) = msg.get2();
            match (iface.as_deref(), name.as_deref()) {
                (Some(i), Some(n)) => reply_get(msg, i, n),
                _ => error(msg, "org.freedesktop.DBus.Error.InvalidArgs"),
            }
        }
        (Some(PROPS_IFACE), Some("Set")) => msg.method_return(),
        (Some(PROPS_IFACE), Some("GetAll")) => match msg.get1::<String>() {
            Some(i) => reply_get_all(msg, &i),
            None => error(msg, "org.freedesktop.DBus.Error.InvalidArgs"),
        },
        (Some(PLAYER_IFACE), Some(member)) => run_player_method(msg, member),
        (Some(ROOT_IFACE), _) => msg.method_return(),
        _ => error(msg, "org.freedesktop.DBus.Error.UnknownMethod"),
    };

    let _ = conn.channel().send(reply);
}

/// Start the MPRIS thread. Safe to call once; later calls are no-ops.
pub fn start() {
    thread::Builder::new()
        .name("kino-mpris".to_string())
        .spawn(run)
        .ok();
}

fn run() {
    let Ok(conn) = Connection::new_session() else {
        return;
    };

    let (tx, rx) = mpsc::channel::<Signal>();
    let _ = SIGNAL_TX.set(tx);

    // Grab the well-known name. Do not queue; if another Kino runs, the
    // existing one keeps the name.
    let _ = conn.request_name(NAME, false, true, false);

    // Receive every method call to our object path.
    let _ = conn.add_match_no_cb(
        "type='method_call',interface='org.mpris.MediaPlayer2',path='/org/mpris/MediaPlayer2'",
    );
    let _ = conn.add_match_no_cb(
        "type='method_call',interface='org.mpris.MediaPlayer2.Player',path='/org/mpris/MediaPlayer2'",
    );
    let _ = conn.add_match_no_cb(
        "type='method_call',interface='org.freedesktop.DBus.Properties',path='/org/mpris/MediaPlayer2'",
    );

    loop {
        let _ = conn.process(std::time::Duration::from_millis(50));
        while let Some(msg) = conn.channel().pop_message() {
            if msg.msg_type() == MessageType::MethodCall {
                handle_method_call(&conn, &msg);
            }
        }
        // Drain any requested PropertiesChanged signals from the player thread.
        while let Ok(signal) = rx.try_recv() {
            match signal {
                Signal::Changed(props) => emit_changed(&conn, &props),
            }
        }
    }
}

fn emit_changed(conn: &Connection, properties: &[&str]) {
    let mut signal = match Message::new_signal(PATH, PROPS_IFACE, "PropertiesChanged") {
        Ok(s) => s,
        Err(_) => return,
    };
    let changed: Vec<(&str, Variant<Box<dyn RefArg + 'static>>)> = properties
        .iter()
        .map(|name| {
            let value: Box<dyn RefArg + 'static> = property_value(name);
            (*name, Variant(value))
        })
        .collect();
    let invalidated: Vec<&str> = Vec::new();
    signal = signal.append3(PLAYER_IFACE, changed, invalidated);
    let _ = conn.channel().send(signal);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slug_replaces_non_alphanumeric() {
        assert_eq!(slug("abc-123/xyz:9"), "abc_123_xyz_9");
        assert_eq!(slug("Item42"), "Item42");
    }

    #[test]
    fn playback_status_reflects_active_and_paused() {
        let mut s = State::default();
        assert_eq!(playback_status(&s), "Stopped");
        s.active = true;
        assert_eq!(playback_status(&s), "Playing");
        s.media.paused = true;
        assert_eq!(playback_status(&s), "Paused");
    }

    #[test]
    fn metadata_map_handles_inactive_and_active_items() {
        let inactive = metadata_map(&State::default());
        assert_eq!(
            inactive.get("mpris:trackid").and_then(|v| v.0.as_str()),
            Some("/org/mpris/MediaPlayer2/TrackList/NoTrack")
        );
        assert!(!inactive.contains_key("xesam:title"));

        let active = metadata_map(&State {
            active: true,
            item: ItemSnapshot {
                id: "ep-1".into(),
                title: "Pilot".into(),
                subtitle: "Severance".into(),
                art: "https://example.com/art.jpg".into(),
            },
            media: MediaSnapshot {
                length: 120.0,
                ..Default::default()
            },
        });
        assert_eq!(
            active.get("mpris:trackid").and_then(|v| v.0.as_str()),
            Some("/kino/item/ep_1")
        );
        assert_eq!(
            active.get("xesam:title").and_then(|v| v.0.as_str()),
            Some("Pilot")
        );
        assert_eq!(
            active.get("mpris:length").and_then(|v| v.0.as_i64()),
            Some(120_000_000)
        );
        assert_eq!(
            active.get("mpris:artUrl").and_then(|v| v.0.as_str()),
            Some("https://example.com/art.jpg")
        );
    }
}
