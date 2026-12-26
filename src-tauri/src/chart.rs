//! A chart as most of osu!mate looks at it: what's to be hit, when, and in which column. The playfield
//! needs more than that for osu!, osu!taiko and osu!catch, which have files of their own.

use crate::beatmap::{Beatmap, Fields, Timing};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    Circle,
    Slider,
    Spinner,
    /// osu!mania's long note
    Hold,
}

/// Times are ms into the song.
#[derive(Clone, Copy, Debug)]
pub struct HitObject {
    pub time: i32,
    /// the same as `time` if it isn't held
    pub end: i32,
    pub x: i32,
    pub kind: Kind,
    /// osu!mania's column, the first is 0
    pub lane: u8,
}

#[derive(Clone, Copy, Debug)]
pub struct TimingPoint {
    pub time: f64,
    /// ms to a beat on red lines, -100 / speed on green ones
    pub beat: f64,
    pub meter: u32,
    pub red: bool,
    pub kiai: bool,
}

#[derive(Clone, Debug)]
pub struct Chart {
    /// 0 osu!, 1 osu!taiko, 2 osu!catch, 3 osu!mania
    pub mode: u8,
    /// how many columns, 0 outside osu!mania
    pub keys: u8,
    pub od: f64,
    pub timing: Vec<TimingPoint>,
    /// by their time, and from left to right
    pub objects: Vec<HitObject>,
    pub breaks: Vec<(i32, i32)>,
}

pub fn parse(text: &str) -> Chart {
    from(&Beatmap::read(text))
}

pub fn from(map: &Beatmap) -> Chart {
    let mode = map.mode();
    let size: f64 = map.setting("CircleSize").unwrap_or(4.0);
    let keys = if mode == 3 { size.round().clamp(1.0, 18.0) as u8 } else { 0 };
    let timing = Timing::of(map, 0.0);
    let mut objects: Vec<HitObject> = map.objects.iter().filter_map(|line| object(line, map, keys, &timing)).collect();
    objects.sort_by_key(|object| (object.time, object.lane));
    let mut breaks: Vec<(i32, i32)> = map.breaks().filter(|(start, end)| end > start).map(|(start, end)| (start as i32, end as i32)).collect();
    breaks.sort_unstable();
    let points = map.controls.iter().filter(|line| line.beat.is_finite());
    Chart {
        mode,
        keys,
        od: map.setting("OverallDifficulty").unwrap_or(5.0),
        timing: points.map(|line| TimingPoint { time: line.time, beat: line.beat, meter: line.meter, red: line.red, kiai: line.kiai }).collect(),
        objects,
        breaks,
    }
}

/// `x,y,time,type,sound,…`. The type's bits: 1 circle, 2 slider, 8 spinner, 128 long note.
fn object(line: &str, map: &Beatmap, keys: u8, timing: &Timing) -> Option<HitObject> {
    let fields = Fields::of(line);
    let (x, start) = (fields.number(0)? as i32, fields.number(2)?);
    let time = start as i32;
    let bits: u32 = fields.get(3)?.parse().ok()?;
    let (kind, end) = if bits & 128 != 0 && keys > 0 {
        // the end has the sound right behind it
        let end = crate::beatmap::number(fields.get(5).and_then(|rest| rest.split(':').next()));
        (Kind::Hold, end.map(|end| end as i32))
    } else if bits & 8 != 0 {
        (Kind::Spinner, fields.number(5).map(|end| end as i32))
    } else if bits & 2 != 0 {
        let (times, length) = (fields.number(6).unwrap_or(1.0).max(1.0), fields.number(7).unwrap_or(0.0).max(0.0));
        let per_beat = 100.0 * map.slider_settings().0 * timing.speed(start).sliders;
        (Kind::Slider, Some(time.saturating_add((length / per_beat * timing.beat(start) * times).round() as i32)))
    } else {
        (Kind::Circle, None)
    };
    // the field is 512 wide
    let lane = (x.clamp(0, 511) * i32::from(keys) / 512) as u8;
    Some(HitObject { time, end: end.map_or(time, |end| end.max(time)), x, kind, lane })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_in_order() {
        let chart = parse(
            "\u{feff}osu file format v14\n\n[General]\nMode: 3\n[Difficulty]\nCircleSize:4\n[Events]\n//Break Periods\n2,5000,9000\n2,300,200\n\
             [TimingPoints]\n0,500,4,2,0,40,1,0\n2000,-50,4,2,0,40,0,1\n\
             [HitObjects]\n64,192,1000,1,0,0:0:0:0:\n448,192,1000,1,0\n192,192,1500,128,0,2500:0:0:0:0:\n320,192,800,5,0\nbroken line\n",
        );
        assert_eq!((chart.mode, chart.keys, chart.od, chart.breaks), (3, 4, 5.0, vec![(5000, 9000)]));
        let objects: Vec<_> = chart.objects.iter().map(|o| (o.time, o.lane, o.end, o.kind)).collect();
        assert_eq!(objects, [(800, 2, 800, Kind::Circle), (1000, 0, 1000, Kind::Circle), (1000, 3, 1000, Kind::Circle), (1500, 1, 2500, Kind::Hold)]);
        assert_eq!(chart.timing.iter().map(|point| (point.red, point.kiai)).collect::<Vec<_>>(), [(true, false), (false, true)]);
    }

    #[test]
    fn how_long_things_are_held() {
        let chart = parse(
            "[Difficulty]\nSliderMultiplier:1.4\n[TimingPoints]\n0,500\n1000,-50,4,1,0,100,0,0\n\
             [HitObjects]\n0,0,0,2,0,L|100:0,1,140\n0,0,1000,2,0,L|100:0,2,140\n100,100,3000,12,0,4000\n9,9,99.7,1,0\n",
        );
        let ends: Vec<_> = chart.objects.iter().map(|o| (o.time, o.end, o.kind)).collect();
        // a beat; two times half a beat at twice the speed
        assert_eq!(ends, [(0, 500, Kind::Slider), (99, 99, Kind::Circle), (1000, 1500, Kind::Slider), (3000, 4000, Kind::Spinner)]);
        assert_eq!((chart.keys, parse("").objects.len()), (0, 0));
    }
}
