use super::execution::HttpAction;
use serde_json::{json, Value};

fn plan(base: &str, path: &str, method: &'static str, body: Option<Value>) -> HttpAction {
    HttpAction {
        auth: Default::default(),
        response: Default::default(),
        own_server: false,
        oracle_cli: false,
        public_no_credentials: false,
        url: url::Url::parse(base).unwrap().join(path).unwrap(),
        organization: "org".into(),
        connector_id: "connector".into(),
        account: None,
        requires_auth: true,
        method,
        body,
        etag: None,
        headers: vec![],
    }
}

fn record(
    name: &str,
    replies: Vec<Value>,
    run: impl FnOnce(&mut dyn FnMut(&HttpAction) -> Result<Value, String>) -> Result<Value, String>,
) -> Value {
    let mut sent = vec![];
    let mut replies = replies.into_iter();
    let result = run(&mut |call| {
        sent.push(json!({
            "method": call.method,
            "url": call.url.as_str(),
            "body": call.body.as_ref().map(|b| serde_json::to_string(b).unwrap()),
        }));
        Ok(replies.next().unwrap_or(Value::Null))
    });
    json!({
        "case": name,
        "sent": sent,
        "result": match result { Ok(v) => json!({"ok": v}), Err(e) => json!({"err": e}) },
    })
}

