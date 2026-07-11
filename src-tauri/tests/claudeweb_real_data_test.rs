// Integration test: drives the full claudeweb provider chain against the
// real Claude.ai account export at ~/.claude-web/conversations.json.
// Run: cargo test --test claudeweb_real_data_test -- --nocapture --test-threads=1
//
// Existence rationale: the provider was previously declared "done" but never
// verified end-to-end against real data — the export was in the project's
// data/ dir, not at the provider's expected ~/.claude-web path, so the UI
// showed nothing. This test guards against that regression by asserting the
// scan → load_sessions → load_messages chain returns real content.

#[cfg(test)]
mod integration_tests {
    use claude_code_history_viewer_lib::{commands, providers};

    #[test]
    #[ignore = "requires local ~/.claude-web/conversations.json; run with --ignored"]
    fn test_claudeweb_detect_finds_export() {
        println!("\n=== claudeweb::detect ===");
        let info = providers::claudeweb::detect();
        println!("detect() -> {info:?}");
        let info = info.expect(
            "claudeweb detect() returned None — is ~/.claude-web/conversations.json missing?",
        );
        assert_eq!(info.id, "claudeweb");
        assert!(
            info.is_available,
            "claudeweb detect() reports is_available=false — conversations.json not found at base_path={}",
            info.base_path
        );
        println!("base_path={}", info.base_path);
    }

    #[test]
    #[ignore = "requires local ~/.claude-web/conversations.json; run with --ignored"]
    fn test_claudeweb_scan_projects_returns_real_conversations() {
        println!("\n=== claudeweb::scan_projects ===");
        let projects = providers::claudeweb::scan_projects().expect("scan_projects failed");
        println!("Projects returned: {}", projects.len());

        // The export is one file -> exactly one project.
        assert_eq!(
            projects.len(),
            1,
            "claudeweb scan should yield exactly 1 project (the export file), got {}",
            projects.len()
        );

        let p = &projects[0];
        println!(
            "  Project: name={:?}, session_count={}, message_count={}, provider={:?}, last_modified={:?}",
            p.name, p.session_count, p.message_count, p.provider, p.last_modified
        );
        assert_eq!(p.name, "Claude.ai");
        assert_eq!(p.provider.as_deref(), Some("claudeweb"));
        // The export has 90 conversations as of the snapshot; assert >0 robustly.
        assert!(
            p.session_count > 0,
            "expected at least one session, got {}",
            p.session_count
        );
        assert!(
            p.message_count > 0,
            "expected at least one message, got {}",
            p.message_count
        );
    }

    #[tokio::test]
    #[ignore = "requires local ~/.claude-web/conversations.json; run with --ignored"]
    async fn test_claudeweb_load_sessions_and_messages_full_chain() {
        println!("\n=== claudeweb load_sessions + load_messages full chain ===");

        let projects = providers::claudeweb::scan_projects().expect("scan_projects failed");
        let project = &projects[0];

        // load_provider_sessions is what the frontend actually calls.
        let sessions = commands::multi_provider::load_provider_sessions(
            "claudeweb".to_string(),
            project.path.clone(),
            Some(false),
        )
        .await
        .expect("load_provider_sessions failed");
        println!("sessions returned: {}", sessions.len());
        assert!(
            !sessions.is_empty(),
            "claudeweb load_provider_sessions should return at least one session"
        );

        // Pick the first session and load its messages through the frontend's
        // real entry point (load_provider_messages).
        let session = &sessions[0];
        println!(
            "first session: id={}, path={}, name={:?}, msg_count={}",
            session.session_id, session.file_path, session.project_name, session.message_count
        );
        assert!(
            session.file_path.starts_with("claudeweb://"),
            "session file_path should use the claudeweb:// scheme, got {}",
            session.file_path
        );

        let messages = commands::multi_provider::load_provider_messages(
            "claudeweb".to_string(),
            session.file_path.clone(),
        )
        .await
        .expect("load_provider_messages failed");
        println!("messages loaded: {}", messages.len());
        assert!(
            !messages.is_empty(),
            "claudeweb load_provider_messages should return at least one message"
        );

        // Verify the synthetic-uuid + linear-parent invariant the converter
        // relies on (see claudeweb.rs module doc § "Message identity").
        let first = &messages[0];
        assert!(
            first.uuid.starts_with("claudeweb-"),
            "first message uuid should be synthetic, got {}",
            first.uuid
        );
        assert!(
            first.parent_uuid.is_none(),
            "first message should have no parent, got {:?}",
            first.parent_uuid
        );
        if messages.len() > 1 {
            assert_eq!(
                messages[1].parent_uuid.as_deref(),
                Some(first.uuid.as_str()),
                "second message should link to first's synthetic uuid"
            );
        }
        println!(
            "first msg: uuid={}, parent={:?}, type={}, role={:?}",
            first.uuid, first.parent_uuid, first.message_type, first.role
        );
    }
}
