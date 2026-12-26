//! Points on osu!'s field, and the ways sliders take between them. The curves are those of
//! osu!framework (MIT, ppy Pty Ltd), sum by sum: a slider that's a little longer elsewhere would
//! have its ticks at other times.

use std::ops::{Add, Div, Mul, Sub};

use crate::beatmap;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Vec2 {
    pub x: f32,
    pub y: f32,
}

impl Vec2 {
    pub const ZERO: Vec2 = Vec2::new(0.0, 0.0);

    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }
    pub fn dot(self, other: Vec2) -> f32 {
        self.x * other.x + self.y * other.y
    }
    pub fn length(self) -> f32 {
        self.dot(self).sqrt()
    }
    /// As long as 1.
    pub fn unit(self) -> Vec2 {
        self * (1.0 / self.length())
    }
}

macro_rules! by_parts {
    ($($op:ident $name:ident ($with:ty) $x:expr, $y:expr;)*) => {$(
        impl $op<$with> for Vec2 {
            type Output = Vec2;
            fn $name(self, with: $with) -> Vec2 {
                Vec2::new($x(self, with), $y(self, with))
            }
        }
    )*};
}
by_parts! {
    Add add (Vec2) |a: Vec2, b: Vec2| a.x + b.x, |a: Vec2, b: Vec2| a.y + b.y;
    Sub sub (Vec2) |a: Vec2, b: Vec2| a.x - b.x, |a: Vec2, b: Vec2| a.y - b.y;
    Mul mul (f32) |a: Vec2, by: f32| a.x * by, |a: Vec2, by: f32| a.y * by;
    Div div (f32) |a: Vec2, by: f32| a.x / by, |a: Vec2, by: f32| a.y / by;
}

/// No coordinate is further out.
const FAR: f64 = 131_072.0;
/// Files from here on are lazer's own, where positions aren't whole any more.
const LAZER: i32 = 128;