type Case = (
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    Option<Value>,
    Vec<Value>,
);
fn generation_cases() -> Vec<Value> {
    const MINI: &str = "https://api.minimax.io";
    const MUSIC: &str = "https://api.mureka.ai";
    const SEED: &str = "https://ark.cn-beijing.volces.com";
    const BYTE: &str = "https://ark.ap-southeast.bytepluses.com";
    let image = json!({"mime":"image/png","data":"aW1hZ2U="});
    let video = json!({"mime":"video/mp4","data":"dmlkZW8="});
    let audio = json!({"mime":"audio/mpeg","data":"YXVkaW8="});
    let tasks = "/api/v3/contents/generations/tasks";
    let cases: Vec<Case> = vec![
        (
            "mini health",
            MINI,
            "/v1/models",
            "health",
            "GET",
            None,
            vec![json!({"data":[]})],
        ),
        (
            "mini health invalid",
            MINI,
            "/v1/models",
            "health",
            "GET",
            None,
            vec![json!({"items":[]})],
        ),
        (
            "mini health rejected",
            MINI,
            "/v1/models",
            "health",
            "GET",
            None,
            vec![json!({"base_resp":{"status_code":1004},"data":[]})],
        ),
        (
            "music health",
            MUSIC,
            "/v1/account/billing",
            "health",
            "GET",
            None,
            vec![json!({"balance":12.5})],
        ),
        (
            "seed health",
            SEED,
            tasks,
            "health",
            "GET",
            None,
            vec![json!({"items":[]})],
        ),
        (
            "byte health",
            BYTE,
            tasks,
            "health",
            "GET",
            None,
            vec![json!({"items":[]})],
        ),
        (
            "byte health invalid",
            BYTE,
            tasks,
            "health",
            "GET",
            None,
            vec![json!({"data":[]})],
        ),
        (
            "health with body",
            MINI,
            "/v1/models",
            "health",
            "GET",
            Some(json!({})),
            vec![],
        ),
        (
            "mini image",
            MINI,
            "/v1/image_generation",
            "image",
            "POST",
            Some(
                json!({"model":"image-01","prompt":"고양이","references":[image.clone()],"ratio":"1:1"}),
            ),
            vec![
                json!({"data":{"image_urls":["https://cdn.example/a.png","https://cdn.example/b.png"]},"base_resp":{"status_code":0}}),
            ],
        ),
        (
            "mini image no refs",
            MINI,
            "/v1/image_generation",
            "image",
            "POST",
            Some(json!({"model":"image-01","prompt":"cat","references":[],"ratio":"16:9"})),
            vec![json!({"choices":[{"url":"https://cdn.example/c.png"}]})],
        ),
        (
            "mini image empty",
            MINI,
            "/v1/image_generation",
            "image",
            "POST",
            Some(json!({"model":"image-01","prompt":"cat","references":[],"ratio":"16:9"})),
            vec![json!({"data":{}})],
        ),
        (
            "mini image video ref",
            MINI,
            "/v1/image_generation",
            "image",
            "POST",
            Some(
                json!({"model":"image-01","prompt":"cat","references":[video.clone()],"ratio":"1:1"}),
            ),
            vec![],
        ),
        (
            "mini image two images",
            MINI,
            "/v1/image_generation",
            "image",
            "POST",
            Some(
                json!({"model":"image-01","prompt":"cat","references":[image.clone(),image.clone()],"ratio":"1:1"}),
            ),
            vec![],
        ),
        (
            "mini video",
            MINI,
            "/v2/video_generation",
            "video",
            "POST",
            Some(
                json!({"model":"video-01","prompt":"바다","references":[image.clone()],"ratio":"16:9","duration":6,"resolution":"768P"}),
            ),
            vec![json!({"task_id":"12345","base_resp":{"status_code":0}})],
        ),
        (
            "mini video wrong resolution",
            MINI,
            "/v2/video_generation",
            "video",
            "POST",
            Some(
                json!({"model":"video-01","prompt":"sea","references":[],"ratio":"16:9","duration":6,"resolution":"720p"}),
            ),
            vec![],
        ),
        (
            "mini video numeric task",
            MINI,
            "/v2/video_generation",
            "video",
            "POST",
            Some(
                json!({"model":"video-01","prompt":"sea","references":[],"ratio":"9:16","duration":15,"resolution":"2K"}),
            ),
            vec![json!({"task_id":987654})],
        ),
        (
            "mini status",
            MINI,
            "/v2/query/video_generation",
            "status",
            "GET",
            Some(json!({"task":"12345"})),
            vec![
                json!({"status":"Success","task":{"content":{"url":"https://cdn.example/v.mp4"}}}),
            ],
        ),
        (
            "mini status processing",
            MINI,
            "/v2/query/video_generation",
            "status",
            "GET",
            Some(json!({"task":"12345"})),
            vec![json!({"status":"Processing"})],
        ),
        (
            "mini status unknown",
            MINI,
            "/v2/query/video_generation",
            "status",
            "GET",
            Some(json!({"task":"12345"})),
            vec![json!({"status":"weird"})],
        ),
        (
            "music music",
            MUSIC,
            "/v1/song/easy-generate",
            "music",
            "POST",
            Some(json!({"model":"auto","prompt":"잔잔한 피아노","references":[],"ratio":"1:1"})),
            vec![json!({"id":"song-1"})],
        ),
        (
            "music with refs",
            MUSIC,
            "/v1/song/easy-generate",
            "music",
            "POST",
            Some(
                json!({"model":"auto","prompt":"piano","references":[audio.clone()],"ratio":"1:1"}),
            ),
            vec![],
        ),
        (
            "music status",
            MUSIC,
            "/v1/song/query",
            "status",
            "GET",
            Some(json!({"task":"song-1"})),
            vec![
                json!({"status":"succeeded","choices":[{"url":"https://cdn.example/s.mp3"},{"url":"https://cdn.example/t.mp3"}]}),
            ],
        ),
        (
            "music status failed",
            MUSIC,
            "/v1/song/query",
            "status",
            "GET",
            Some(json!({"task":"song-1"})),
            vec![json!({"status":"failed"})],
        ),
        (
            "seed video",
            SEED,
            tasks,
            "video",
            "POST",
            Some(
                json!({"model":"seedance-1","prompt":"춤","references":[image.clone(),video.clone(),audio.clone()],"ratio":"4:3","duration":5,"resolution":"480p"}),
            ),
            vec![json!({"id":"cgt-1"})],
        ),
        (
            "seed status",
            SEED,
            tasks,
            "status",
            "GET",
            Some(json!({"task":"cgt-1"})),
            vec![json!({"status":"succeeded","content":{"video_url":"https://cdn.example/d.mp4"}})],
        ),
        (
            "seed status error",
            SEED,
            tasks,
            "status",
            "GET",
            Some(json!({"task":"cgt-1"})),
            vec![json!({"error":{"code":"x"}})],
        ),
        (
            "byte video",
            BYTE,
            tasks,
            "video",
            "POST",
            Some(
                json!({"model":"seedance-1","prompt":"dance","references":[],"ratio":"3:4","duration":4,"resolution":"720p"}),
            ),
            vec![json!({"id":"cgt-2"})],
        ),
        (
            "byte video wrong resolution",
            BYTE,
            tasks,
            "video",
            "POST",
            Some(
                json!({"model":"seedance-1","prompt":"dance","references":[],"ratio":"3:4","duration":4,"resolution":"768P"}),
            ),
            vec![],
        ),
        (
            "byte status",
            BYTE,
            tasks,
            "status",
            "GET",
            Some(json!({"task":"cgt-2"})),
            vec![json!({"status":"running"})],
        ),
        (
            "bad status task",
            BYTE,
            tasks,
            "status",
            "GET",
            Some(json!({"task":"../x"})),
            vec![],
        ),
        (
            "bad ratio",
            MINI,
            "/v1/image_generation",
            "image",
            "POST",
            Some(json!({"model":"image-01","prompt":"cat","references":[],"ratio":"2:1"})),
            vec![],
        ),
        (
            "bad media",
            SEED,
            tasks,
            "video",
            "POST",
            Some(
                json!({"model":"m","prompt":"p","references":[{"mime":"text/plain","data":"eA=="}],"ratio":"1:1","duration":5,"resolution":"480p"}),
            ),
            vec![],
        ),
        (
            "bad duration",
            SEED,
            tasks,
            "video",
            "POST",
            Some(
                json!({"model":"m","prompt":"p","references":[],"ratio":"1:1","duration":16,"resolution":"480p"}),
            ),
            vec![],
        ),
        (
            "missing task id",
            SEED,
            tasks,
            "video",
            "POST",
            Some(
                json!({"model":"m","prompt":"p","references":[],"ratio":"1:1","duration":5,"resolution":"480p"}),
            ),
            vec![json!({})],
        ),
    ];
    cases
        .into_iter()
        .map(|(name, base, path, id, method, body, replies)| {
            record(name, replies, |send| {
                super::generation::run(None, plan(base, path, method, body), id, send)
            })
        })
        .collect()
}

