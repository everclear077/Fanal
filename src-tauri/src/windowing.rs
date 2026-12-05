//! Brings an agent's own window (or hosting terminal) to the front, manages
//! single-instance locking, and toggles launch-at-login on Windows.
//!
//! Fanal never confirms a prompt on the user's behalf. "Open" means exactly
//! that the agent's window becomes the foreground window.

#![cfg(windows)]

use std::path::Path;

use windows_sys::Win32::Foundation::{
    GetLastError, ERROR_ALREADY_EXISTS, HWND, LPARAM,
};
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegGetValueW, RegOpenKeyExW, RegSetValueExW,
    HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ, RRF_RT_REG_SZ,
};
use windows_sys::Win32::System::Threading::{
    AttachThreadInput, CreateMutexW, GetCurrentThreadId,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, EnumWindows, GetForegroundWindow, GetWindowTextLengthW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow, ShowWindow,
    SW_MAXIMIZE, SW_RESTORE, SW_SHOW,
};

struct Search {
    wanted: Vec<u32>,
    found: HWND,
}

unsafe extern "system" fn visit(hwnd: HWND, param: LPARAM) -> i32 {
    unsafe {
        let search = &mut *(param as *mut Search);
        if IsWindowVisible(hwnd) == 0 || GetWindowTextLengthW(hwnd) == 0 {
            return 1;
        }
        let mut owner = 0u32;
        GetWindowThreadProcessId(hwnd, &mut owner);
        if search.wanted.contains(&owner) {
            search.found = hwnd;
            return 0;
        }
        1
    }
}

fn window_for(pids: &[u32]) -> Option<HWND> {
    if pids.is_empty() {
        return None;
    }
    let mut search = Search {
        wanted: pids.to_vec(),
        found: std::ptr::null_mut(),
    };
    unsafe {
        EnumWindows(Some(visit), &mut search as *mut Search as LPARAM);
    }
    if search.found.is_null() {
        None
    } else {
        Some(search.found)
    }
}

/// Focus the window belonging to one of `own_pids`, falling back to `ancestor_pids`
/// (e.g. Windows Terminal or VS Code hosting a CLI agent). Restores minimised
/// windows and optionally maximises based on `maximize`.
pub fn focus(own_pids: &[u32], ancestor_pids: &[u32], maximize: bool) -> bool {
    let Some(hwnd) = window_for(own_pids).or_else(|| window_for(ancestor_pids)) else {
        return false;
    };
    unsafe {
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        } else if !maximize {
            ShowWindow(hwnd, SW_SHOW);
        }
        if maximize {
            ShowWindow(hwnd, SW_MAXIMIZE);
        }
        if SetForegroundWindow(hwnd) != 0 {
            return true;
        }
        // Fallback when Windows' foreground lock blocks direct activation.
        let fg = GetForegroundWindow();
        let fg_tid = if fg.is_null() {
            0
        } else {
            GetWindowThreadProcessId(fg, std::ptr::null_mut())
        };
        let cur_tid = GetCurrentThreadId();
        let attached = fg_tid != 0 && fg_tid != cur_tid && AttachThreadInput(cur_tid, fg_tid, 1) != 0;
        let _ = BringWindowToTop(hwnd);
        let ok = SetForegroundWindow(hwnd) != 0;
        if attached {
            AttachThreadInput(cur_tid, fg_tid, 0);
        }
        ok || !fg.is_null()
    }
}

/// Start an executable detached and return its process id.
pub fn launch(path: &Path) -> Option<u32> {
    use std::process::Command;
    let child = Command::new(path).spawn().ok()?;
    Some(child.id())
}

/// Open a folder in Windows Explorer.
pub fn open_folder(path: &Path) -> Result<(), String> {
    use std::process::Command;
    std::fs::create_dir_all(path).map_err(|err| err.to_string())?;
    Command::new("explorer.exe")
        .arg(path)
        .spawn()
        .map_err(|err| err.to_string())?;
    Ok(())
}

/// Prevent running two overlapping Fanal notches simultaneously.
/// Intentionally keeps the named mutex open for the lifetime of the process.
pub fn acquire_single_instance() -> bool {
    let name: Vec<u16> = "Local\\app.fanal.desktop.single-instance\0"
        .encode_utf16()
        .collect();
    unsafe {
        let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        if handle.is_null() {
            return true;
        }
        GetLastError() != ERROR_ALREADY_EXISTS
    }
}

const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run\0";
const RUN_VALUE: &str = "Fanal\0";

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

pub fn autostart_enabled() -> bool {
    let mut key = std::ptr::null_mut();
    let status = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            wide(RUN_KEY).as_ptr(),
            0,
            KEY_READ,
            &mut key,
        )
    };
    if status != 0 {
        return false;
    }
    let mut bytes = 0u32;
    let exists = unsafe {
        RegGetValueW(
            key,
            std::ptr::null(),
            wide(RUN_VALUE).as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut bytes,
        )
    } == 0
        && bytes > 2;
    unsafe { RegCloseKey(key) };
    exists
}

pub fn set_autostart(enabled: bool) -> Result<(), String> {
    let mut key = std::ptr::null_mut();
    let status = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            wide(RUN_KEY).as_ptr(),
            0,
            std::ptr::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            std::ptr::null(),
            &mut key,
            std::ptr::null_mut(),
        )
    };
    if status != 0 {
        return Err(format!("registry open failed: {status}"));
    }

    let result = if enabled {
        match std::env::current_exe() {
            Ok(exe) => {
                let quoted = format!("\"{}\"\0", exe.display());
                let data = wide(&quoted);
                let bytes = (data.len() * 2) as u32;
                let rc = unsafe {
                    RegSetValueExW(
                        key,
                        wide(RUN_VALUE).as_ptr(),
                        0,
                        REG_SZ,
                        data.as_ptr().cast(),
                        bytes,
                    )
                };
                if rc == 0 {
                    Ok(())
                } else {
                    Err(format!("registry write failed: {rc}"))
                }
            }
            Err(err) => Err(err.to_string()),
        }
    } else {
        let rc = unsafe { RegDeleteValueW(key, wide(RUN_VALUE).as_ptr()) };
        // 2 = ERROR_FILE_NOT_FOUND (already disabled)
        if rc == 0 || rc == 2 {
            Ok(())
        } else {
            Err(format!("registry delete failed: {rc}"))
        }
    };

    unsafe { RegCloseKey(key) };
    result
}
