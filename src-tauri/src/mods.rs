//! The mods that make another map of a map: Easy, Hard Rock and Mirror. What they do to its numbers is
//! here, what they do to where things are is with each mode. The numbers are lazer's.

use serde::Deserialize;

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Mods {
    pub easy: bool,
    pub hard_rock: bool,
    /// left is right
    pub mirror: bool,
}

/// No map is harder than this.
const MOST: f32 = 10.0;

impl Mods {
    pub const NONE: Mods = Mods { easy: false, hard_rock: false, mirror: false };

    /// Hard Rock's, Easy's, or as it was. Hard Rock wins if there are both.
    fn pick<T>(self, hard: T, easy: T, normal: T) -> T {
        match self {
            Mods { hard_rock: true, .. } => hard,
            Mods { easy: true, .. } => easy,
            _ => normal,
        }
    }

    /// Circle size.
    pub fn cs(self, size: f32) -> f32 {
        self.pick((size * 1.3).min(MOST), size * 0.5, size)
    }
    /// Approach rate or overall difficulty.
    pub fn ar_od(self, value: f32) -> f32 {
        self.pick((value * 1.4).min(MOST), value * 0.5, value)
    }
    /// How much faster osu!taiko's notes come. Hard Rock's 4/3 are from stable, where it also made
    /// the field wider.
    pub fn taiko_velocity(self) -> f64 {
        self.pick(1.4 * 4.0 / 3.0, 0.8, 1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::Mods;

    #[test]
    fn what_they_do_to_the_numbers() {
        let hard = Mods { hard_rock: true, ..Mods::NONE };
        let easy = Mods { easy: true, mirror: true, ..Mods::NONE };
        let near = |a: f64, b: f64| assert!((a - b).abs() < 1e-5, "{a} is not {b}");
        for (mods, cs, ar, speed) in [(Mods::NONE, 4.0, 5.0, 1.0), (hard, 5.2, 7.0, 1.866_667), (easy, 2.0, 2.5, 0.8)] {
            near(mods.cs(4.0).into(), cs);
            near(mods.ar_od(5.0).into(), ar);
            near(mods.taiko_velocity(), speed);
        }
        assert_eq!((hard.cs(9.0), hard.ar_od(8.0)), (10.0, 10.0));
    }
}
