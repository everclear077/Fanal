# src-tauri

Stop `fanal.exe` before `cargo build`. The linker cannot replace a running binary.

The window is the painted panel in every view. Do not add a transparent band under the lip. That band covers the browser tabs.

A session file holds the conversation. Read status, cwd, or event type only. Do not log, store, or show the rest, and do not commit an agent's own directory.

Claude Desktop keeps one sessions directory per profile. Read every directory. A newer empty one must not hide an older task that is still running.

Codex and ChatGPT are one program. `chatgpt` owns the window and `codex` is the helper. Focusing only `codex` opens nothing.

Never call `MenuBuilder::build`, `tray.set_menu`, `tray.set_icon`, or `tray.set_tooltip` from a synchronous Tauri command, the Win32 main thread, or inside `run_on_main_thread`. Tauri 2 dispatches them synchronously back to the main event loop and deadlocks. Always keep I/O and registry commands `async` (`spawn_blocking`) and call tray updates only from a background worker thread.
