CREATE TABLE addon_drafts(id TEXT PRIMARY KEY,thread TEXT NOT NULL,org TEXT NOT NULL,project TEXT,bundle TEXT NOT NULL,base TEXT,base_revision INTEGER,base_name TEXT,state TEXT NOT NULL DEFAULT 'draft',artifact TEXT,created INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE async_results(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,kind TEXT NOT NULL,target TEXT NOT NULL,summary TEXT NOT NULL DEFAULT '',handled INTEGER NOT NULL DEFAULT 0,followup INTEGER UNIQUE REFERENCES followups(id) ON DELETE SET NULL,lease INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(thread,kind,target));
CREATE TABLE automatic_prune(id INTEGER PRIMARY KEY CHECK(id=1),day INTEGER NOT NULL);
CREATE TABLE automatic_run_records(memory INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,origin TEXT NOT NULL CHECK(origin='automatic'),request TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL);
CREATE TABLE background_commands(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,recipe TEXT NOT NULL,script TEXT NOT NULL,cwd TEXT NOT NULL,state TEXT NOT NULL,pid INTEGER,started INTEGER,output TEXT NOT NULL DEFAULT '',code INTEGER);
CREATE TABLE balance_sources(org TEXT NOT NULL,service TEXT NOT NULL,config TEXT NOT NULL,PRIMARY KEY(org,service),FOREIGN KEY(org,service) REFERENCES today_balances(org,service) ON DELETE CASCADE);
CREATE TABLE bot_ask(bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,kind TEXT NOT NULL,PRIMARY KEY(bot,kind));
CREATE TABLE bot_auto(id TEXT PRIMARY KEY,origin TEXT UNIQUE NOT NULL,bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,parent TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,project TEXT NOT NULL REFERENCES spaces(id),kind TEXT NOT NULL,phase TEXT NOT NULL,text TEXT NOT NULL,recommendation TEXT NOT NULL,state TEXT NOT NULL,target TEXT REFERENCES threads(id) ON DELETE CASCADE);
CREATE TABLE bot_auto_risk(job TEXT PRIMARY KEY REFERENCES bot_auto(id) ON DELETE CASCADE,category TEXT NOT NULL,design INTEGER NOT NULL);
CREATE TABLE bot_config(bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,definition TEXT,revision INTEGER NOT NULL DEFAULT 0,position INTEGER,motion INTEGER NOT NULL DEFAULT 1,autonomous INTEGER NOT NULL DEFAULT 0);
CREATE TABLE bot_creation_requests(
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL, proposal INTEGER NOT NULL UNIQUE REFERENCES bot_proposals(id),
    PRIMARY KEY(thread,request));
CREATE TABLE bot_daily_received(bot TEXT NOT NULL REFERENCES spaces(id),day TEXT NOT NULL,thread TEXT NOT NULL REFERENCES threads(id),PRIMARY KEY(bot,day));
CREATE TABLE bot_design_reviews(
 design TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
 review TEXT UNIQUE NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
 active TEXT UNIQUE NOT NULL,round INTEGER NOT NULL,state TEXT NOT NULL);
CREATE TABLE bot_flow_jobs(request TEXT PRIMARY KEY,flow TEXT NOT NULL REFERENCES bot_flows(id) ON DELETE CASCADE);
CREATE TABLE bot_flow_templates(id TEXT PRIMARY KEY,bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,draft TEXT NOT NULL);
CREATE TABLE bot_flows(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,body TEXT NOT NULL);
CREATE TABLE bot_handoffs(request TEXT PRIMARY KEY,source TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,bot TEXT NOT NULL REFERENCES spaces(id),thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,prompt TEXT NOT NULL);
CREATE TABLE bot_log(id INTEGER PRIMARY KEY,bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,org TEXT NOT NULL,key TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,date TEXT NOT NULL,source TEXT NOT NULL DEFAULT '',tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags)),created INTEGER NOT NULL,updated INTEGER NOT NULL,UNIQUE(bot,key));
CREATE TABLE bot_memory_sections(bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,data TEXT NOT NULL CHECK(json_valid(data)));
CREATE TABLE bot_plans(id TEXT PRIMARY KEY,bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,body TEXT NOT NULL);
CREATE TABLE bot_profile_revisions(
        bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,revision INTEGER NOT NULL);
CREATE TABLE bot_proposal_notes(proposal INTEGER PRIMARY KEY REFERENCES bot_proposals(id) ON DELETE CASCADE,reason TEXT NOT NULL,messages TEXT NOT NULL);
CREATE TABLE bot_proposals(id INTEGER PRIMARY KEY,org TEXT NOT NULL,bot TEXT REFERENCES spaces(id),version INTEGER NOT NULL,definition TEXT NOT NULL,state TEXT NOT NULL);
CREATE TABLE bot_receipts(
 parent TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
 child TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
 request TEXT NOT NULL,status TEXT NOT NULL,phase TEXT NOT NULL,body TEXT NOT NULL,due INTEGER,
 PRIMARY KEY(child,request,status));
CREATE TABLE bot_renderer_settings(bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,meta TEXT NOT NULL DEFAULT '{}',paused INTEGER NOT NULL DEFAULT 0);
CREATE TABLE bot_report(bot TEXT PRIMARY KEY REFERENCES spaces(id),hm TEXT NOT NULL,enabled INTEGER NOT NULL,language TEXT NOT NULL,last_day TEXT);
CREATE TABLE bot_report_batches(
        request TEXT PRIMARY KEY REFERENCES bot_auto(id) ON DELETE CASCADE,
        items TEXT NOT NULL,message INTEGER UNIQUE REFERENCES messages(id) ON DELETE CASCADE);
