#[tauri::command]
fn prototype_status() -> &'static str {
    "Rust backend connected — isolated Tauri experiment"
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![prototype_status])
        .run(tauri::generate_context!())
        .expect("error while starting SaraSonix Rust prototype");
}

#[cfg(test)]
mod tests {
    #[test]
    fn reports_prototype_identity() {
        assert!(super::prototype_status().contains("Rust backend"));
    }
}
