//! Heart rate monitors: every strap and watch that has Bluetooth's own service for it. One is looked
//! for, connected to, and got back whenever it's lost, until nobody wants it any more. What it says goes
//! to the window and the pages for OBS.
//!
//! Most of them talk to one app at a time. If it's connected to a phone, it can't be found here.

use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use btleplug::api::bleuuid::uuid_from_u16;
use btleplug::api::{Central, CharPropFlags, Characteristic, Manager as _, Peripheral as _, ScanFilter};
use btleplug::platform::{Adapter, Manager, Peripheral};
use futures::StreamExt;
use serde::Serialize;
use tokio::time::{sleep, timeout, Instant};
use uuid::Uuid;

use crate::error::{Error, Result};

// Bluetooth's numbers for them
const HEART_RATE: Uuid = uuid_from_u16(0x180D);
const MEASUREMENT: Uuid = uuid_from_u16(0x2A37);
const BATTERY: Uuid = uuid_from_u16(0x2A19);

/// how long is listened for monitors, and for the one that's wanted
const LOOKING: Duration = Duration::from_secs(5);
const LOOKING_FOR_ONE: Duration = Duration::from_secs(15);
/// until it's tried again
const AGAIN: Duration = Duration::from_secs(4);
/// they say something every second; after this long it's asked if they're still there
const SILENCE: Duration = Duration::from_secs(8);
/// how often it's seen to that it is still wanted
const TICK: Duration = Duration::from_millis(400);

#[derive(Clone, Debug, Serialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    /// how well it's heard, dBm
    pub rssi: Option<i16>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Reading {
    pub bpm: u16,
    /// if it's on the skin, from those that know
    pub contact: Option<bool>,
    /// ms from beat to beat, since the last reading
    pub rr: Vec<u16>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// "off", "connecting", "on" or "lost"
    pub state: &'static str,
    pub name: Option<String>,
    /// percent
    pub battery: Option<u8>,
    /// why it was lost
    pub message: Option<String>,
}

/// What a monitor sends. The bits of the first byte say what follows: a rate of two bytes instead of one
/// (1), whether there's contact (2) if it can tell (4), two bytes of energy (8), and the time from beat
/// to beat in 1024ths of a second (16).
pub fn parse(sent: &[u8]) -> Option<Reading> {
    let (&bits, mut rest) = sent.split_first()?;
    let has = |bit: u8| bits & bit != 0;
    let mut two = || {
        let (pair, after) = rest.split_first_chunk::<2>()?;
        rest = after;
        Some(u16::from_le_bytes(*pair))
    };
    let bpm = if has(1) {
        two()?
    } else {
        let (&one, after) = rest.split_first()?;
        rest = after;
        one.into()
    };
    let mut pairs = rest.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]]));
    if has(8) {
        pairs.next();
    }
    let rr = if has(16) { pairs.map(|beat| (u32::from(beat) * 1000 / 1024) as u16).collect() } else { Vec::new() };
    Some(Reading { bpm, contact: has(4).then_some(has(2)), rr })
}

// ── finding them ──

fn no_bluetooth(why: impl std::fmt::Display) -> Error {
    Error::known("heart-bluetooth", format!("Bluetooth isn't available: {why}"))
}
fn lost(why: &str) -> Error {
    Error::known("heart-lost", why)
}
fn dropped(why: btleplug::Error) -> Error {
    Error::known("heart-lost", format!("The heart rate monitor dropped out: {why}"))
}

async fn bluetooth() -> Result<Adapter> {
    let adapters = Manager::new().await.map_err(no_bluetooth)?.adapters().await.map_err(no_bluetooth)?;
    adapters.into_iter().next().ok_or_else(|| Error::known("heart-bluetooth", "Bluetooth is off, or this PC doesn't have it."))
}
fn monitors() -> ScanFilter {
    ScanFilter { services: vec![HEART_RATE] }
}

async fn describe(found: &Peripheral) -> Option<Device> {
    let about = found.properties().await.ok()??;
    // it was only looked for monitors, but not every system goes by that
    if about.local_name.is_none() && !about.services.contains(&HEART_RATE) {
        return None;
    }
    let name = about.local_name.unwrap_or_else(|| "Heart rate monitor".into());
    Some(Device { id: found.id().to_string(), name, rssi: about.rssi })
}

/// The monitors around, the nearest first.
pub async fn scan() -> Result<Vec<Device>> {
    let bluetooth = bluetooth().await?;
    bluetooth.start_scan(monitors()).await.map_err(|why| Error::known("heart-bluetooth", format!("Couldn't search: {why}")))?;
    sleep(LOOKING).await;
    let found = bluetooth.peripherals().await.unwrap_or_default();
    bluetooth.stop_scan().await.ok();
    let mut devices: Vec<Device> = futures::future::join_all(found.iter().map(describe)).await.into_iter().flatten().collect();
    devices.sort_by_key(|device| std::cmp::Reverse(device.rssi));
    Ok(devices)
}

// ── staying connected ──

/// Someone wants a monitor. Only the last wish counts, a new one ends what the others started.
#[derive(Clone, Copy)]
struct Wish(u64);
/// the number of the one that counts, 0 if nobody wants any
static WANTED: AtomicU64 = AtomicU64::new(0);

