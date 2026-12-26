//! What someone types in: names and notes, made fit to keep. And ids for what they make.

/// A single line of at most that many letters.
pub fn line(typed: &str, most: usize) -> String {
    cut(&typed.replace(char::is_control, " "), most)
}

/// Can have more than one line.
pub fn lines(typed: &str, most: usize) -> String {
    cut(&typed.replace(|letter: char| letter.is_control() && letter != '\n', ""), most)
}

fn cut(text: &str, most: usize) -> String {
    text.trim().chars().take(most).collect()
}

/// 32 random hex digits.
pub fn id() -> String {
    let mut random = [0; 16];
    // it can only fail on systems that are far too old for the app
    getrandom::fill(&mut random).expect("the system has random numbers");
    format!("{:032x}", u128::from_be_bytes(random))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tidied() {
        assert_eq!([line(" a\nb\t", 9), line("ab cd", 4), lines("\ta\r\nb\n\n", 9)], ["a b", "ab c", "a\nb"]);
        assert!(id().len() == 32 && id() != id());
    }
}
