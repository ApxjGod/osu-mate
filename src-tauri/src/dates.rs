//! Times as osu! writes them.

/// "2024-05-29T14:34:56.5+02:00" in ms since 1970.
pub fn read(text: &str) -> Option<i64> {
    let (day, time) = (text.get(..10)?, text.get(11..19)?);
    let [year, month, day] = numbers(day, '-')?;
    let [hour, minute, second] = numbers(time, ':')?;
    let right = "Tt ".contains(&text[10..11]) && (1..=12).contains(&month) && (1..=31).contains(&day) && hour < 24 && minute < 60 && second <= 60;
    if !right {
        return None;
    }
    let mut rest = &text[19..];
    let mut ms = 0;
    if let Some(part) = rest.strip_prefix('.') {
        rest = part.trim_start_matches(|digit: char| digit.is_ascii_digit());
        let digits = &part[..part.len() - rest.len()];
        // three of them, however many there are
        ms = format!("{digits:0<3}").get(..3).filter(|_| !digits.is_empty())?.parse().ok()?;
    }
    let minutes = hour * 60 + minute - ahead(rest)?;
    Some(((days(year, month, day) * 24 * 60 + minutes) * 60 + second) * 1000 + ms)
}

/// Three numbers, with nothing but digits.
fn numbers(text: &str, between: char) -> Option<[i64; 3]> {
    let parts = text.split(between).map(|part| part.bytes().all(|digit| digit.is_ascii_digit()).then(|| part.parse().ok())?);
    parts.collect::<Option<Vec<_>>>()?.try_into().ok()
}

/// How many minutes a time zone is ahead: "Z", "+02:00", "-0500".
fn ahead(zone: &str) -> Option<i64> {
    let sign = match zone.chars().next() {
        None | Some('Z' | 'z') => return (zone.len() < 2).then_some(0),
        Some('+') => 1,
        Some('-') => -1,
        _ => return None,
    };
    let digits = zone[1..].replace(':', "");
    let number: i64 = digits.parse().ok().filter(|_| digits.len() == 4 && digits.bytes().all(|digit| digit.is_ascii_digit()))?;
    Some(sign * (number / 100 * 60 + number % 100))
}

/// Days from 1970 on.
fn days(year: i64, month: i64, day: i64) -> i64 {
    const BEFORE_MONTH: [i64; 12] = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    // this year's 29th of February only counts once it's over
    let full = if month > 2 { year } else { year - 1 };
    let leap_days = full.div_euclid(4) - full.div_euclid(100) + full.div_euclid(400);
    const LEAP_DAYS_1969: i64 = 477;
    (year - 1970) * 365 + leap_days - LEAP_DAYS_1969 + BEFORE_MONTH[month as usize - 1] + day - 1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times() {
        for (text, ms) in [
            ("1970-01-01T00:00:00Z", 0),
            ("1969-12-31T23:59:59Z", -1000),
            ("2024-05-29T12:34:56Z", 1_716_986_096_000),
            ("2024-05-29 12:34:56", 1_716_986_096_000),
            ("2024-05-29T14:34:56+02:00", 1_716_986_096_000),
            ("2024-05-29T07:34:56.5-0500", 1_716_986_096_500),
            ("2000-02-29T00:00:00.123456Z", 951_782_400_123),
            ("2000-03-01T00:00:00Z", 951_868_800_000),
        ] {
            assert_eq!(read(text), Some(ms), "{text}");
        }
        for wrong in ["", "2024-05-29", "2024-13-01T00:00:00Z", "2024-05-29T12:34:56Q", "2024-05-29T12:34:56.Z", "2024-05-29T12:3x:56Z", "2024-05-29T12:34:56+2", "2024-05-2üT12:34:56Z"] {
            assert_eq!(read(wrong), None, "{wrong}");
        }
        // every day comes one after the other
        let all = (1960..2110).flat_map(|year| (1..=12).flat_map(move |month| {
            let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
            let long = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month as usize - 1];
            (1..=long).map(move |day| days(year, month, day))
        }));
        assert!(all.enumerate().all(|(at, day)| day == at as i64 - 3653));
    }
}
