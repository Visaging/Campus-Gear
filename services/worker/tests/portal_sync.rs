use std::process::Command;

#[test]
fn portal_sync_skips_before_database_access_with_or_without_a_user() {
    for args in [&[][..], &["--user-id", "private-test-id"]] {
        // Cargo.toml is a file, so the worker cannot create or open this database.
        let output = Command::new(env!("CARGO_BIN_EXE_worker"))
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .env_clear()
            .env("DATABASE_URL", "file:Cargo.toml/never.db")
            .arg("portal-sync")
            .args(args)
            .output()
            .expect("run worker");
        let log = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.status.success(), "{log}");
        assert!(log.contains("skipped") && log.contains("CAPTCHA"), "{log}");
        assert!(!log.contains("private-test-id"));
        assert!(!log.contains("worker database ready"));
    }
}
