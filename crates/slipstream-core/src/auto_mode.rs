//! Auto mode: after the results screen has been up for 15 s, open a fresh lobby and start its countdown.

pub const AUTO_RESULTS_S: u32 = 15;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AutoState {
    Off,
    Idle,
    /// Counting down on the results screen.
    Results,
    /// A fresh lobby whose countdown auto started.
    Lobby,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AutoAction {
    StartCountdown,
    NewLobby,
}

#[derive(Clone, Debug)]
pub struct AutoMode {
    pub enabled: bool,
    pub state: AutoState,
    pub left: u32,
    pub results_s: u32,
}

impl Default for AutoMode {
    fn default() -> Self {
        AutoMode::new(false)
    }
}

/// Where the game is, for [`AutoMode::set_enabled`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AutoPhase {
    Idle,
    Lobby { countdown_running: bool },
    Results,
    Other,
}

impl AutoMode {
    pub fn new(enabled: bool) -> Self {
        AutoMode { enabled, state: if enabled { AutoState::Idle } else { AutoState::Off }, left: 0, results_s: AUTO_RESULTS_S }
    }

    pub fn set_enabled(&mut self, on: bool, phase: AutoPhase) -> Option<AutoAction> {
        self.enabled = on;
        if !on {
            self.state = AutoState::Off;
            self.left = 0;
            return None;
        }
        if self.state == AutoState::Off {
            self.state = AutoState::Idle;
        }
        match phase {
            AutoPhase::Lobby { countdown_running: false } => Some(AutoAction::StartCountdown),
            AutoPhase::Results if self.state != AutoState::Results => {
                self.state = AutoState::Results;
                self.left = self.results_s;
                None
            }
            _ => None,
        }
    }

    pub fn on_results(&mut self) {
        if self.enabled {
            self.state = AutoState::Results;
            self.left = self.results_s;
        }
    }

    /// One real second passed on the results screen.
    pub fn tick_results(&mut self) -> Option<AutoAction> {
        if !self.enabled || self.state != AutoState::Results {
            return None;
        }
        self.left = self.left.saturating_sub(1);
        if self.left == 0 {
            self.state = AutoState::Lobby;
            return Some(AutoAction::NewLobby);
        }
        None
    }

    pub fn skip_results(&mut self) -> Option<AutoAction> {
        if !self.enabled || self.state != AutoState::Results {
            return None;
        }
        self.state = AutoState::Lobby;
        self.left = 0;
        Some(AutoAction::NewLobby)
    }

    pub fn reset(&mut self) {
        self.left = 0;
        self.state = if self.enabled { AutoState::Idle } else { AutoState::Off };
    }

    pub fn pending(&self) -> bool {
        self.state == AutoState::Results
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn off_by_default() {
        let mut a = AutoMode::default();
        assert_eq!(a.state, AutoState::Off);
        a.on_results();
        assert!(!a.pending());
        assert_eq!(a.tick_results(), None);
    }

    #[test]
    fn results_15s_then_new_lobby() {
        let mut a = AutoMode::new(true);
        a.on_results();
        assert!(a.pending());
        for _ in 0..14 {
            assert_eq!(a.tick_results(), None);
        }
        assert_eq!(a.tick_results(), Some(AutoAction::NewLobby));
        assert_eq!(a.state, AutoState::Lobby);
    }

    #[test]
    fn skip_on_results() {
        let mut a = AutoMode::new(true);
        assert_eq!(a.skip_results(), None);
        a.on_results();
        assert_eq!(a.skip_results(), Some(AutoAction::NewLobby));
    }

    #[test]
    fn turning_on_in_idle_lobby_starts_countdown_and_on_results_starts_timer() {
        let mut a = AutoMode::default();
        assert_eq!(a.set_enabled(true, AutoPhase::Lobby { countdown_running: false }), Some(AutoAction::StartCountdown));
        let mut b = AutoMode::default();
        assert_eq!(b.set_enabled(true, AutoPhase::Lobby { countdown_running: true }), None);
        let mut c = AutoMode::default();
        assert_eq!(c.set_enabled(true, AutoPhase::Results), None);
        assert!(c.pending());
        assert_eq!(c.left, 15);
    }

    #[test]
    fn turning_off_stops_pending_advance() {
        let mut a = AutoMode::new(true);
        a.on_results();
        a.set_enabled(false, AutoPhase::Results);
        assert!(!a.pending());
        assert_eq!(a.tick_results(), None);
    }
}