CREATE TABLE bot_report_summaries(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,bot TEXT NOT NULL,name TEXT NOT NULL,language TEXT NOT NULL,packet TEXT NOT NULL,tries INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL DEFAULT 'pending');
CREATE TABLE chat_previews(id TEXT PRIMARY KEY,org TEXT NOT NULL,project TEXT,source TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,bytes INTEGER NOT NULL DEFAULT 0,content TEXT,url TEXT,expires INTEGER,created INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE client_requests(id TEXT PRIMARY KEY, org TEXT NOT NULL, device TEXT NOT NULL, thread TEXT, prompt TEXT NOT NULL, state TEXT NOT NULL, response TEXT, expires INTEGER NOT NULL);
CREATE TABLE connector_draft_targets(draft TEXT PRIMARY KEY,connector TEXT NOT NULL,revision INTEGER NOT NULL);
CREATE TABLE connector_drafts(id TEXT PRIMARY KEY,thread TEXT NOT NULL,org TEXT NOT NULL,project TEXT,bundle TEXT NOT NULL,template TEXT,region TEXT,hint TEXT,state TEXT NOT NULL DEFAULT 'draft',artifact TEXT,created INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE conversation_context(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,used INTEGER,window INTEGER,cached INTEGER,input INTEGER);
CREATE TABLE conversation_mail(request TEXT PRIMARY KEY,source TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,target TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,action TEXT NOT NULL,instruction TEXT NOT NULL,queue_request TEXT NOT NULL UNIQUE,state TEXT NOT NULL DEFAULT 'queued',closed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE creative_jobs(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,org TEXT NOT NULL,input TEXT NOT NULL,state TEXT NOT NULL,due INTEGER NOT NULL,created INTEGER NOT NULL,remote TEXT NOT NULL DEFAULT '',outputs TEXT NOT NULL DEFAULT '[]',error TEXT NOT NULL DEFAULT '',attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE creative_outputs(job TEXT NOT NULL,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,digest TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(job,digest,name));
CREATE TABLE creative_seen(job TEXT PRIMARY KEY,state TEXT NOT NULL);
CREATE TABLE custom_provider_profiles(
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES custom_providers(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    vault_key_alias TEXT NOT NULL DEFAULT '',
    org_id TEXT,
    is_active INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE custom_providers(
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    kind TEXT NOT NULL,
    base_url TEXT NOT NULL,
    default_model TEXT NOT NULL,
    supports_tools INTEGER NOT NULL,
    supports_vision INTEGER NOT NULL,
    supports_code_mode INTEGER NOT NULL,
    is_local INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE deliveries(request TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,text TEXT NOT NULL,state TEXT NOT NULL);
CREATE TABLE deployment_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE detail_versions(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, controls INTEGER NOT NULL DEFAULT 0, reset INTEGER NOT NULL DEFAULT 0);
CREATE TABLE disabled_workers(id TEXT PRIMARY KEY REFERENCES worker_hosts(id) ON DELETE CASCADE);
CREATE TABLE external_items(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,source_key TEXT NOT NULL,message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,PRIMARY KEY(thread,source_key));
CREATE TABLE external_logs(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, project TEXT NOT NULL,runner TEXT NOT NULL,remote_id TEXT NOT NULL,path TEXT NOT NULL,stamp TEXT NOT NULL DEFAULT '',error TEXT NOT NULL DEFAULT '',UNIQUE(runner,remote_id));
CREATE TABLE feedback_log(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,outcome TEXT NOT NULL,record TEXT NOT NULL CHECK(json_valid(record)));
CREATE TABLE feedback_order(seq INTEGER PRIMARY KEY,message INTEGER UNIQUE NOT NULL REFERENCES renderer_feedback(message) ON DELETE CASCADE);
CREATE TABLE feedback_scan(id INTEGER PRIMARY KEY CHECK(id=1),day TEXT NOT NULL,calls INTEGER NOT NULL);
CREATE TABLE followups(id INTEGER PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,text TEXT NOT NULL,options TEXT NOT NULL,rank INTEGER NOT NULL,state TEXT NOT NULL DEFAULT 'ready',request TEXT NOT NULL DEFAULT(lower(hex(randomblob(16)))),error TEXT NOT NULL DEFAULT '');
CREATE TABLE imported_project_folders(project TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE, approved INTEGER NOT NULL DEFAULT 0);
CREATE TABLE improvement_proposals(
    id INTEGER PRIMARY KEY,org TEXT NOT NULL,space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    pattern TEXT NOT NULL,target TEXT NOT NULL,patch TEXT NOT NULL,reason TEXT NOT NULL,UNIQUE(org,space,pattern,target));
CREATE TABLE improvement_verifications(
    id INTEGER PRIMARY KEY,proposal INTEGER NOT NULL REFERENCES improvement_proposals(id) ON DELETE CASCADE,
    metrics TEXT NOT NULL,created_at INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE inbox_alert_messages(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE);
CREATE TABLE inbox_analysis(
 notice INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
 due INTEGER NOT NULL DEFAULT 0, result TEXT);
CREATE TABLE inbox_archived(notice INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE);
CREATE TABLE inbox_background(org TEXT PRIMARY KEY);
CREATE TABLE inbox_calendar_runs(
            source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE,
            day TEXT NOT NULL,
            ok INTEGER NOT NULL
        );
CREATE TABLE inbox_calendar_snapshot(
            notice INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE,
            day TEXT NOT NULL,
            starts INTEGER NOT NULL DEFAULT 0
        );
CREATE TABLE inbox_error_members(source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,peer TEXT NOT NULL,message INTEGER NOT NULL,group_id TEXT NOT NULL,PRIMARY KEY(source,peer,message));
CREATE TABLE inbox_handoffs(
 bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,notice INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
 thread TEXT REFERENCES threads(id) ON DELETE SET NULL,PRIMARY KEY(bot,notice));
CREATE TABLE inbox_partial(source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE);
CREATE TABLE inbox_paused(source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE);
CREATE TABLE inbox_poll(source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE,attempted INTEGER NOT NULL,next_attempt INTEGER NOT NULL,failures INTEGER NOT NULL DEFAULT 0);
CREATE TABLE inbox_replies(ticket TEXT PRIMARY KEY,notice INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,body TEXT NOT NULL,phase TEXT NOT NULL,source_config TEXT NOT NULL,reviewed_target TEXT NOT NULL,UNIQUE(notice,body));
CREATE TABLE inbox_rules(id INTEGER PRIMARY KEY,org TEXT NOT NULL,field TEXT NOT NULL,term TEXT NOT NULL,label TEXT NOT NULL,UNIQUE(org,field,term));
CREATE TABLE inbox_sources(id TEXT PRIMARY KEY,org TEXT NOT NULL,name TEXT NOT NULL,config TEXT NOT NULL);
CREATE TABLE inbox_todo_sources(
    todo INTEGER PRIMARY KEY REFERENCES journal(id) ON DELETE CASCADE,
    source_ref TEXT NOT NULL,place TEXT NOT NULL,sender TEXT NOT NULL,at INTEGER);
CREATE TABLE inbox_watch_claims(bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,notice INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,token TEXT NOT NULL,due INTEGER NOT NULL,attempts INTEGER NOT NULL,PRIMARY KEY(bot,notice));
CREATE TABLE inbox_watch_sync(bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE);
CREATE TABLE inbox_watches(
 id INTEGER PRIMARY KEY,bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,
 sender TEXT NOT NULL,subject TEXT NOT NULL,priority INTEGER NOT NULL,since INTEGER NOT NULL,UNIQUE(bot,source,sender,subject));
CREATE TABLE journal(id INTEGER PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('todo','journal','memo')),org TEXT NOT NULL,project TEXT REFERENCES spaces(id),day TEXT NOT NULL,tag TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,source INTEGER REFERENCES messages(id) ON DELETE SET NULL,evidence TEXT NOT NULL DEFAULT '');
CREATE TABLE journal_captures(entry INTEGER PRIMARY KEY REFERENCES journal(id) ON DELETE CASCADE,kind TEXT NOT NULL CHECK(kind IN ('idea','reminder')),due INTEGER,delivered INTEGER);
CREATE TABLE journal_destinations(space TEXT PRIMARY KEY REFERENCES spaces(id),thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE);
CREATE TABLE journal_record_keys(key TEXT PRIMARY KEY,entry INTEGER NOT NULL UNIQUE REFERENCES journal(id) ON DELETE CASCADE);
CREATE TABLE live_decisions(decision TEXT PRIMARY KEY REFERENCES thread_decisions(id) ON DELETE CASCADE,thread TEXT NOT NULL,questions TEXT NOT NULL);
CREATE TABLE media_chunks(digest TEXT NOT NULL REFERENCES media_objects(digest) ON DELETE CASCADE, sequence INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(digest,sequence));
CREATE TABLE media_drafts(thread TEXT NOT NULL,digest TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(thread,digest,name),FOREIGN KEY(thread,digest,name) REFERENCES media_links(thread,digest,name) ON DELETE CASCADE);
CREATE TABLE media_links(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,digest TEXT NOT NULL REFERENCES media_objects(digest),name TEXT NOT NULL,PRIMARY KEY(thread,digest,name));
CREATE TABLE media_objects(digest TEXT PRIMARY KEY, size INTEGER NOT NULL);
CREATE TABLE memories(id INTEGER PRIMARY KEY,space TEXT NOT NULL REFERENCES spaces(id), category TEXT NOT NULL CHECK(category IN ('note','run','decision','observation')),body TEXT NOT NULL, org TEXT NOT NULL DEFAULT '', scope_kind TEXT NOT NULL DEFAULT 'project', namespace TEXT NOT NULL DEFAULT 'fact', certainty TEXT NOT NULL DEFAULT 'fact', source_ref TEXT NOT NULL DEFAULT '', excerpt TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1);
CREATE VIRTUAL TABLE memories_fts USING fts5(body,excerpt,content='memories',content_rowid='id',tokenize='unicode61');
CREATE TABLE memory_proposals(decision TEXT PRIMARY KEY REFERENCES thread_decisions(id) ON DELETE CASCADE,space TEXT NOT NULL REFERENCES spaces(id),category TEXT NOT NULL,body TEXT NOT NULL);
CREATE TABLE message_attachments(message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,digest TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(message,digest,name));
CREATE TABLE message_feedback(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,reply INTEGER NOT NULL,positivity INTEGER NOT NULL CHECK(positivity BETWEEN 0 AND 100),correction INTEGER NOT NULL,source TEXT NOT NULL,methods TEXT NOT NULL DEFAULT '[]',at INTEGER NOT NULL);
CREATE TABLE messages(id INTEGER PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,role TEXT NOT NULL,body TEXT NOT NULL, rating TEXT NOT NULL DEFAULT '',feedback TEXT NOT NULL DEFAULT '', edit_version INTEGER NOT NULL DEFAULT 0, request TEXT, run TEXT, internal INTEGER NOT NULL DEFAULT 0);
CREATE TABLE migration_ids(kind TEXT NOT NULL,source TEXT NOT NULL,target TEXT NOT NULL,digest BLOB NOT NULL,PRIMARY KEY(kind,source));
CREATE TABLE notices(id INTEGER PRIMARY KEY,source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,external TEXT NOT NULL,sender TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,place TEXT NOT NULL,reply_target TEXT NOT NULL,attention INTEGER NOT NULL,important INTEGER NOT NULL,unread INTEGER NOT NULL DEFAULT 1,level INTEGER,reacted INTEGER,todo INTEGER REFERENCES journal(id) ON DELETE SET NULL, at INTEGER, url TEXT,UNIQUE(source,external));
CREATE TABLE open_threads(
    org_id TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
    snooze_until INTEGER,
    PRIMARY KEY(org_id,source_ref)
);
CREATE TABLE peer_review_order(request TEXT PRIMARY KEY REFERENCES peer_reviews(request) ON DELETE CASCADE,first_reviewer TEXT NOT NULL CHECK(first_reviewer IN ('claude','codex')));
CREATE TABLE peer_review_pair(request TEXT PRIMARY KEY REFERENCES peer_reviews(request) ON DELETE CASCADE,first_reviewer TEXT NOT NULL,second_reviewer TEXT NOT NULL);
CREATE TABLE peer_reviews(request TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,selection TEXT NOT NULL,snapshot TEXT NOT NULL,stage TEXT NOT NULL,first_reply TEXT NOT NULL DEFAULT '');
CREATE TABLE permissions(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,mode TEXT NOT NULL CHECK(mode IN ('ask','risky','allow')));
CREATE TABLE project_creations(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,request TEXT NOT NULL,project TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,PRIMARY KEY(thread,request));
CREATE TABLE project_folder_cards(token TEXT PRIMARY KEY REFERENCES tool_approvals(token) ON DELETE CASCADE,decision TEXT NOT NULL UNIQUE,target TEXT NOT NULL,move_files INTEGER NOT NULL DEFAULT 0,stamp TEXT);
CREATE TABLE project_parents(org TEXT PRIMARY KEY,path TEXT NOT NULL UNIQUE);
CREATE TABLE project_transfers(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,entry TEXT NOT NULL,project TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,PRIMARY KEY(thread,entry));
CREATE TABLE project_worktrees(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, state TEXT NOT NULL CHECK(state IN ('active','source','removing')));
CREATE TABLE prompt_observations(
    message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,org TEXT NOT NULL,
    space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,pattern TEXT NOT NULL,correction INTEGER NOT NULL);
CREATE TABLE proposal_activity(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,at INTEGER NOT NULL);
CREATE TABLE proposal_card(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,proposal INTEGER NOT NULL REFERENCES today_proposals(id) ON DELETE CASCADE,message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE);
CREATE TABLE proposal_data(id INTEGER PRIMARY KEY REFERENCES today_proposals(id) ON DELETE CASCADE,org TEXT NOT NULL,kind TEXT NOT NULL,fingerprint TEXT NOT NULL,spaces TEXT NOT NULL,action_names TEXT NOT NULL,UNIQUE(org,kind,fingerprint));
CREATE TABLE proposal_details(id INTEGER PRIMARY KEY REFERENCES today_proposals(id) ON DELETE CASCADE,day TEXT NOT NULL,details TEXT NOT NULL);
CREATE TABLE proposal_judgments(id INTEGER PRIMARY KEY,org TEXT NOT NULL,day TEXT NOT NULL,kind TEXT NOT NULL,fingerprint TEXT NOT NULL,outcome TEXT NOT NULL,record TEXT NOT NULL,at INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE proposal_scan(org TEXT PRIMARY KEY,day TEXT NOT NULL);
CREATE TABLE proposal_tool(id INTEGER PRIMARY KEY,org TEXT NOT NULL,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,connector TEXT NOT NULL,action TEXT NOT NULL,at INTEGER NOT NULL);
CREATE TABLE relay_notices(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,delivered INTEGER NOT NULL DEFAULT 0);
CREATE TABLE remote_codes(digest TEXT PRIMARY KEY,org TEXT NOT NULL,writable INTEGER NOT NULL,expires INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE remote_devices(id TEXT PRIMARY KEY,digest TEXT NOT NULL UNIQUE,name TEXT NOT NULL,org TEXT NOT NULL,writable INTEGER NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE remote_preference(id INTEGER PRIMARY KEY CHECK(id=1),restore INTEGER NOT NULL,error TEXT,local_port INTEGER,external_port INTEGER);
CREATE TABLE renderer_connectors(id TEXT PRIMARY KEY,body TEXT NOT NULL);
CREATE TABLE renderer_feedback(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,body TEXT NOT NULL);
CREATE TABLE renderer_journal(entry INTEGER PRIMARY KEY REFERENCES journal(id) ON DELETE CASCADE,public_id TEXT UNIQUE NOT NULL,metadata TEXT NOT NULL);
CREATE TABLE renderer_queue_submissions(request TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,body TEXT NOT NULL,row_id INTEGER NOT NULL);
CREATE TABLE renderer_records(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE renderer_submissions(request TEXT PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE);
CREATE TABLE restart_resume_links(target TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,root TEXT NOT NULL);
CREATE TABLE restart_resumes(request TEXT PRIMARY KEY);
CREATE TABLE routine_runs(id TEXT PRIMARY KEY,routine TEXT NOT NULL REFERENCES routines(id),cause TEXT NOT NULL,due INTEGER NOT NULL,thread TEXT,status TEXT NOT NULL,detail TEXT,UNIQUE(routine,cause));
CREATE TABLE routines(id TEXT PRIMARY KEY,org TEXT NOT NULL,definition TEXT NOT NULL,enabled INTEGER NOT NULL,next_at INTEGER, parent TEXT REFERENCES routines(id) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE run_activities(id INTEGER PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,request TEXT NOT NULL,text TEXT NOT NULL,detail TEXT NOT NULL,at INTEGER NOT NULL);
CREATE TABLE run_jobs(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,record TEXT NOT NULL,started INTEGER NOT NULL DEFAULT 0,short_count INTEGER NOT NULL DEFAULT 0,short_seconds INTEGER NOT NULL DEFAULT 0,subject TEXT,deadline INTEGER,result TEXT);
CREATE TABLE run_lessons(
    org TEXT NOT NULL,
    space TEXT NOT NULL,
    key TEXT NOT NULL,
    method TEXT NOT NULL,
    status TEXT NOT NULL,
    detail TEXT NOT NULL,
    duration_secs INTEGER,
    updated INTEGER NOT NULL,
    PRIMARY KEY(org, space, key)
);
CREATE TABLE run_models(run TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,model TEXT NOT NULL);
CREATE TABLE run_origins(job TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,state TEXT NOT NULL,at INTEGER NOT NULL);
CREATE TABLE run_outcomes(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,request TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(thread,request));
CREATE TABLE run_policy(id INTEGER PRIMARY KEY CHECK(id=1),stall INTEGER NOT NULL);
CREATE TABLE runner_profiles(
    id TEXT PRIMARY KEY,
    runner TEXT NOT NULL,
    label TEXT NOT NULL,
    account_hint TEXT NOT NULL DEFAULT '',
    org_id TEXT,
    is_active INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE runner_returns(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,origin TEXT NOT NULL,profile TEXT NOT NULL,settings TEXT NOT NULL,target TEXT NOT NULL,reset INTEGER,since INTEGER NOT NULL);
CREATE TABLE runner_scratch(thread TEXT PRIMARY KEY,due INTEGER NOT NULL);
CREATE TABLE runner_switch_attempts(root TEXT NOT NULL, runner TEXT NOT NULL, PRIMARY KEY(root, runner));
CREATE TABLE runner_switches(source TEXT PRIMARY KEY,target TEXT NOT NULL UNIQUE,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,root TEXT NOT NULL);
CREATE TABLE saved_requests(id INTEGER PRIMARY KEY,org TEXT NOT NULL,text TEXT NOT NULL,runner TEXT NOT NULL,done INTEGER NOT NULL,created INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE scripts(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),org TEXT NOT NULL,scope TEXT NOT NULL,name TEXT NOT NULL,description TEXT NOT NULL,inputs TEXT NOT NULL,steps TEXT NOT NULL,version INTEGER NOT NULL,runs INTEGER NOT NULL DEFAULT 0,failures INTEGER NOT NULL DEFAULT 0,avg_ms INTEGER NOT NULL DEFAULT 0,last_at INTEGER,UNIQUE(org,scope,name));
CREATE TABLE soul_change_notice(
          id INTEGER PRIMARY KEY,bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          org TEXT NOT NULL,before_rev INTEGER NOT NULL,after_rev INTEGER NOT NULL,
          diff_summary TEXT NOT NULL,acknowledged INTEGER NOT NULL DEFAULT 0,
          message INTEGER NOT NULL,UNIQUE(bot,after_rev));
CREATE TABLE spaces(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))), kind TEXT NOT NULL, name TEXT NOT NULL, org TEXT NOT NULL, path TEXT UNIQUE, connected INTEGER NOT NULL DEFAULT 1, memory TEXT NOT NULL DEFAULT '');
CREATE TABLE storage_reviews(ticket TEXT PRIMARY KEY,thread TEXT NOT NULL,selected TEXT NOT NULL,items TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE swarm_boards(
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    repo_root TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL
, project_id TEXT NOT NULL DEFAULT '', lead_thread TEXT NOT NULL DEFAULT '', lead_bot TEXT, staging_branch TEXT, staging_path TEXT, state TEXT NOT NULL DEFAULT 'active', max_concurrent INTEGER NOT NULL DEFAULT 3, max_depth INTEGER NOT NULL DEFAULT 2, summary TEXT, updated_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE swarm_members(
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    handle TEXT NOT NULL,
    thread_id TEXT,
    role TEXT NOT NULL DEFAULT 'worker',
    bot_id TEXT,
    depth INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL DEFAULT 'idle',
    worktree_branch TEXT,
    worktree_path TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, handle)
);
CREATE TABLE swarm_message_acks(
    board_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    mention_handle TEXT NOT NULL,
    acked_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, message_id, mention_handle)
);
CREATE TABLE swarm_messages(
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    mentions_json TEXT NOT NULL DEFAULT '[]',
    artifacts_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
);
CREATE TABLE swarm_tasks(
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    claimed_by TEXT,
    lease_until INTEGER,
    summary TEXT,
    artifacts_json TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
, detail TEXT NOT NULL DEFAULT '', depends_on_json TEXT NOT NULL DEFAULT '[]', branch TEXT);
CREATE TABLE task_continuations(request TEXT PRIMARY KEY,child TEXT NOT NULL REFERENCES tasks(child) ON DELETE CASCADE,prompt TEXT NOT NULL,delivery TEXT UNIQUE NOT NULL);
CREATE TABLE task_envelopes(child TEXT PRIMARY KEY REFERENCES tasks(child) ON DELETE CASCADE,grants TEXT NOT NULL DEFAULT '[]',refs TEXT NOT NULL DEFAULT '[]',updated INTEGER NOT NULL DEFAULT (unixepoch()));
CREATE TABLE tasks(request TEXT PRIMARY KEY,parent TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,child TEXT UNIQUE NOT NULL REFERENCES threads(id) ON DELETE CASCADE,prompt TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'ready',finished INTEGER, interrupted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE thread_activity(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,updated TEXT NOT NULL);
CREATE TABLE thread_checkpoints(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,through INTEGER NOT NULL,summary TEXT NOT NULL);
CREATE TABLE thread_compacted(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE);
CREATE TABLE thread_context(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,runner TEXT NOT NULL,digest TEXT NOT NULL);
CREATE TABLE thread_context_sections(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,runner TEXT NOT NULL,section TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(thread,runner,section));
CREATE TABLE thread_decisions(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,source TEXT NOT NULL UNIQUE,root TEXT NOT NULL,kind TEXT NOT NULL,prompt TEXT NOT NULL,choices TEXT NOT NULL,options TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',answer TEXT NOT NULL DEFAULT '',resume TEXT UNIQUE, placed INTEGER);
CREATE TABLE thread_handoff(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE);
CREATE TABLE thread_run_settings(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, request TEXT NOT NULL, settings TEXT NOT NULL);
CREATE TABLE thread_sessions(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,runner TEXT NOT NULL,remote TEXT NOT NULL,profile_id TEXT NOT NULL DEFAULT '');
CREATE TABLE threads(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))), space TEXT NOT NULL REFERENCES spaces(id),title TEXT NOT NULL,draft TEXT NOT NULL DEFAULT '',archived INTEGER NOT NULL DEFAULT 0);
CREATE TABLE tickets(ticket TEXT PRIMARY KEY,thread TEXT NOT NULL,org TEXT NOT NULL,space TEXT NOT NULL,project INTEGER NOT NULL,kind TEXT NOT NULL,payload TEXT NOT NULL,card TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',message TEXT,error TEXT,result TEXT,boot TEXT,expires INTEGER NOT NULL,created INTEGER NOT NULL);
CREATE TABLE today_balances(org TEXT NOT NULL,service TEXT NOT NULL,value TEXT NOT NULL,unit TEXT NOT NULL,PRIMARY KEY(org,service));
CREATE TABLE today_dialogues(request TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,status TEXT NOT NULL);
CREATE TABLE today_message_times(
        message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        at INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE today_proposals(id INTEGER PRIMARY KEY,org TEXT NOT NULL,title TEXT NOT NULL,state TEXT NOT NULL);
CREATE TABLE tool_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,tool TEXT NOT NULL DEFAULT '',call TEXT NOT NULL,ticket TEXT,expires INTEGER NOT NULL);
CREATE TABLE usage_cursors(digest TEXT PRIMARY KEY,stamp TEXT NOT NULL,cursor TEXT NOT NULL);
CREATE TABLE usage_details(
        provider TEXT NOT NULL,source TEXT NOT NULL,event TEXT NOT NULL,
        turn INTEGER NOT NULL,from_log INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,output_tokens INTEGER NOT NULL,
        cache_read_tokens INTEGER NOT NULL,cache_write_tokens INTEGER NOT NULL,
        PRIMARY KEY(provider,source,event),
        FOREIGN KEY(provider,source,event) REFERENCES usage_events(provider,source,event) ON DELETE CASCADE
    );
CREATE TABLE usage_events(provider TEXT NOT NULL,source TEXT NOT NULL,event TEXT NOT NULL,session TEXT NOT NULL,model TEXT NOT NULL,at INTEGER NOT NULL,tokens INTEGER NOT NULL,usd REAL,PRIMARY KEY(provider,source,event));
CREATE TABLE usage_limits(provider TEXT NOT NULL,profile_id TEXT NOT NULL DEFAULT '',bucket TEXT NOT NULL,used REAL NOT NULL,reset INTEGER NOT NULL,seen INTEGER NOT NULL,PRIMARY KEY(provider,profile_id,bucket));
CREATE TABLE usage_log_meta(
        provider TEXT NOT NULL,source TEXT NOT NULL,event TEXT NOT NULL,
        profile TEXT NOT NULL,hour INTEGER NOT NULL,long_context INTEGER NOT NULL,
        PRIMARY KEY(provider,source,event),
        FOREIGN KEY(provider,source,event) REFERENCES usage_events(provider,source,event) ON DELETE CASCADE
    );
CREATE TABLE usage_signals(
        provider TEXT NOT NULL,session TEXT NOT NULL,at INTEGER NOT NULL,
        category TEXT NOT NULL,position INTEGER NOT NULL,from_app INTEGER NOT NULL,
        PRIMARY KEY(at,provider,session,category,position)
    );
CREATE TABLE wait_group_items(job TEXT NOT NULL REFERENCES run_jobs(id) ON DELETE CASCADE,idx INTEGER NOT NULL,target TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',outcome TEXT,PRIMARY KEY(job,idx));
CREATE TABLE wait_resumes(job TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,options TEXT NOT NULL,followup INTEGER UNIQUE,lease INTEGER NOT NULL DEFAULT 0);
CREATE TABLE wait_roots(job TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,root TEXT NOT NULL);
CREATE TABLE weekly_memory_candidates(
        org_scope TEXT NOT NULL,project TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        scope_kind TEXT NOT NULL,kind TEXT NOT NULL,pattern TEXT NOT NULL,example TEXT NOT NULL,
        promoted_from_ids TEXT NOT NULL,PRIMARY KEY(org_scope,project,scope_kind,kind,pattern));
CREATE TABLE worker_hosts(id TEXT PRIMARY KEY,org TEXT NOT NULL,name TEXT NOT NULL,alias TEXT NOT NULL,capabilities TEXT NOT NULL, connector_id TEXT, account_id TEXT,UNIQUE(org,alias));
CREATE TABLE workflow_runs(
    id TEXT PRIMARY KEY, artifact TEXT NOT NULL, org TEXT NOT NULL, thread TEXT NOT NULL,
    body TEXT NOT NULL, state TEXT NOT NULL, updated INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE worktree_locks(
    ticket INTEGER PRIMARY KEY,process TEXT NOT NULL,root BLOB NOT NULL,owner_thread TEXT NOT NULL,
    command TEXT NOT NULL,acquired_at INTEGER);
CREATE INDEX async_pending ON async_results(handled) WHERE handled=0;
CREATE INDEX automatic_run_date ON automatic_run_records(created_at);
CREATE INDEX background_queue ON background_commands(state);
CREATE INDEX bot_auto_due ON bot_auto(state);
CREATE INDEX bot_flow_thread ON bot_flows(thread);
CREATE INDEX bot_log_recent ON bot_log(bot,date DESC,id DESC);
CREATE INDEX bot_plans_bot ON bot_plans(bot);
CREATE INDEX bot_proposals_org ON bot_proposals(org,state);
CREATE INDEX bot_proposals_pending ON bot_proposals(id) WHERE state='pending';
CREATE INDEX bot_receipts_due ON bot_receipts(due);
CREATE INDEX client_request_device ON client_requests(device,expires);
CREATE INDEX client_request_org ON client_requests(org,expires);
CREATE INDEX creative_jobs_due ON creative_jobs(state,due);
CREATE UNIQUE INDEX custom_provider_profiles_active_idx
    ON custom_provider_profiles(provider_id) WHERE is_active = 1;
CREATE INDEX deliveries_by_thread ON deliveries(thread,state);
CREATE INDEX followups_order ON followups(thread,state,rank,id);
CREATE INDEX inbox_analysis_pending ON inbox_analysis(due) WHERE result IS NULL AND attempts<3;
CREATE INDEX inbox_errors_group ON inbox_error_members(source,group_id);
CREATE INDEX inbox_feedback ON notices(source,place,sender,reacted);
CREATE INDEX inbox_sources_by_org ON inbox_sources(org,id);
CREATE INDEX journal_due ON journal_captures(due) WHERE due IS NOT NULL AND delivered IS NULL;
CREATE INDEX journal_scope_date ON journal(org,day);
CREATE INDEX mail_by_source ON conversation_mail(source);
CREATE INDEX media_links_by_object ON media_links(digest,thread);
CREATE INDEX memories_by_org_scope ON memories(org,scope_kind,archived,id);
CREATE INDEX memories_by_space ON memories(space,id);
CREATE INDEX messages_by_edit ON messages(thread,edit_version);
CREATE INDEX messages_by_thread ON messages(thread,id);
CREATE INDEX notices_pending ON relay_notices(thread,delivered,message);
CREATE INDEX peer_reviews_by_thread ON peer_reviews(thread);
CREATE INDEX pending_by_thread ON thread_decisions(thread,state);
CREATE INDEX proposal_activity_at ON proposal_activity(at);
CREATE INDEX proposal_day ON proposal_details(day);
CREATE INDEX proposal_metrics ON improvement_verifications(proposal,id);
CREATE INDEX proposal_tool_at ON proposal_tool(at);
CREATE INDEX repeated_prompts ON prompt_observations(org,space,pattern);
CREATE INDEX routine_pending ON routine_runs(status,due);
CREATE INDEX routines_after ON routines(parent) WHERE parent IS NOT NULL;
CREATE INDEX routines_by_org ON routines(org);
CREATE INDEX routines_due ON routines(next_at) WHERE enabled=1 AND next_at IS NOT NULL;
CREATE INDEX run_activities_thread ON run_activities(thread,id);
CREATE INDEX run_jobs_state ON run_jobs(json_extract(record,'$.state'),started);
CREATE INDEX run_jobs_wait ON run_jobs(subject) WHERE subject IS NOT NULL;
CREATE INDEX run_lessons_space ON run_lessons(org, space, updated DESC);
CREATE UNIQUE INDEX runner_profiles_active_idx
    ON runner_profiles(runner) WHERE is_active = 1;
CREATE INDEX saved_requests_org ON saved_requests(org,id);
CREATE INDEX task_continuations_child ON task_continuations(child);
CREATE INDEX tasks_finished ON tasks(state,finished);
CREATE INDEX tasks_parent ON tasks(parent);
CREATE INDEX threads_by_space ON threads(space,archived);
CREATE INDEX tickets_by_thread ON tickets(thread);
CREATE INDEX today_messages_at ON today_message_times(at);
CREATE INDEX usage_period ON usage_events(at);
CREATE INDEX usage_session ON usage_events(provider,session,source);
CREATE INDEX workflow_runs_state ON workflow_runs(state,updated);
CREATE INDEX worktree_queue ON worktree_locks(process,root,ticket);
CREATE TRIGGER background_receipt AFTER UPDATE OF state ON background_commands
WHEN old.state IN ('running','starting') AND new.state IN ('complete','failed','interrupted')
BEGIN
    INSERT INTO async_results(thread,kind,target,summary) VALUES(new.thread,'background',new.id,
    new.recipe||' · '||new.state||coalesce(', exit '||new.code,'')||char(10)||substr(new.output,-2000))
    ON CONFLICT(thread,kind,target) DO UPDATE SET summary=excluded.summary;
END;
CREATE TRIGGER bot_memory_revision AFTER UPDATE OF memory ON spaces
        WHEN new.kind='bot' AND new.memory!=old.memory BEGIN
          INSERT INTO bot_profile_revisions VALUES(new.id,1)
            ON CONFLICT(bot) DO UPDATE SET revision=revision+1;
        END;
CREATE TRIGGER bot_report_fallback AFTER UPDATE OF state ON bot_auto
    WHEN NEW.state IN ('blocked','stopped','uncertain') AND EXISTS(
        SELECT 1 FROM bot_report_batches WHERE request=NEW.id AND message IS NULL)
    BEGIN
        INSERT INTO messages(thread,role,body)
        SELECT NEW.parent,'system',group_concat(json_extract(i.value,'$.body'),char(10)||char(10))
        FROM bot_report_batches b,json_each(b.items) i WHERE b.request=NEW.id;
        UPDATE bot_report_batches SET message=last_insert_rowid() WHERE request=NEW.id;
    END;
CREATE TRIGGER bot_resolved_receipt AFTER UPDATE OF state ON thread_decisions
WHEN NEW.state<>'pending' BEGIN
 DELETE FROM bot_receipts WHERE child=NEW.thread AND request=NEW.root AND status='waiting' AND due IS NOT NULL;
END;
CREATE TRIGGER bot_waiting_receipt AFTER INSERT ON thread_decisions
WHEN NEW.kind='approval' AND NEW.state='pending' BEGIN
 INSERT OR IGNORE INTO bot_receipts
 SELECT t.parent,t.child,NEW.root,'waiting','review',substr(NEW.prompt,1,400),unixepoch()+300
 FROM tasks t JOIN threads p ON p.id=t.parent JOIN spaces b ON b.id=p.space
 WHERE t.child=NEW.thread AND b.kind='bot' AND t.state='ready'
 AND NOT EXISTS(SELECT 1 FROM bot_flow_jobs WHERE request=t.request);
END;
CREATE TRIGGER creative_receipt AFTER UPDATE OF state ON creative_jobs
    WHEN new.state<>old.state AND new.state IN ('done','failed','uncertain','blocked')
    AND EXISTS(SELECT 1 FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=new.thread AND s.org=new.org)
    BEGIN
        INSERT INTO async_results(thread,kind,target,summary)
        VALUES(new.thread,'generation',new.id,'Generation '||new.state||': '||substr(CASE WHEN new.state='done' THEN
            coalesce((SELECT group_concat(name,', ') FROM creative_outputs WHERE job=new.id),new.outputs)
            ELSE new.error END,1,2000))
        ON CONFLICT(thread,kind,target) DO UPDATE SET summary=excluded.summary;
        INSERT INTO messages(thread,role,body) SELECT new.thread,'system','Generation '||new.state||': '||new.error WHERE new.state<>'done';
    END;
CREATE TRIGGER decision_placed AFTER INSERT ON thread_decisions WHEN new.placed IS NULL
        BEGIN UPDATE thread_decisions SET placed=coalesce((SELECT max(id) FROM messages),0) WHERE id=new.id; END;
CREATE TRIGGER detail_conversation_context_delete AFTER delete ON conversation_context
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=old.thread)
            BEGIN INSERT INTO detail_versions(thread,controls) VALUES(old.thread,1)
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_conversation_context_insert AFTER insert ON conversation_context
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=new.thread)
            BEGIN INSERT INTO detail_versions(thread,controls) VALUES(new.thread,1)
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_conversation_context_update AFTER update ON conversation_context
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=new.thread)
            BEGIN INSERT INTO detail_versions(thread,controls) VALUES(new.thread,1)
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_followups_delete AFTER delete ON followups
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=old.thread)
            BEGIN INSERT INTO detail_versions(thread,controls) VALUES(old.thread,1)
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_followups_insert AFTER insert ON followups
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=new.thread)
            BEGIN INSERT INTO detail_versions(thread,controls) VALUES(new.thread,1)
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_followups_update AFTER update ON followups
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=new.thread)
            BEGIN INSERT INTO detail_versions(thread,controls) VALUES(new.thread,1)
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_message_attachments_delete AFTER delete ON message_attachments
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=(SELECT thread FROM messages WHERE id=old.message))
            BEGIN INSERT INTO detail_versions(thread,reset) VALUES((SELECT thread FROM messages WHERE id=old.message),1)
            ON CONFLICT(thread) DO UPDATE SET reset=reset+1; END;
CREATE TRIGGER detail_message_attachments_insert AFTER insert ON message_attachments
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=(SELECT thread FROM messages WHERE id=new.message))
            BEGIN INSERT INTO detail_versions(thread,reset) VALUES((SELECT thread FROM messages WHERE id=new.message),1)
            ON CONFLICT(thread) DO UPDATE SET reset=reset+1; END;
CREATE TRIGGER detail_message_attachments_update AFTER update ON message_attachments
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=(SELECT thread FROM messages WHERE id=new.message))
            BEGIN INSERT INTO detail_versions(thread,reset) VALUES((SELECT thread FROM messages WHERE id=new.message),1)
            ON CONFLICT(thread) DO UPDATE SET reset=reset+1; END;
CREATE TRIGGER detail_message_edit
        AFTER UPDATE OF body,role,request ON messages
        WHEN new.edit_version=old.edit_version AND (new.body IS NOT old.body OR new.role IS NOT old.role OR new.request IS NOT old.request)
        BEGIN UPDATE messages SET edit_version=1+(SELECT max(edit_version) FROM messages WHERE thread=new.thread) WHERE id=new.id; END;
CREATE TRIGGER detail_messages_delete AFTER delete ON messages
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=old.thread)
            BEGIN INSERT INTO detail_versions(thread,reset) VALUES(old.thread,1)
            ON CONFLICT(thread) DO UPDATE SET reset=reset+1; END;
CREATE TRIGGER detail_run_activities_delete AFTER delete ON run_activities
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=old.thread)
            BEGIN INSERT INTO detail_versions(thread,controls) VALUES(old.thread,1)
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_run_activities_insert AFTER insert ON run_activities
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=new.thread)
            BEGIN INSERT INTO detail_versions(thread,controls) VALUES(new.thread,1)
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_run_activities_update AFTER update ON run_activities
            WHEN EXISTS(SELECT 1 FROM threads WHERE id=new.thread)
            BEGIN INSERT INTO detail_versions(thread,controls) VALUES(new.thread,1)
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_thread_decisions_insert AFTER INSERT ON thread_decisions
            BEGIN INSERT INTO detail_versions(thread,controls) SELECT id,1 FROM threads WHERE id IN(new.thread,
                (SELECT parent FROM tasks WHERE child=new.thread),
                (SELECT p.parent FROM tasks p WHERE p.child=(SELECT parent FROM tasks WHERE child=new.thread)))
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER detail_thread_decisions_update AFTER UPDATE OF state,answer ON thread_decisions
            BEGIN INSERT INTO detail_versions(thread,controls) SELECT id,1 FROM threads WHERE id IN(new.thread,
                (SELECT parent FROM tasks WHERE child=new.thread),
                (SELECT p.parent FROM tasks p WHERE p.child=(SELECT parent FROM tasks WHERE child=new.thread)))
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;
CREATE TRIGGER drop_unused_media AFTER DELETE ON media_links BEGIN
 DELETE FROM media_objects WHERE digest=OLD.digest AND NOT EXISTS(SELECT 1 FROM media_links WHERE digest=OLD.digest); END;