#[test]
fn generation_adapters_send_and_parse_exactly_the_recorded_bytes() {
    let actual = json!({"generation": generation_cases()});
    let golden: Value = serde_json::from_str(include_str!("adapters_golden.json")).unwrap();
    for kind in ["generation"] {
        let (a, g) = (
            actual[kind].as_array().unwrap(),
            golden[kind].as_array().unwrap(),
        );
        assert_eq!(a.len(), g.len(), "{kind} case count");
        for (a, g) in a.iter().zip(g) {
            assert_eq!(a, g, "{}", g["case"]);
        }
    }
}

#[test]
fn vendor_adapters_do_not_leak_sibling_vendor_response_shapes() {
    let mureka_status = plan(
        "https://api.mureka.ai",
        "/v1/song/query",
        "GET",
        Some(json!({"task": "s1"})),
    );
    let err = super::generation::run(None, mureka_status, "status", &mut |_: &HttpAction| {
        Ok(json!({"status": "succeeded", "data": {"image_urls": ["https://cdn.example/wrong.png"]}}))
    })
    .unwrap_err();
    assert_eq!(err, "The provider returned an invalid number of results");

    let mureka_health = plan("https://api.mureka.ai", "/v1/account/billing", "GET", None);
    let ok = super::generation::run(None, mureka_health, "health", &mut |_: &HttpAction| {
        Ok(json!({"balance": 5.0, "base_resp": {"status_code": 1}}))
    })
    .unwrap();
    assert_eq!(ok, json!({"verified": true}));
}

