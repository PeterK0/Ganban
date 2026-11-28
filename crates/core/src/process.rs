//! Starting programs. Every program the host or the desktop app starts is built here
//! (`scripts/test-no-console.mjs` fails on a `Command::new` anywhere else).
//!
//! On Windows the desktop app is a windowed program with no console. A console program
//! it starts (`git`, `netstat`, `where`, an engine) gets a console window of its own,
//! which flashes up for a moment, or stays open as long as the program runs. These
//! builders start every program without one. Elsewhere they are `Command::new`.

use std::ffi::OsStr;

/// Windows' `CREATE_NO_WINDOW` process-creation flag: the program runs without a console window.
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// A `std::process::Command` that opens no console window on Windows.
pub fn command(program: impl AsRef<OsStr>) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    no_console_window(&mut cmd);
    cmd
}

/// The same, for tokio.
pub fn async_command(program: impl AsRef<OsStr>) -> tokio::process::Command {
    tokio::process::Command::from(command(program))
}

#[cfg(windows)]
fn no_console_window(cmd: &mut std::process::Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn no_console_window(_cmd: &mut std::process::Command) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_builders_name_the_program() {
        assert_eq!(command("git").get_program(), "git");
        assert_eq!(async_command("git").as_std().get_program(), "git");
    }
}