impl Wish {
    fn new() -> Wish {
        static COUNT: AtomicU64 = AtomicU64::new(1);
        let number = COUNT.fetch_add(1, Ordering::SeqCst);
        WANTED.store(number, Ordering::SeqCst);
        Wish(number)
    }
    fn stands(self) -> bool {
        WANTED.load(Ordering::SeqCst) == self.0
    }
    /// What comes of `work`, unless it isn't wanted any more before that.
    async fn or_end<T>(self, work: impl Future<Output = T>) -> Option<T> {
        let mut work = std::pin::pin!(work);
        while self.stands() {
            if let Ok(done) = timeout(TICK, &mut work).await {
                return Some(done);
            }
        }
        None
    }
}

pub fn disconnect() {
    WANTED.store(0, Ordering::SeqCst);
}

/// Connects to a monitor and stays with it. `status` hears how that goes and `reading` what it says.
pub fn connect(id: String, name: String, status: impl Fn(Status) + Send + Sync + 'static, reading: impl Fn(Reading) + Send + Sync + 'static) {
    let wish = Wish::new();
    tauri::async_runtime::spawn(async move {
        let say = |state, battery, message| status(Status { state, name: Some(name.clone()), battery, message });
        while wish.stands() {
            say("connecting", None, None);
            let end = stay(&id, wish, &|battery| say("on", battery, None), &reading).await;
            if wish.stands() {
                say("lost", None, end.err().map(|why| why.to_string()));
                wish.or_end(sleep(AGAIN)).await;
            }
        }
        // after another wish, how that one goes is what matters
        if WANTED.load(Ordering::SeqCst) == 0 {
            status(Status { state: "off", name: None, battery: None, message: None });
        }
    });
}

async fn find(id: &str, wish: Wish) -> Result<Option<Peripheral>> {
    let bluetooth = bluetooth().await?;
    // it can't be connected to before it has been seen
    bluetooth.start_scan(monitors()).await.ok();
    let until = Instant::now() + LOOKING_FOR_ONE;
    let mut found = None;
    while found.is_none() && wish.stands() && Instant::now() < until {
        found = bluetooth.peripherals().await.unwrap_or_default().into_iter().find(|one| one.id().to_string() == id);
        if found.is_none() {
            sleep(TICK).await;
        }
    }
    bluetooth.stop_scan().await.ok();
    if found.is_none() && wish.stands() {
        return Err(lost("osu!mate can't reach the heart rate monitor. Turn it on, and disconnect it from other apps."));
    }
    Ok(found)
}

/// One connection, from beginning to end.
async fn stay(id: &str, wish: Wish, on: &(dyn Fn(Option<u8>) + Sync), reading: &(dyn Fn(Reading) + Sync)) -> Result<()> {
    let Some(monitor) = find(id, wish).await? else { return Ok(()) };
    let end = listen(&monitor, wish, on, reading).await;
    monitor.disconnect().await.ok();
    end
}

async fn listen(monitor: &Peripheral, wish: Wish, on: &(dyn Fn(Option<u8>) + Sync), reading: &(dyn Fn(Reading) + Sync)) -> Result<()> {
    if !monitor.is_connected().await.unwrap_or(false) {
        monitor.connect().await.map_err(dropped)?;
    }
    monitor.discover_services().await.map_err(dropped)?;
    let has = |uuid: Uuid, can: CharPropFlags| -> Option<Characteristic> { monitor.characteristics().into_iter().find(|one| one.uuid == uuid && one.properties.contains(can)) };
    let rate = has(MEASUREMENT, CharPropFlags::NOTIFY).ok_or_else(|| lost("That device doesn't share a heart rate."))?;
    let battery = match has(BATTERY, CharPropFlags::READ) {
        Some(level) => monitor.read(&level).await.ok().and_then(|bytes| bytes.first().copied()).filter(|percent| *percent <= 100),
        None => None,
    };
    let mut sent = monitor.notifications().await.map_err(dropped)?;
    monitor.subscribe(&rate).await.map_err(dropped)?;
    on(battery);
    while let Some(next) = wish.or_end(timeout(SILENCE, sent.next())).await {
        match next {
            Ok(Some(said)) if said.uuid == MEASUREMENT => parse(&said.value).into_iter().for_each(reading),
            Ok(Some(_)) => {}
            // off the skin some say nothing, but are there
            Err(_) if monitor.is_connected().await.unwrap_or(false) => {}
            Ok(None) | Err(_) => return Err(lost("The heart rate monitor dropped out.")),
        }
    }
    monitor.unsubscribe(&rate).await.ok();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readings_in_every_form() {
        for (sent, bpm, contact, rr) in [
            (&[0x00, 72][..], 72, None, &[][..]),
            (&[0x01, 0x2C, 0x01], 300, None, &[]),
            (&[0x06, 95], 95, Some(true), &[]),
            (&[0x04, 0], 0, Some(false), &[]),
            (&[0x16, 60, 0x00, 0x02, 0x00, 0x04, 0xFF], 60, Some(true), &[500, 1000]),
            // the energy isn't a beat
            (&[0x18, 80, 0x10, 0x00, 0x00, 0x03], 80, None, &[750]),
        ] {
            assert_eq!(parse(sent), Some(Reading { bpm, contact, rr: rr.to_vec() }), "{sent:?}");
        }
        assert_eq!([parse(&[]), parse(&[0x00]), parse(&[0x01, 80])], [None, None, None]);
    }

    #[test]
    fn only_the_last_wish_counts() {
        let first = Wish::new();
        assert!(first.stands());
        let second = Wish::new();
        assert!(!first.stands() && second.stands());
        let soon = |wish: Wish| tauri::async_runtime::block_on(wish.or_end(async { 1 }));
        assert_eq!((soon(first), soon(second)), (None, Some(1)));
        disconnect();
        assert!(!second.stands());
    }
}