/// A coordinate as a file has it.
pub fn coordinate(text: Option<&str>, version: i32) -> Option<f32> {
    let value = beatmap::number(text).filter(|value| value.abs() <= FAR)? as f32;
    Some(if version < LAZER { value.trunc() } else { value })
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Shape {
    Line,
    Arc,
    Catmull,
    /// of this degree, if there are enough points for it
    Spline(usize),
}
/// A spline of all its points.
const BEZIER: Shape = Shape::Spline(usize::MAX);

impl Shape {
    fn read(name: &str) -> Shape {
        match name.split_at(name.chars().next().map_or(0, char::len_utf8)) {
            ("B", degree) => degree.parse().ok().filter(|degree| *degree > 0).map_or(BEZIER, Shape::Spline),
            ("L", _) => Shape::Line,
            ("P", _) => Shape::Arc,
            _ => Shape::Catmull,
        }
    }
}

/// Where a slider goes, from its own position: many short straight pieces.
#[derive(Clone, Debug, Default)]
pub struct Path {
    pub points: Vec<Vec2>,
    /// how far along each of them is
    along: Vec<f64>,
}

/// A path as it's written, `B|x:y|x:y`: points, some of which begin a new curve.
pub struct Written(Vec<(Vec2, Option<Shape>)>);

impl Written {
    pub fn read(text: &str, from: Vec2, version: i32) -> Option<Self> {
        let mut points = Vec::new();
        let mut curves = Vec::new();
        for part in text.split('|') {
            if part.chars().next()?.is_alphabetic() {
                curves.push((Shape::read(part), points.len()));
                if points.is_empty() {
                    points.push(Vec2::ZERO);
                }
            } else {
                let mut xy = part.split(':');
                let mut next = || coordinate(Some(xy.next()?), version);
                points.push(Vec2::new(next()?, next()?) - from);
            }
        }
        let mut written = Self(Vec::with_capacity(points.len()));
        for (n, (shape, start)) in curves.iter().enumerate() {
            let end = curves.get(n + 1).map_or(points.len(), |(_, next)| *next);
            written.add(*shape, points.get(*start..end)?, points.get(end).copied(), version)?;
        }
        Some(written)
    }

    /// `next` is where the next curve begins, which is where this one ends.
    fn add(&mut self, shape: Shape, points: &[Vec2], next: Option<Vec2>, version: i32) -> Option<()> {
        let first = *points.first()?;
        let shape = match (shape, points.len() + usize::from(next.is_some())) {
            (Shape::Arc, 3) if version < LAZER && on_a_line(first, points[1], next.unwrap_or_else(|| points[2])) => Shape::Line,
            (Shape::Arc, 4..) => BEZIER,
            (Shape::Arc, count) if count < 3 && version < LAZER => BEZIER,
            _ => shape,
        };
        self.0.push((first, Some(shape)));
        for n in 1..points.len() {
            // a point that's there twice ends a curve and begins another, but not at the very end
            let twice = points[n] == points[n - 1] && n + 1 < points.len();
            let one_piece = shape == Shape::Catmull && n > 1 && version < LAZER;
            if twice && !one_piece {
                self.0.last_mut()?.1 = Some(shape);
            } else {
                self.0.push((points[n], None));
            }
        }
        Some(())
    }

    /// The last point of all, which isn't always where the slider ends.
    pub fn last(&self) -> Vec2 {
        self.0.last().map_or(Vec2::ZERO, |(point, _)| *point)
    }

    /// The path, as long as `length` says.
    pub fn path(&self, length: Option<f64>) -> Path {
        // where it begins is there by itself: an arc only comes close to it
        let mut points: Vec<Vec2> = self.0.first().map(|(point, _)| *point).into_iter().collect();
        // what was lost by leaving out points still counts
        let mut so_far = 0.0;
        let begins: Vec<usize> = (0..self.0.len()).filter(|n| *n == 0 || self.0[*n].1.is_some()).collect();
        for (n, &begin) in begins.iter().enumerate() {
            let end = begins.get(n + 1).copied().unwrap_or(self.0.len() - 1);
            let through: Vec<Vec2> = self.0[begin..=end].iter().map(|(point, _)| *point).collect();
            // the last point begins nothing
            if through.len() > 1 {
                let piece = draw(self.0[begin].1.unwrap_or(Shape::Line), &through, &mut so_far);
                let joined = usize::from(points.last() == piece.first());
                points.extend_from_slice(&piece[joined..]);
            }
        }
        let mut along = vec![0.0];
        for two in points.windows(2) {
            so_far += f64::from((two[1] - two[0]).length());
            along.push(so_far);
        }
        let mut path = Path { points, along };
        if let Some(length) = length.filter(|length| *length != so_far) {
            path.fit(length, so_far);
        }
        path
    }
}

impl Path {
    /// Makes it shorter, or its last piece longer.
    fn fit(&mut self, length: f64, now: f64) {
        if length > now && matches!(self.points[..], [.., a, b] if a == b) {
            // there's no direction to go on in, and osu! leaves it
            self.along.push(now);
            return;
        }
        self.along.pop();
        while length < now && self.along.last().is_some_and(|along| *along >= length) {
            self.along.pop();
            self.points.pop();
        }
        match &mut self.points[..] {
            [.., before, last] => {
                let left = length - self.along.last().copied().unwrap_or(0.0);
                *last = *before + (*last - *before).unit() * left as f32;
                self.along.push(length);
            }
            _ => self.along.push(0.0),
        }
    }

    pub fn length(&self) -> f64 {
        self.along.last().copied().unwrap_or(0.0)
    }

    /// Where it is after a part of it, from 0 to 1.
    pub fn at(&self, part: f64) -> Vec2 {
        let along = part.clamp(0.0, 1.0) * self.length();
        let next = self.along.binary_search_by(|known| known.total_cmp(&along)).unwrap_or_else(|next| next);
        let Some(last) = self.points.last() else { return Vec2::ZERO };
        if next == 0 {
            return self.points[0];
        }
        let Some(to) = self.points.get(next) else { return *last };
        let from = self.points[next - 1];
        let (start, end) = (self.along[next - 1], self.along[next]);
        if (start - end).abs() <= 1e-7 {
            return from;
        }
        from + (*to - from) * ((along - start) / (end - start)) as f32
    }

    /// Turns it over: the sides (`x`) or the top and the bottom.
    pub fn flip(&mut self, x: bool) {
        self.points.iter_mut().for_each(|point| flip(point, x));
    }
}

pub fn flip(point: &mut Vec2, x: bool) {
    let value = if x { &mut point.x } else { &mut point.y };
    *value = -*value;
}

fn on_a_line(a: Vec2, b: Vec2, c: Vec2) -> bool {
    ((b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y)).abs() <= 1e-3
}

fn draw(shape: Shape, points: &[Vec2], lost: &mut f64) -> Vec<Vec2> {
    match shape {
        Shape::Line => points.to_vec(),
        Shape::Catmull => thin_out(&catmull(points), lost),
        Shape::Arc => arc(points).unwrap_or_else(|| spline(points, usize::MAX)),
        Shape::Spline(degree) => spline(points, degree),
    }
}

// ── splines ──

/// Pieces are straight enough when they bend less than this.
const BEND: f32 = 0.25;

fn spline(points: &[Vec2], degree: usize) -> Vec<Vec2> {
    let Some(last) = points.last().filter(|_| points.len() > 1) else { return points.to_vec() };
    let mut drawn = Vec::new();
    let mut to_draw = beziers(points, degree.min(points.len() - 1));
    while let Some(piece) = to_draw.pop() {
        let (left, right) = halves(&piece);
        if piece.windows(3).all(|three| (three[0] - three[1] * 2.0 + three[2]).dot(three[0] - three[1] * 2.0 + three[2]) <= BEND * BEND * 4.0) {
            drawn.push(piece[0]);
            // both halves in a row are twice as many points; every other one, with those beside it
            let row: Vec<Vec2> = left.iter().chain(&right[1..]).copied().collect();
            drawn.extend((1..piece.len() - 1).map(|n| (row[2 * n - 1] + row[2 * n] * 2.0 + row[2 * n + 1]) * 0.25));
        } else {
            to_draw.extend([right, left]);
        }
    }
    drawn.push(*last);
    drawn
}

/// Cuts a Bézier curve in the middle (de Casteljau).
fn halves(points: &[Vec2]) -> (Vec<Vec2>, Vec<Vec2>) {
    let mut middle = points.to_vec();
    let mut left = Vec::with_capacity(points.len());
    let mut right = vec![Vec2::ZERO; points.len()];
    while let Some(&last) = middle.last() {
        left.push(middle[0]);
        right[middle.len() - 1] = last;
        for n in 1..middle.len() {
            middle[n - 1] = (middle[n - 1] + middle[n]) / 2.0;
        }
        middle.pop();
    }
    (left, right)
}

/// A B-spline as Bézier curves (Boehm), the last one first.
fn beziers(points: &[Vec2], degree: usize) -> Vec<Vec<Vec2>> {
    let mut points = points.to_vec();
    let more = points.len() - 1 - degree;
    let mut curves = Vec::with_capacity(more + 1);
    for n in 0..more {
        let mut curve = vec![points[n]];
        for knot in 1..degree {
            curve.push(points[n + 1]);
            for k in 1..=degree - knot {
                let weight = k.min(more - n) as f32;
                points[n + k] = (points[n + k] * weight + points[n + k + 1]) / (weight + 1.0);
            }
        }
        curve.push(points[n + 1]);
        curves.push(curve);
    }
    curves.push(points[more..].to_vec());
    curves.reverse();
    curves
}

// ── Catmull ──

/// pieces from one point to the next
const PIECES: usize = 50;

/// Every piece with its beginning and its end, so most points are there twice.
fn catmull(points: &[Vec2]) -> Vec<Vec2> {
    let mut drawn = Vec::with_capacity(points.len() * PIECES * 2);
    for n in 1..points.len() {
        let (from, to) = (points[n - 1], points[n]);
        let before = if n > 1 { points[n - 2] } else { from };
        let after = points.get(n + 1).copied().unwrap_or(to + to - from);
        let at = |piece: usize| {
            let t = piece as f32 / PIECES as f32;
            let (t2, t3) = (t * t, t * (t * t));
            let on = |a: f32, b: f32, c: f32, d: f32| 0.5 * (2.0 * b + (-a + c) * t + (2.0 * a - 5.0 * b + 4.0 * c - d) * t2 + (-a + 3.0 * b - 3.0 * c + d) * t3);
            Vec2::new(on(before.x, from.x, to.x, after.x), on(before.y, from.y, to.y, after.y))
        };
        drawn.extend((0..PIECES).flat_map(|piece| [at(piece), at(piece + 1)]));
    }
    drawn
}

/// osu! draws only points that are 6 pixels apart, or such a curve would bulge where points are close.
/// How much shorter that makes it is added to `lost`.
fn thin_out(points: &[Vec2], lost: &mut f64) -> Vec<Vec2> {
    let mut kept = Vec::with_capacity(points.len());
    let mut from: Option<Vec2> = None;
    let mut skipped = 0.0;
    for (n, &point) in points.iter().enumerate() {
        let Some(start) = from else {
            kept.push(point);
            from = Some(point);
            continue;
        };
        skipped += f64::from((points[n - 1] - point).length());
        let straight = f64::from((start - point).length());
        if straight > 6.0 || (n + 1) % (PIECES * 2) == 0 || n + 1 == points.len() {
            kept.push(point);
            *lost += skipped - straight;
            (from, skipped) = (None, 0.0);
        }
    }
    kept
}

// ── arcs ──

/// How far a piece of an arc may be off.
const OFF: f32 = 0.1;

/// The arc through three points. None if they're on a line, or nearly, or if there are more or less.
fn arc(points: &[Vec2]) -> Option<Vec<Vec2>> {
    use std::f64::consts::TAU;
    let &[a, b, c] = points else { return None };
    if on_a_line(a, b, c) {
        return None;
    }
    let (ab, bc, ca) = (a - b, b - c, c - a);
    let twice = 2.0 * (a.x * bc.y + b.x * ca.y + c.x * ab.y);
    let [aa, bb, cc] = [a, b, c].map(|point| point.dot(point));
    let centre = Vec2::new(aa * bc.y + bb * ca.y + cc * ab.y, aa * (c - b).x + bb * (a - c).x + cc * (b - a).x) / twice;
    let radius = (a - centre).length();
    let angle = |point: Vec2| f64::from((point - centre).y).atan2(f64::from((point - centre).x));
    let start = angle(a);
    let mut end = angle(c);
    while end < start {
        end += TAU;
    }
    let mut way = end - start;
    let mut direction = 1.0;
    // the other way round, if the middle one is on that side
    if Vec2::new(ca.y, -ca.x).dot(b - a) < 0.0 {
        way = TAU - way;
        direction = -1.0;
    }
    let pieces = if 2.0 * radius <= OFF {
        2
    } else {
        let step = 2.0 * f64::from(1.0 - OFF / radius).acos();
        ((way / step).ceil() as i64).max(2) as usize
    };
    // one that big is as good as a line, and osu! draws it another way
    (pieces < 1000).then(|| {
        let on = |n: usize| start + direction * (n as f64 / (pieces - 1) as f64) * way;
        (0..pieces).map(|n| centre + Vec2::new(on(n).cos() as f32, on(n).sin() as f32) * radius).collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path(text: &str, length: f64) -> Path {
        Written::read(text, Vec2::ZERO, 14).unwrap().path(Some(length).filter(|length| *length > 0.0))
    }
    #[track_caller]
    fn near(point: Vec2, x: f32, y: f32) {
        assert!((point - Vec2::new(x, y)).length() < 0.15, "{point:?} isn't at {x}, {y}");
    }

    #[test]
    fn lines_are_cut_or_go_on() {
        let short = path("L|100:0|100:100", 150.0);
        assert_eq!((short.length(), short.points.len()), (150.0, 3));
        near(short.at(1.0), 100.0, 50.0);
        near(short.at(1.0 / 3.0), 50.0, 0.0);
        near(path("L|100:0", 280.0).at(1.0), 280.0, 0.0);
        near(path("L|100:0|100:100", 50.0).at(1.0), 50.0, 0.0);
        // nowhere to go on to
        assert_eq!(path("L|100:0|100:0", 200.0).length(), 100.0);
        assert_eq!(path("L|0:0", 0.0).length(), 0.0);
    }

    #[test]
    fn arcs_and_curves() {
        // half a circle
        near(path("P|100:100|200:0", 0.0).at(0.5), 100.0, 100.0);
        near(path("P|100:-100|200:0", 0.0).at(0.5), 100.0, -100.0);
        // three on a line, and one with too many points
        near(path("P|50:0|100:0", 0.0).at(0.5), 50.0, 0.0);
        near(path("P|100:-100|100:-100|200:0", 0.0).at(1.0), 200.0, 0.0);
        let curve = path("B|100:-100|200:0", 0.0);
        assert!((curve.length() - 229.5).abs() < 1.0, "{}", curve.length());
        near(curve.at(0.5), 100.0, -50.0);
        near(path("C|100:0|200:0", 0.0).at(0.5), 100.0, 0.0);
        assert!(path("B2|50:80|100:-80|150:80|200:0", 0.0).points.len() > 10);
    }

    #[test]
    fn a_point_twice_begins_another_curve() {
        let corner = path("B|100:0|100:0|100:100", 200.0);
        near(corner.at(0.5), 100.0, 0.0);
        near(corner.at(1.0), 100.0, 100.0);
        near(path("L|50:0|P|100:50|50:100", 0.0).at(1.0), 50.0, 100.0);
    }

    #[test]
    fn what_can_not_be_read() {
        for text in ["", "B|", "B|1:x", "B|1", "B|1:1|L", "B|999999:0"] {
            assert!(Written::read(text, Vec2::ZERO, 14).is_none(), "{text}");
        }
        assert_eq!(coordinate(Some("12.7"), 14), Some(12.0));
        assert_eq!(coordinate(Some("12.5"), 128), Some(12.5));
    }
}
