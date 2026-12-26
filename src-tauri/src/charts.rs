//! Charts for the window: one with all there is to know about it, for the chart panel and the playfield, and
//! of every chart in the library the short of it, kept in the database so that the search can go by it. A
//! chart's key changes with the file, so what's kept stays right.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use rusqlite::{params_from_iter, Connection, ToSql};
use serde::Serialize;

use crate::analysis::{self, Analysis};
use crate::beatmap::Beatmap;
use crate::chart::{self, Chart};
use crate::error::{Error, Result};
use crate::mania::{dan, patterns};
use crate::mods::Mods;
use crate::msd::{self, Msd};
use crate::paths::Files;
use crate::{catch, osu, stars, taiko, vibro};

/// A chart's file. What can't be read as text in very old ones isn't needed.
pub fn read(files: &Files, key: &str) -> Result<String> {
    let missing = |why| Error::known("chart-missing", why);
    let path = files.path(key).ok_or_else(|| missing("This difficulty has no chart file."))?;
    match std::fs::read(path) {
        Ok(bytes) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Err(missing("This difficulty's .osu file is missing.")),
        Err(error) => Err(error.into()),
    }
}

pub fn load(files: &Files, key: &str) -> Result<Chart> {
    Ok(chart::parse(&read(files, key)?))
}

// ── one chart ──

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Whole<'a> {
    mode: u8,
    keys: u8,
    /// `time, column, length`; outside osu!mania where it is instead of the column
    notes: Vec<i32>,
    /// `time, ms to a beat, beats to a bar`
    beats: Vec<f64>,
    /// `start, end`
    breaks: Vec<i32>,
    kiai: Vec<i32>,
    /// osu!mania's stars at half to double speed, 0.05 apart
    stars: Vec<f32>,
    analysis: &'a Analysis,
    // the rest is there if the chart is for it
    #[serde(skip_serializing_if = "Option::is_none")]
    report: Option<patterns::Report>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dan: Option<dan::Dan>,
    #[serde(skip_serializing_if = "Option::is_none")]
    msd: Option<Msd>,
    #[serde(skip_serializing_if = "Option::is_none")]
    osu: Option<Osu>,
    #[serde(skip_serializing_if = "Option::is_none")]
    taiko: Option<Taiko>,
    #[serde(skip_serializing_if = "Option::is_none")]
    catch: Option<Catch>,
}

/// A chart as JSON. The playfield gets it as the mods make it; stars, patterns and the like stay those of
/// the chart itself.
pub fn json(text: &str, mods: Mods) -> Result<Vec<u8>> {
    let map = Beatmap::read(text);
    let chart = chart::from(&map);
    let analysis = analysis::analyse(&chart);
    let place = |object: &chart::HitObject| match (chart.keys, mods.mirror) {
        (0, _) => object.x,
        (_, false) => object.lane.into(),
        (keys, true) => i32::from(keys) - 1 - i32::from(object.lane),
    };
    Ok(serde_json::to_vec(&Whole {
        mode: chart.mode,
        keys: chart.keys,
        notes: chart.objects.iter().flat_map(|object| [object.time, place(object), object.end - object.time]).collect(),
        beats: chart.timing.iter().filter(|point| point.red && point.beat > 0.0).flat_map(|point| [point.time, point.beat, point.meter.into()]).collect(),
        breaks: chart.breaks.iter().flat_map(|(start, end)| [*start, *end]).collect(),
        kiai: kiai(&chart, analysis.end),
        stars: stars::mania_rates(&chart),
        report: patterns::report(&chart),
        dan: dan::rate(&chart, 1.0),
        msd: msd::rate(&chart, 1.0),
        osu: osu::from(&map, mods).map(Osu::of),
        taiko: taiko::from(&map, mods).map(Taiko::of),
        catch: catch::from(&map, mods).map(Catch::of),
        analysis: &analysis,
    })?)
}

/// `start, end` of every kiai time. It goes on until a line says otherwise.
fn kiai(chart: &Chart, end: i32) -> Vec<i32> {
    let mut times = Vec::new();
    let mut since = None;
    let lines = chart.timing.iter().map(|point| (point.time as i32, point.kiai));
    for (time, on) in lines.chain([(end, false)]) {
        if on {
            since.get_or_insert(time);
        } else if let Some(start) = since.take().filter(|start| time > *start) {
            times.extend([start, time]);
        }
    }
    times
}

