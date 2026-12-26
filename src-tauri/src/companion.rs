//! The companion: a small window on top of the game (lazer has to be windowed or borderless). It's as large as what
//! it shows, and grows away from the corner of the screen that it's closest to. It should never be in the way, so
//! clicks go through it until Ctrl is held, and it's gone while a map is played.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::error::Result;
use crate::state::hold;

const NAME: &str = "companion";

/// How it should be, and which of its corners stays where it is.
#[derive(Clone, Copy)]
struct Manner {
    hides: bool,
    lets_through: bool,
    right: bool,
    bottom: bool,
    /// the page has just begun and wants to know how things are
    asked: bool,
}

static MANNER: Mutex<Manner> = Mutex::new(Manner { hides: true, lets_through: true, right: true, bottom: true, asked: false });

/// Which corner stays, and where that is on the screens.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Corner {
    right: bool,
    bottom: bool,
    x: i32,
    y: i32,
}

/// What a screen, or a window, takes: from where, and how much.
#[derive(Clone, Copy)]
struct Area {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

impl Area {
    fn new(at: PhysicalPosition<i32>, size: PhysicalSize<u32>) -> Self {
        Self { x: at.x, y: at.y, width: size.width as i32, height: size.height as i32 }
    }
    fn of(window: &WebviewWindow) -> Option<Self> {
        Some(Self::new(window.outer_position().ok()?, window.outer_size().ok()?))
    }
    fn of_screen(screen: &Monitor) -> Self {
        Self::new(*screen.position(), *screen.size())
    }
    fn has(self, x: f64, y: f64) -> bool {
        let within = |at: f64, from: i32, size: i32| at >= from.into() && at < (from + size).into();
        within(x, self.x, self.width) && within(y, self.y, self.height)
    }
    fn corner(self, right: bool, bottom: bool) -> Corner {
        let [x, y] = [(right, self.x, self.width), (bottom, self.y, self.height)].map(|(end, from, size)| if end { from + size } else { from });
        Corner { right, bottom, x, y }
    }
    /// Without so much at each edge.
    fn within(self, edge: i32) -> Self {
        Self { x: self.x + edge, y: self.y + edge, width: self.width - 2 * edge, height: self.height - 2 * edge }
    }
    /// The corner of a screen that a window in it is closest to.
    fn closest(self, window: Self) -> (bool, bool) {
        (window.x + window.width / 2 > self.x + self.width / 2, window.y + window.height / 2 > self.y + self.height / 2)
    }
}

impl Corner {
    /// Where a window begins that has this corner.
    fn begins(self, size: PhysicalSize<u32>) -> PhysicalPosition<i32> {
        let from = |end: bool, at: i32, size: u32| if end { at - size as i32 } else { at };
        PhysicalPosition::new(from(self.right, self.x, size.width), from(self.bottom, self.y, size.height))
    }
    /// The screen can be gone since.
    fn is_on(self, screen: Area) -> bool {
        const INSIDE: i32 = 24;
        let inside = |end: bool, at: i32| f64::from(if end { at - INSIDE } else { at + INSIDE });
        screen.has(inside(self.right, self.x), inside(self.bottom, self.y))
    }
    /// In a screen's corner, but not under the taskbar.
    fn of_screen(screen: &Monitor, right: bool, bottom: bool) -> Self {
        let free = screen.work_area();
        let edge = (12.0 * screen.scale_factor()).round() as i32;
        Area::new(free.position, free.size).within(edge).corner(right, bottom)
    }
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(NAME)
}

fn put(window: &WebviewWindow, corner: Corner, size: PhysicalSize<u32>) {
    let mut manner = hold(&MANNER);
    (manner.right, manner.bottom) = (corner.right, corner.bottom);
    drop(manner);
    window.set_position(corner.begins(size)).ok();
}

pub fn close(app: &AppHandle) {
    if let Some(window) = window(app) {
        window.close().ok();
    }
}

/// Opens it where it was last, or in a corner. It can't be opened from a command that isn't async: on Windows it would
/// stay white forever.
#[tauri::command]
pub async fn open_companion(app: AppHandle, right: bool, bottom: bool, at: Option<Corner>) -> Result<()> {
    if let Some(open) = window(&app) {
        open.show().ok();
        return Ok(());
    }
    let made = WebviewWindowBuilder::new(&app, NAME, WebviewUrl::App("companion.html".into()))
        .title("osu!mate")
        .inner_size(264.0, 180.0)
        .resizable(false)
        .always_on_top(true)
        .focused(false)
        .skip_taskbar(true)
        .decorations(false)
        .shadow(false)
        .transparent(true)
        .build()?;
    let screens = app.available_monitors().unwrap_or_default();
    let last = at.filter(|at| screens.iter().any(|screen| at.is_on(Area::of_screen(screen))));
    let first = || app.primary_monitor().ok().flatten().map(|screen| Corner::of_screen(&screen, right, bottom));
    if let Some((corner, size)) = last.or_else(first).zip(made.outer_size().ok()) {
        put(&made, corner, size);
    }
    #[cfg(windows)]
    std::thread::spawn(move || out_of_the_way::keep(&made));
    Ok(())
}

#[tauri::command]
pub fn close_companion(app: AppHandle) {
    close(&app);
}

/// Makes it as large as what it shows. True if its lower edge stays: then that's where the page puts everything.
#[tauri::command]
pub fn fit_companion(app: AppHandle, width: f64, height: f64, zoom: f64) -> bool {
    let Manner { right, bottom, .. } = *hold(&MANNER);
    let Some(window) = window(&app) else { return bottom };
    let zoom = zoom.clamp(0.5, 2.0);
    window.set_zoom(zoom).ok();
    if let Some((now, scale)) = Area::of(&window).zip(window.scale_factor().ok()) {
        let highest = window.current_monitor().ok().flatten().map_or(900, |screen| screen.work_area().size.height);
        let pixels = |size: f64| (size * zoom * scale).ceil() as u32;
        let size = PhysicalSize::new(pixels(width.clamp(120.0, 600.0)), pixels(height.clamp(24.0, 2000.0)).min(highest));
        if (size.width as i32, size.height as i32) != (now.width, now.height) {
            window.set_size(size).ok();
            put(&window, now.corner(right, bottom), size);
        }
    }
    bottom
}

/// It was dragged somewhere else. That's where it should open the next time.
#[tauri::command]
pub fn companion_moved(app: AppHandle) -> Option<Corner> {
    let window = window(&app)?;
    let now = Area::of(&window)?;
    let (right, bottom) = Area::of_screen(&window.current_monitor().ok()??).closest(now);
    let mut manner = hold(&MANNER);
    (manner.right, manner.bottom) = (right, bottom);
    Some(now.corner(right, bottom))
}

/// Puts it into a corner of the screen it's on.
#[tauri::command]
pub fn place_companion(app: AppHandle, right: bool, bottom: bool) {
    let Some(window) = window(&app) else { return };
    if let (Ok(Some(screen)), Ok(size)) = (window.current_monitor(), window.outer_size()) {
        put(&window, Corner::of_screen(&screen, right, bottom), size);
    }
}

#[tauri::command]
pub fn companion_options(hide: bool, through: bool) {
    let mut manner = hold(&MANNER);
    (manner.hides, manner.lets_through, manner.asked) = (hide, through, true);
}

/// A window that lets clicks through isn't told about the mouse any more, so somebody else has to look where it is.
#[cfg(windows)]
mod out_of_the_way {
    use std::mem::take;
    use std::thread::sleep;
    use std::time::Duration;

