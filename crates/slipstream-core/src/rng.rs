//! Small, fast, seedable PRNG (mulberry32), bit-for-bit the same sequence as the classic JavaScript game.

#[derive(Clone, Debug)]
pub struct Rng {
    a: u32,
}

impl Rng {
    pub fn new(seed: u32) -> Self {
        Rng { a: seed }
    }

    /// Next value in [0, 1).
    pub fn next_f64(&mut self) -> f64 {
        self.a = self.a.wrapping_add(0x6d2b_79f5);
        let mut t = self.a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f64) / 4_294_967_296.0
    }

    /// Uniform integer in [0, n).
    pub fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            return 0;
        }
        ((self.next_f64() * n as f64) as usize).min(n - 1)
    }

    /// A fresh 32-bit seed drawn from this generator.
    pub fn seed(&mut self) -> u32 {
        (self.next_f64() * 4_294_967_296.0) as u32
    }

    /// Fisher-Yates shuffle.
    pub fn shuffle<T>(&mut self, v: &mut [T]) {
        for i in (1..v.len()).rev() {
            let j = self.below(i + 1);
            v.swap(i, j);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeded_rng_is_deterministic_and_in_range() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        let mut c = Rng::new(43);
        let xs: Vec<f64> = (0..50).map(|_| a.next_f64()).collect();
        let ys: Vec<f64> = (0..50).map(|_| b.next_f64()).collect();
        let zs: Vec<f64> = (0..50).map(|_| c.next_f64()).collect();
        assert_eq!(xs, ys);
        assert_ne!(xs, zs);
        assert!(xs.iter().all(|x| (0.0..1.0).contains(x)));
    }

    #[test]
    fn matches_the_javascript_mulberry32() {
        // mulberry32(1) first values, from the classic game's implementation.
        let mut r = Rng::new(1);
        let first = r.next_f64();
        assert!((first - 0.6270739405881613).abs() < 1e-12, "{first}");
    }
}
