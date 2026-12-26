use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use tauri::{Manager, WebviewWindow};

const CORNER_RADIUS: f64 = 14.0;
const FILL_TOLERANCE: f64 = 2.0;

static APPLYING: AtomicBool = AtomicBool::new(false);
static LAST_RADIUS_BITS: AtomicU64 = AtomicU64::new(u64::MAX);

fn sizes_fill(window_width: f64, window_height: f64, screen_width: f64, screen_height: f64) -> bool {
    (window_width - screen_width).abs() <= FILL_TOLERANCE
        && (window_height - screen_height).abs() <= FILL_TOLERANCE
}

/// Read zoom/fullscreen from AppKit directly. Tao's `is_maximized` temporarily
/// adds a title bar on borderless windows, which fires resize and can loop.
unsafe fn ns_window_filled(ns_window: &objc2_app_kit::NSWindow) -> bool {
    use objc2_app_kit::NSWindowStyleMask;

    if ns_window.styleMask().contains(NSWindowStyleMask::FullScreen) {
        return true;
    }

    let frame = ns_window.frame();
    let Some(screen) = ns_window.screen() else {
        return false;
    };
    let screen_frame = screen.frame();
    let visible = screen.visibleFrame();
    sizes_fill(
        frame.size.width,
        frame.size.height,
        screen_frame.size.width,
        screen_frame.size.height,
    ) || sizes_fill(
        frame.size.width,
        frame.size.height,
        visible.size.width,
        visible.size.height,
    )
}

fn window_filled(window: &WebviewWindow) -> bool {
    let Ok(ptr) = window.ns_window() else {
        return false;
    };
    unsafe { ns_window_filled(&*(ptr as *mut objc2_app_kit::NSWindow)) }
}

fn current_radius(window: &WebviewWindow) -> f64 {
    if window_filled(window) {
        0.0
    } else {
        CORNER_RADIUS
    }
}

pub fn apply_rounded_corners(window: &WebviewWindow) {
    if APPLYING.swap(true, Ordering::SeqCst) {
        return;
    }

    let radius = current_radius(window);
    let radius_bits = radius.to_bits();
    let previous = LAST_RADIUS_BITS.load(Ordering::SeqCst);
    let first_apply = previous == u64::MAX;
    let radius_changed = previous != radius_bits;

    let Ok(ptr) = window.ns_window() else {
        APPLYING.store(false, Ordering::SeqCst);
        return;
    };

    unsafe {
        use objc2_app_kit::{NSColor, NSWindow};

        let ns_window = &*(ptr as *mut NSWindow);
        if first_apply {
            ns_window.setOpaque(false);
            ns_window.setBackgroundColor(Some(&NSColor::clearColor()));
            ns_window.setHasShadow(true);
        }

        if let Some(content_view) = ns_window.contentView() {
            content_view.setWantsLayer(true);
            if let Some(layer) = content_view.layer() {
                if first_apply || radius_changed {
                    layer.setCornerRadius(radius);
                    layer.setMasksToBounds(true);
                }
            }
        }

        if first_apply || radius_changed {
            ns_window.invalidateShadow();
            LAST_RADIUS_BITS.store(radius_bits, Ordering::SeqCst);
        }
    }

    APPLYING.store(false, Ordering::SeqCst);
}

pub fn watch_rounded_corners(window: WebviewWindow) {
    apply_rounded_corners(&window);
    let watched = window.clone();
    window.on_window_event(move |event| {
        if matches!(
            event,
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. }
        ) {
            apply_rounded_corners(&watched);
        }
    });
}

pub fn setup_main_window(app: &tauri::App) {
    if let Some(window) = app.get_webview_window("main") {
        watch_rounded_corners(window);
    }
}

#[tauri::command]
pub fn macos_window_filled(window: WebviewWindow) -> bool {
    window_filled(&window)
}