    use tauri::{Emitter, WebviewWindow};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL};

    use super::{hold, Area, Manner, MANNER, NAME};
    use crate::launch;

    fn ctrl() -> bool {
        // it's negative while the key is held
        unsafe { GetAsyncKeyState(VK_CONTROL.into()) < 0 }
    }

    /// Until it's closed. The page makes itself invisible while a map is played: if the window was hidden, showing it
    /// again could take the keyboard away from the game.
    pub fn keep(window: &WebviewWindow) {
        let (mut through, mut playing) = (false, None);
        for round in 0_u64.. {
            sleep(Duration::from_millis(50));
            let (Manner { hides, lets_through, .. }, asked) = {
                let mut manner = hold(&MANNER);
                (*manner, take(&mut manner.asked))
            };
            // that takes longer to find out
            if asked || round % 8 == 0 {
                let now = launch::playing();
                if asked || now != playing {
                    window.emit_to(NAME, "companion-playing", &now).ok();
                    playing = now;
                }
            }
            let Some(area) = Area::of(window) else { return };
            let Ok(mouse) = window.cursor_position() else { continue };
            let now = hides && playing.is_some() || lets_through && area.has(mouse.x, mouse.y) && !ctrl();
            if asked || now != through {
                window.set_ignore_cursor_events(now).ok();
                window.emit_to(NAME, "companion-through", now).ok();
                through = now;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grows_from_its_corner() {
        let screen = Area { x: -1920, y: 0, width: 1920, height: 1080 };
        let window = Area { x: -300, y: 40, width: 264, height: 180 };
        let (right, bottom) = screen.closest(window);
        let corner = window.corner(right, bottom);
        assert_eq!(corner, Corner { right: true, bottom: false, x: -36, y: 40 });
        assert_eq!(corner.begins(PhysicalSize::new(264, 180)), PhysicalPosition::new(-300, 40));
        assert_eq!(corner.begins(PhysicalSize::new(300, 500)), PhysicalPosition::new(-336, 40));
        assert!(corner.is_on(screen) && !corner.is_on(Area { x: 0, ..screen }));
        assert_eq!(screen.within(12).corner(true, true), Corner { right: true, bottom: true, x: -12, y: 1068 });
    }

    #[test]
    fn under_the_mouse() {
        let window = Area { x: 10, y: 20, width: 100, height: 50 };
        assert_eq!([(10.0, 20.0), (109.5, 69.5), (110.0, 30.0), (9.9, 30.0)].map(|(x, y)| window.has(x, y)), [true, true, false, false]);
    }
}