CREATE TRIGGER feedback_added AFTER INSERT ON renderer_feedback BEGIN INSERT OR REPLACE INTO feedback_order(message) VALUES(new.message); END;
CREATE TRIGGER feedback_updated AFTER UPDATE ON renderer_feedback BEGIN DELETE FROM feedback_order WHERE message=old.message; INSERT INTO feedback_order(message) VALUES(new.message); END;
CREATE TRIGGER followups_forget_reused_submission AFTER INSERT ON followups BEGIN UPDATE renderer_queue_submissions SET row_id=0 WHERE row_id=new.id; END;
CREATE TRIGGER forget_client_requests AFTER DELETE ON remote_devices BEGIN DELETE FROM client_requests WHERE device=OLD.id; END;
CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
            INSERT INTO memories_fts(memories_fts,rowid,body,excerpt) VALUES('delete',old.id,old.body,old.excerpt);
        END;
CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
            INSERT INTO memories_fts(rowid,body,excerpt) VALUES(new.id,new.body,new.excerpt);
        END;
CREATE TRIGGER memories_au AFTER UPDATE ON memories BEGIN
            INSERT INTO memories_fts(memories_fts,rowid,body,excerpt) VALUES('delete',old.id,old.body,old.excerpt);
            INSERT INTO memories_fts(rowid,body,excerpt) VALUES(new.id,new.body,new.excerpt);
        END;
