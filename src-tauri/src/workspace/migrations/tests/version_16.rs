use super::*;

#[test]
fn s3b_migration_v16_rekeys_usage_children_without_filling_absent_rows() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 15);
    db.execute_batch(
        "INSERT INTO usage_events(provider,source,event,session,model,at,tokens,usd) VALUES
          ('codex','app','shared','one','large',42,10,NULL),
          ('codex','cli','shared','two','small',92,20,0.5),
          ('claude','app','shared','three','small',62,30,0.1);
         INSERT INTO usage_details(provider,source,event,turn,from_log,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens)
            VALUES('codex','app','shared',1,0,2,3,4,5);
         INSERT INTO usage_log_meta(provider,source,event,profile,hour,long_context)
            VALUES('codex','cli','shared','p',12,1);",
    )
    .unwrap();
    s3b_apply(&mut db, &root, 16);
    assert_eq!(strings(&db, "
        SELECT u.provider||':'||u.source||':'||u.event||':'||u.session||':'||u.model||':'||u.at||':'||u.tokens||':'||coalesce(u.usd,'none')||':'||
               coalesce(d.turn||':'||d.from_log||':'||d.input_tokens||':'||d.output_tokens||':'||d.cache_read_tokens||':'||d.cache_write_tokens,'-')||':'||
               coalesce(l.profile||':'||l.hour||':'||l.long_context,'-')
        FROM usage_events u LEFT JOIN usage_details d ON d.event_id=u.id
        LEFT JOIN usage_log_meta l ON l.event_id=u.id ORDER BY u.provider,u.source"),
        ["claude:app:shared:three:small:62:30:0.1:-:-",
         "codex:app:shared:one:large:42:10:none:1:0:2:3:4:5:-",
         "codex:cli:shared:two:small:92:20:0.5:-:p:12:1"]);
    db.execute(
        "DELETE FROM usage_events WHERE provider='codex' AND source='app'",
        [],
    )
    .unwrap();
    assert_eq!(
        strings(&db, "SELECT cast(count(*) AS text) FROM usage_details"),
        ["0"]
    );
    assert_eq!(
        strings(&db, "SELECT cast(count(*) AS text) FROM usage_log_meta"),
        ["1"]
    );
}
