// Windows System Media Transport Controls (SMTC) integration.
//
// Exposes the same public API as `mpris.rs` and `macos_media.rs` so the
// embedded player updates the Windows volume-flyout / lock-screen Now Playing
// card and responds to hardware media keys and SMTC transport buttons.

use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use windows::core::{HSTRING, Ref};
use windows::Foundation::{TimeSpan, TypedEventHandler};
use windows::Media::{
    MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs,
    SystemMediaTransportControls, SystemMediaTransportControlsButton,
    SystemMediaTransportControlsButtonPressedEventArgs,
    SystemMediaTransportControlsTimelineProperties,
};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;

use crate::embedded;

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

/// Wrapper around the agile WinRT `SystemMediaTransportControls` object.
struct SmtcHandle(SystemMediaTransportControls);
unsafe impl Send for SmtcHandle {}
unsafe impl Sync for SmtcHandle {}

#[derive(Default)]
struct State {
    smtc: Option<SmtcHandle>,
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

/// No-op parity hook; Windows SMTC is bound to `main`'s HWND via `init_for_hwnd`.
pub fn start() {}

/// Bind Windows SMTC to `main`'s top-level `HWND`. Must be called on the UI thread.
pub fn init_for_hwnd(hwnd_raw: isize) {
    if hwnd_raw == 0 {
        return;
    }
    let hwnd = HWND(hwnd_raw as *mut std::ffi::c_void);
    let smtc = (|| -> windows::core::Result<SystemMediaTransportControls> {
        let interop: ISystemMediaTransportControlsInterop =
            windows::core::factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
        let controls: SystemMediaTransportControls = unsafe { interop.GetForWindow(hwnd)? };

        let _ = controls.SetIsEnabled(false);
        let _ = controls.SetIsPlayEnabled(true);
        let _ = controls.SetIsPauseEnabled(true);
        let _ = controls.SetIsStopEnabled(true);
        let _ = controls.SetIsPreviousEnabled(false);
        let _ = controls.SetIsNextEnabled(false);

        let btn_handler = TypedEventHandler::<
            SystemMediaTransportControls,
            SystemMediaTransportControlsButtonPressedEventArgs,
        >::new(
            move |_sender: Ref<SystemMediaTransportControls>,
                  args: Ref<SystemMediaTransportControlsButtonPressedEventArgs>| {
                if let Some(args) = args.as_ref() {
                    if let Ok(button) = args.Button() {
                        match button {
                            SystemMediaTransportControlsButton::Play => {
                                let _ = embedded::player_command("set pause no");
                            }
                            SystemMediaTransportControlsButton::Pause => {
                                let _ = embedded::player_command("set pause yes");
                            }
                            SystemMediaTransportControlsButton::Stop => {
                                let _ = embedded::player_command("quit");
                            }
                            SystemMediaTransportControlsButton::Next => {
                                embedded::request_next();
                            }
                            _ => {}
                        }
                    }
                }
                Ok(())
            },
        );
        let _ = controls.ButtonPressed(&btn_handler);

        let seek_handler = TypedEventHandler::<
            SystemMediaTransportControls,
            PlaybackPositionChangeRequestedEventArgs,
        >::new(
            move |_sender: Ref<SystemMediaTransportControls>,
                  args: Ref<PlaybackPositionChangeRequestedEventArgs>| {
                if let Some(args) = args.as_ref() {
                    if let Ok(ts) = args.RequestedPlaybackPosition() {
                        let secs = (ts.Duration as f64) / 10_000_000.0;
                        if secs.is_finite() && secs >= 0.0 {
                            let _ = embedded::player_command(&format!("seek {:.3} absolute", secs));
                        }
                    }
                }
                Ok(())
            },
        );
        let _ = controls.PlaybackPositionChangeRequested(&seek_handler);

        Ok(controls)
    })();

    if let Ok(controls) = smtc {
        if let Ok(mut s) = state().lock() {
            s.smtc = Some(SmtcHandle(controls));
        }
    }
}

fn secs_to_timespan(secs: f64) -> TimeSpan {
    let clamped = if secs.is_finite() && secs > 0.0 {
        secs
    } else {
        0.0
    };
    TimeSpan {
        Duration: (clamped * 10_000_000.0) as i64,
    }
}

fn push_smtc(
    smtc: &SystemMediaTransportControls,
    title: &str,
    subtitle: &str,
    duration: f64,
    position: f64,
    paused: bool,
    has_next: bool,
) {
    let _ = smtc.SetIsEnabled(true);
    let _ = smtc.SetIsNextEnabled(has_next);
    let _ = smtc.SetPlaybackStatus(if paused {
        MediaPlaybackStatus::Paused
    } else {
        MediaPlaybackStatus::Playing
    });

    if let Ok(updater) = smtc.DisplayUpdater() {
        let _ = updater.SetType(MediaPlaybackType::Video);
        if let Ok(props) = updater.VideoProperties() {
            let _ = props.SetTitle(&HSTRING::from(title));
            let _ = props.SetSubtitle(&HSTRING::from(subtitle));
        }
        let _ = updater.Update();
    }

    if duration > 0.0 {
        if let Ok(timeline) = SystemMediaTransportControlsTimelineProperties::new() {
            let end = secs_to_timespan(duration);
            let pos = secs_to_timespan(position.clamp(0.0, duration));
            let zero = TimeSpan { Duration: 0 };
            let _ = timeline.SetStartTime(zero);
            let _ = timeline.SetMinSeekTime(zero);
            let _ = timeline.SetEndTime(end);
            let _ = timeline.SetMaxSeekTime(end);
            let _ = timeline.SetPosition(pos);
            let _ = smtc.UpdateTimelineProperties(&timeline);
        }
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

    if !should_push {
        return;
    }

    s.item_dirty = false;
    s.last_push_at = Some(Instant::now());
    s.last_push_pos = snapshot.position;

    let title = if !s.item.title.is_empty() {
        s.item.title.clone()
    } else {
        snapshot.title.clone()
    };
    let subtitle = s.item.subtitle.clone();
    if let Some(handle) = s.smtc.as_ref() {
        push_smtc(
            &handle.0,
            &title,
            &subtitle,
            snapshot.length,
            snapshot.position,
            snapshot.paused,
            snapshot.has_next,
        );
    }
}

/// The player closed: report Stopped and clear Windows SMTC metadata.
pub fn stopped() {
    let Ok(mut s) = state().lock() else { return };
    s.active = false;
    s.item_dirty = false;
    s.media = MediaSnapshot::default();
    s.last_push_at = None;
    s.last_push_pos = 0.0;

    if let Some(handle) = s.smtc.as_ref() {
        let _ = handle.0.SetPlaybackStatus(MediaPlaybackStatus::Stopped);
        let _ = handle.0.SetIsNextEnabled(false);
        if let Ok(updater) = handle.0.DisplayUpdater() {
            let _ = updater.ClearAll();
            let _ = updater.Update();
        }
        let _ = handle.0.SetIsEnabled(false);
    }
}