#[test]
fn legacy_notification_manifests_resolve_without_rewriting() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("artifact.json");
    for (id, base, path) in [
        ("figma", "https://api.figma.com", "/v1/files"),
        ("slack", "https://slack.com", "/api/conversations.history"),
        ("telegram", "https://telegram.org", "/unread"),
        ("notion", "https://api.notion.com", "/v1/comments"),
    ] {
        let raw = json!({"schemaVersion":1,"packageId":id,"name":"Comments","version":"1.0.0","kind":"connector","provider":id,"baseUrl":base,"requiresAuth":true,"actions":[{"id":"collect","title":"Read","operation":"read","path":path}]});
        let bytes = serde_json::to_vec(&raw).unwrap();
        std::fs::write(&file, &bytes).unwrap();
        let m: super::manifest::Manifest =
            serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        m.validate().unwrap();
        let parsed = serde_json::to_value(m).unwrap();
        assert_eq!(parsed["service"], id);
        assert!(parsed.get("provider").is_none());
        assert_eq!(std::fs::read(&file).unwrap(), bytes);
    }
}

#[test]
fn synthetic_notification_declaration() {
    let data = json!({
        "id": "demo",
        "origins": [
            "https://notes.example"
        ],
        "names": {
            "en": "Demo",
            "ko": "Demo"
        },
        "auth": {
            "kind": "header",
            "header": "X-Key"
        },
        "inboxService": "demo",
        "ask": [
            {
                "key": "target",
                "pattern": "token"
            }
        ],
        "does": {
            "notifications": {
                "path": "/feed",
                "method": "GET",
                "each": "/items",
                "skip": [
                    {
                        "present": "/done"
                    }
                ],
                "take": {
                    "id": [
                        "/key"
                    ],
                    "sender": [
                        "/by"
                    ],
                    "body": {
                        "join": "/parts",
                        "paths": [
                            "/value"
                        ],
                        "limit": 100
                    },
                    "at": [
                        "/when"
                    ],
                    "target": [
                        "/key"
                    ]
                },
                "titleChars": 150,
                "urlTemplate": "https://notes.example/{{target}}?id={{id}}",
                "pagination": {
                    "cursorParam": "after",
                    "hasMoreAt": "/more",
                    "nextCursorAt": "/next",
                    "maxPages": 2
                }
            },
            "reply": {
                "method": "POST",
                "path": "/feed",
                "body": {
                    "key": "{{replyTarget}}",
                    "content": "{{text}}"
                },
                "rememberedSendPermission": true,
                "targetField": "key",
                "targetPattern": "token",
                "textField": "content"
            }
        }
    });
    let mut malformed = data.clone();
    malformed["does"]["notifications"]["pagination"]["cursorParam"] = json!("");
    assert!(crate::artifacts::services::parse(&malformed).is_err());
    let mut unsafe_header = data.clone();
    unsafe_header["headers"] = json!({"X-Demo":"v1\r\nAuthorization: secret"});
    assert!(crate::artifacts::services::parse(&unsafe_header).is_err());
    let service = crate::artifacts::services::parse(&data).unwrap();
    let mut plan = plan(
        "https://notes.example",
        "/feed",
        "GET",
        Some(json!({"target":"abc"})),
    );
    plan.auth = super::manifest::Auth::Header {
        header: "X-Key".into(),
    };
    let mut urls = vec![];
    let result = service
        .execute(plan.clone(), "collect", 1234, |call| {
            urls.push(call.url.to_string());
            assert!(call.body.is_none());
            Ok(if urls.len() == 1 {
                json!({"items":[{"done":"yes"}],"more":true,"next":"a&b"})
            } else {
                json!({"items":[{"key":"a/b","by":"Ted","parts":[{"value":"hi"},{"value":"!"}]}]})
            })
        })
        .unwrap();
    assert_eq!(
        urls,
        [
            "https://notes.example/feed",
            "https://notes.example/feed?after=a%26b"
        ]
    );
    assert_eq!(result["items"].as_array().unwrap().len(), 1);
    let row = service
        .normalize("abc", &result["items"][0])
        .unwrap()
        .unwrap();
    assert_eq!(row["body"], "hi!");
    assert_eq!(row["sender"], "Ted");
    assert_eq!(row["url"], "https://notes.example/abc?id=a%2Fb");
    assert!(service
        .execute(plan.clone(), "collect", 1234, |_| Ok(
            json!({"items":[],"more":true,"next":"same"})
        ))
        .unwrap_err()
        .contains("cursor"));
    plan.body = Some(service.reply("abc", "key", "ok").unwrap());
    service
        .execute(plan, "reply", 1234, |call| {
            assert_eq!(call.body, Some(json!({"key":"key","content":"ok"})));
            Ok(json!({}))
        })
        .unwrap();
}