CREATE TRIGGER renderer_thread_created AFTER INSERT ON threads BEGIN
        INSERT INTO thread_activity VALUES(new.id,strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TRIGGER run_first_state AFTER INSERT ON run_jobs BEGIN
        INSERT INTO run_origins(job,state,at) VALUES(NEW.id,json_extract(NEW.record,'$.state'),json_extract(NEW.record,'$.nextAt'));END;
CREATE TRIGGER runner_scratch_finished AFTER UPDATE OF state ON deliveries
WHEN NEW.state<>'submitted' BEGIN UPDATE runner_scratch SET due=unixepoch()+604800 WHERE thread=NEW.thread; END;
CREATE TRIGGER task_ended AFTER UPDATE OF state ON tasks
WHEN NEW.state IN ('failed','cancelled') AND OLD.state<>NEW.state BEGIN
 UPDATE thread_decisions SET state='cancelled' WHERE thread=NEW.child AND state='pending';
 DELETE FROM bot_receipts WHERE child=NEW.child AND status='waiting';
END;
CREATE TRIGGER task_put_away AFTER UPDATE OF archived ON threads
WHEN NEW.archived=1 AND OLD.archived=0 AND EXISTS(SELECT 1 FROM tasks WHERE child=NEW.id) BEGIN
 UPDATE thread_decisions SET state='cancelled' WHERE thread=NEW.id AND state='pending';
 DELETE FROM bot_receipts WHERE child=NEW.id AND status='waiting';
END;
CREATE TRIGGER task_restarted AFTER UPDATE OF state ON tasks
WHEN NEW.state='ready' AND NEW.interrupted=1 BEGIN
 UPDATE tasks SET interrupted=0 WHERE request=NEW.request;
END;
CREATE TRIGGER wait_resumes_clear_deleted_followup AFTER DELETE ON followups
             BEGIN DELETE FROM wait_resumes WHERE followup=old.id; END;