// What the playfield draws. It's all numbers in a row, as there are many of them.

fn round(value: impl Into<f64>) -> f64 {
    (value.into() * 100.0).round() / 100.0
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Osu {
    scale: f32,
    preempt: f64,
    fade_in: f64,
    /// `time, kind, end, x, y, colour, number, begins a combo, a, b`. Kinds are 0 circle, 1 slider and 2 spinner.
    /// a is which of the sliders it is, or how many spins it needs, and b how many more give points.
    objects: Vec<f64>,
    sliders: Vec<OsuSlider>,
    /// `time, x, y, buttons` of autoplay
    frames: Vec<f64>,
    colours: Vec<[u8; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    slider_border: Option<[u8; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    slider_track: Option<[u8; 3]>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OsuSlider {
    /// `x, y`
    path: Vec<f32>,
    spans: u32,
    span_duration: f64,
    /// `time, how far along`
    ticks: Vec<f64>,
}

impl Osu {
    fn of(chart: osu::Chart) -> Self {
        let mut sliders = Vec::new();
        let mut objects = Vec::with_capacity(chart.objects.len() * 10);
        for object in &chart.objects {
            let pos = object.stacked(chart.scale);
            let (kind, a) = match (&object.slider, object.kind) {
                (Some(slider), _) => {
                    let finer = |part: f64| (part * 1e6).round() / 1e6;
                    sliders.push(OsuSlider {
                        path: slider.path.points.iter().flat_map(|point| [pos.x + point.x, pos.y + point.y]).map(|value| ((value * 100.0).round() / 100.0) as f32).collect(),
                        spans: slider.slides,
                        span_duration: slider.slide_ms,
                        ticks: slider.ticks.iter().flat_map(|(time, part)| [round(*time), finer(*part)]).collect(),
                    });
                    (1.0, sliders.len() as f64 - 1.0)
                }
                (None, osu::Kind::Spinner) => (2.0, object.spins.into()),
                _ => (0.0, 0.0),
            };
            let place = [round(object.time), kind, round(object.end), round(pos.x), round(pos.y)];
            objects.extend(place);
            objects.extend([object.colour.into(), object.number.into(), object.new_combo.into(), a, object.bonus_spins.into()]);
        }
        Self {
            scale: chart.scale,
            preempt: chart.preempt,
            fade_in: chart.fade_in,
            objects,
            sliders,
            frames: chart.frames.iter().flat_map(|frame| [round(frame.time), round(frame.pos.x), round(frame.pos.y), frame.buttons.into()]).collect(),
            colours: chart.colours,
            slider_border: chart.slider_border,
            slider_track: chart.slider_track,
        }
    }
}

#[derive(Serialize)]
struct Taiko {
    /// `time, kind, end, flags, a`. Kinds are 0 centre, 1 rim, 2 drum roll and 3 swell, flags 1 for strong and 2 for
    /// kiai. a is where a roll's ticks begin, or how many hits a swell needs.
    objects: Vec<f64>,
    ticks: Vec<f64>,
    /// how far each roll's ticks are apart
    spacing: Vec<f64>,
    /// `time, speed`
    scroll: Vec<f64>,
    /// `time, if it's a big one`
    bars: Vec<f64>,
    /// `time, parts of the drum, object` of autoplay
    presses: Vec<f64>,
}

impl Taiko {
    fn of(chart: taiko::Chart) -> Self {
        let (mut objects, mut ticks, mut spacing) = (Vec::with_capacity(chart.objects.len() * 5), Vec::new(), Vec::new());
        for object in &chart.objects {
            let (kind, a) = match object.kind {
                taiko::Kind::Centre => (0.0, 0.0),
                taiko::Kind::Rim => (1.0, 0.0),
                taiko::Kind::Roll => (2.0, ticks.len() as f64),
                taiko::Kind::Swell => (3.0, object.hits.into()),
            };
            if object.kind == taiko::Kind::Roll {
                spacing.push(object.apart);
                ticks.extend(&object.ticks);
            }
            objects.extend([object.time, kind, object.end, f64::from(object.strong) + 2.0 * f64::from(object.kiai), a]);
        }
        Self {
            objects,
            ticks,
            spacing,
            scroll: chart.scroll.iter().flat_map(|(time, speed)| [*time, *speed]).collect(),
            bars: chart.bars.iter().flat_map(|(time, big)| [*time, f64::from(*big)]).collect(),
            presses: chart.presses.iter().flat_map(|press| [press.time, press.drum.into(), press.object as f64]).collect(),
        }
    }
}

#[derive(Serialize)]
struct Catch {
    scale: f32,
    preempt: f64,
    /// `time, kind, x, flags, object, banana`. Kinds are 0 fruit, 1 droplet, 2 tiny droplet and 3 banana, flags 1 for a
    /// hyperdash and 2 for the last of a combo.
    objects: Vec<f64>,
    /// `time, x, dashing` of autoplay
    frames: Vec<f64>,
    colours: Vec<[u8; 3]>,
}

impl Catch {
    fn of(chart: catch::Chart) -> Self {
        let object = |object: &catch::Object| {
            let kind = match object.kind {
                catch::Kind::Fruit => 0.0,
                catch::Kind::Droplet => 1.0,
                catch::Kind::TinyDroplet => 2.0,
                catch::Kind::Banana => 3.0,
            };
            let flags = f64::from(object.hyper) + 2.0 * f64::from(object.last_in_combo);
            [round(object.time), kind, round(object.x), flags, object.index.into(), object.banana.into()]
        };
        Self {
            scale: chart.scale,
            preempt: chart.preempt,
            objects: chart.objects.iter().flat_map(object).collect(),
            frames: chart.frames.iter().flat_map(|frame| [round(frame.time), round(frame.x), frame.dash.into()]).collect(),
            colours: chart.colours,
        }
    }
}

// ── all of them ──

/// The charts that haven't been looked at, or not in the way it's done now.
pub fn pending(conn: &Connection) -> Result<Vec<String>> {
    const NEW: &str = "SELECT DISTINCT hash FROM maps WHERE hash IS NOT NULL AND hash NOT IN (SELECT hash FROM chart_stats WHERE version = ?)";
    let mut new = conn.prepare(NEW)?;
    let keys = new.query_map([analysis::VERSION], |row| row.get(0))?;
    Ok(keys.collect::<rusqlite::Result<_>>()?)
}

/// What's kept of a chart: a value for each of `COLUMNS`.
pub struct Summary(Vec<Box<dyn ToSql + Send>>);

const COLUMNS: [&str; 20] = [
    "hash", "version", "nps_avg", "nps_peak", "ln_time", "jack_ratio", "longest_burst", "tags", "patterns", "sr", "sr_ht", "sr_dt", "dan", "dan_value", "category", "msd", "msd_skill",
    "msd_rates", "notes_key", "vibro",
];

fn summarize(key: &str, chart: &Chart) -> Result<Summary> {
    let Analysis { nps_avg, nps_peak, ln_time, jack_ratio, longest_burst, tags, patterns, .. } = analysis::analyse(chart);
    let mania = chart.mode == 3;
    let [sr, sr_ht, sr_dt] = [1.0, 0.75, 1.5].map(|rate| mania.then(|| stars::round2(stars::mania(chart, rate))));
    let dan = dan::rate(chart, 1.0);
    let category = patterns::report(chart).map(|report| if report.sv() { format!("{} SV", report.category) } else { report.category });
    // at 0.7 to 2.0 times the speed, a tenth apart
    let rates = msd::all_rates(chart);
    let msd = rates.as_ref().map(|rates| rates[3]).filter(|msd| msd.overall > 0.0);
    let rates = rates.map(|rates| serde_json::to_string(&rates.iter().map(|msd| msd.to_array()).collect::<Vec<_>>())).transpose()?;
    let vibro = (mania && chart.keys >= 4).then(|| vibro::check(chart, 1.0).code());
    Ok(Summary(vec![
        Box::new(key.to_string()),
        Box::new(analysis::VERSION),
        Box::new(nps_avg),
        Box::new(nps_peak),
        Box::new(ln_time),
        Box::new(jack_ratio),
        Box::new(longest_burst),
        Box::new(tags.join(" ")),
        Box::new(serde_json::to_string(&patterns)?),
        Box::new(sr),
        Box::new(sr_ht),
        Box::new(sr_dt),
        Box::new(dan.as_ref().map(dan::Dan::label)),
        Box::new(dan.and_then(|dan| dan.value)),
        Box::new(category),
        Box::new(msd.map(|msd| msd.overall)),
        Box::new(msd.map(|msd| msd.top_skill())),
        Box::new(rates),
        Box::new(msd::notes_key(chart)),
        Box::new(vibro),
    ]))
}

/// Looks at charts, on as many threads as there are up to eight. Those that can't be read are left out, and
/// are tried again another time.
pub fn analyse_batch(files: &Files, keys: &[String]) -> Vec<Summary> {
    let next = AtomicUsize::new(0);
    let work = || {
        let mine = std::iter::from_fn(|| keys.get(next.fetch_add(1, Ordering::Relaxed)));
        // one that's too odd for the analysis shouldn't keep the others from theirs
        let look = |key: &String| catch_unwind(AssertUnwindSafe(|| summarize(key, &load(files, key)?))).ok()?.ok();
        mine.filter_map(look).collect::<Vec<_>>()
    };
    let threads = thread::available_parallelism().map_or(4, |count| count.get().min(8));
    thread::scope(|scope| {
        let all: Vec<_> = (0..threads).map(|_| scope.spawn(work)).collect();
        all.into_iter().flat_map(|thread| thread.join().unwrap_or_default()).collect()
    })
}

pub fn store(conn: &mut Connection, summaries: &[Summary]) -> Result<()> {
    let all = conn.transaction()?;
    let places = vec!["?"; COLUMNS.len()].join(", ");
    let mut keep = all.prepare(&format!("INSERT OR REPLACE INTO chart_stats ({}) VALUES ({places})", COLUMNS.join(", ")))?;
    for Summary(values) in summaries {
        keep.execute(params_from_iter(values))?;
    }
    drop(keep);
    Ok(all.commit()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn whole(mode: u8, rest: &str, mods: Mods) -> Value {
        serde_json::from_slice(&json(&format!("[General]\nMode: {mode}\n[Difficulty]\nCircleSize:4\n[TimingPoints]\n{rest}"), mods).unwrap()).unwrap()
    }
    const MIRROR: Mods = Mods { mirror: true, ..Mods::NONE };

    #[test]
    fn mania_and_its_mirror() {
        let chart = "0,500\n1200,-100,4,1,0,100,0,1\n1300,-100,4,1,0,100,0,0\n1400,-100,4,1,0,100,0,1\n[HitObjects]\n64,192,1000,1,0\n192,192,1200,1,0\n448,192,1400,128,0,1600:0:0:0:0:\n";
        let plain = whole(3, chart, Mods::NONE);
        assert_eq!(plain["notes"], json!([1000, 0, 0, 1200, 1, 0, 1400, 3, 200]));
        assert_eq!((&plain["beats"], &plain["kiai"]), (&json!([0.0, 500.0, 4.0]), &json!([1200, 1300, 1400, 1600])));
        assert_eq!(whole(3, chart, MIRROR)["notes"], json!([1000, 3, 0, 1200, 2, 0, 1400, 0, 200]));
        assert!(plain.get("osu").is_none() && plain.get("taiko").is_none());
    }

    #[test]
    fn the_others_have_a_playfield() {
        let objects = "0,500\n[HitObjects]\n100,100,1000,5,8\n100,100,2000,2,0,L|200:100,1,100\n256,192,4000,12,0,6000\n";
        let osu = &whole(0, objects, MIRROR)["osu"];
        assert_eq!(osu["objects"].as_array().unwrap()[..10], json!([1000.0, 0.0, 1000.0, 412.0, 100.0, 1.0, 1.0, 1.0, 0.0, 0.0]).as_array().unwrap()[..]);
        assert_eq!(osu["sliders"][0]["path"], json!([412.0, 100.0, 312.0, 100.0]));
        let taiko = &whole(1, objects, Mods::NONE)["taiko"];
        assert_eq!(taiko["objects"].as_array().unwrap()[..5], json!([1000.0, 1.0, 1000.0, 0.0, 0.0]).as_array().unwrap()[..]);
        assert_eq!(taiko["spacing"], json!([125.0]));
        let catch = &whole(2, objects, Mods::NONE)["catch"];
        assert_eq!(catch["objects"].as_array().unwrap()[..6], json!([1000.0, 0.0, 100.0, 0.0, 0.0, 0.0]).as_array().unwrap()[..]);
    }
}