#[test]
fn notification_requests_match_the_recorded_contract() {
    let page = "8288c24c-fb91-44bb-a637-c055110f74b5";
    let first_page = format!("https://api.notion.com/v1/comments?block_id={page}&page_size=100");
    let second_page = format!("{first_page}&start_cursor=next");
    let comments = "https://api.figma.com/v1/files/Design123/comments";
    let cases = [
        (
            "notion",
            "https://api.notion.com",
            "/v1/comments",
            page,
            page,
            vec![
                first_page.as_str(),
                second_page.as_str(),
                "https://api.notion.com/v1/comments",
            ],
            vec![("Notion-Version".to_owned(), "2022-06-28".to_owned())],
            json!({"discussion_id":page,"rich_text":[{"type":"text","text":{"content":"Reply"}}]}),
            vec![
                json!({"results":[{"id":1}],"has_more":true,"next_cursor":"next"}),
                json!({"results":[{"id":2}],"has_more":false}),
            ],
            json!({"results":[{"id":1},{"id":2}]}),
        ),
        (
            "figma",
            "https://api.figma.com",
            "/v1/files",
            "Design123",
            "123",
            vec![comments, comments],
            vec![],
            json!({"comment_id":"123","message":"Reply"}),
            vec![json!({"comments":[{"id":"1"}]})],
            json!({"comments":[{"id":"1"}]}),
        ),
    ];
    for (id, origin, path, target, reply_target, urls, headers, body, pages, output) in cases {
        let service = crate::artifacts::services::by_id(id).unwrap();
        let mut sent = Vec::new();
        let mut pages = pages.into_iter();
        let read = plan(origin, path, "GET", Some(json!({"target":target})));
        let result = service
            .execute(read, "collect", 0, |request| {
                assert_eq!(request.method, "GET");
                assert_eq!(request.headers, headers);
                assert!(request.body.is_none());
                sent.push(request.url.to_string());
                Ok(pages.next().unwrap())
            })
            .unwrap();
        assert!(pages.next().is_none());
        assert_eq!(result, output);
        let args = service.reply(target, reply_target, "Reply").unwrap();
        let write = plan(origin, path, "POST", Some(args));
        service
            .execute(write, "reply", 0, |request| {
                assert_eq!(request.headers, headers);
                assert_eq!(request.method, "POST");
                assert_eq!(
                    serde_json::to_vec(request.body.as_ref().unwrap()).unwrap(),
                    serde_json::to_vec(&body).unwrap()
                );
                sent.push(request.url.to_string());
                Ok(json!({"id":"done"}))
            })
            .unwrap();
        assert_eq!(sent, urls);
    }
}
