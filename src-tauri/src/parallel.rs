//! The same work on many things, on several threads.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

/// As many as there are, but the rest of the computer has things to do, too.
pub fn threads() -> usize {
    thread::available_parallelism().map_or(4, |count| count.get().min(8))
}

/// What came of each, in no order. `work` gives nothing for one to leave it out, and one that makes it panic
/// is left out, too: the others shouldn't suffer from it.
pub fn map<T: Sync, R: Send>(all: &[T], threads: usize, work: impl Fn(&T) -> Option<R> + Sync) -> Vec<R> {
    let next = AtomicUsize::new(0);
    let some = || {
        let mine = std::iter::from_fn(|| all.get(next.fetch_add(1, Ordering::Relaxed)));
        mine.filter_map(|one| catch_unwind(AssertUnwindSafe(|| work(one))).ok()?).collect::<Vec<_>>()
    };
    thread::scope(|scope| {
        let at_work: Vec<_> = (0..threads.min(all.len())).map(|_| scope.spawn(some)).collect();
        at_work.into_iter().flat_map(|thread| thread.join().unwrap_or_default()).collect()
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn each_once() {
        let numbers: Vec<u32> = (0..500).collect();
        let mut halves = super::map(&numbers, 4, |number| {
            assert_ne!(*number, 100, "on purpose");
            (number % 2 == 0).then_some(number / 2)
        });
        halves.sort();
        assert_eq!(halves, (0..250).filter(|half| *half != 50).collect::<Vec<_>>());
        assert!(super::map(&[] as &[u8], 4, |_| Some(1)).is_empty());
    }
}
