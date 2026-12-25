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

fn polish_cases() -> Vec<Value> {
    let base = "https://generativelanguage.googleapis.com";
    let path = "/v1beta/models/gemini-3.8-flash:generateContent";
    let done = json!({"candidates":[{"finishReason":"STOP","content":{"parts":[
        {"text":"생각","thought":true},{"text":"다듬은 첫 줄"},{"text":"둘째 줄"}]}}],
        "usageMetadata":{"totalTokenCount":42}});
    let mut out = vec![];
    for (name, body, reply) in [
        (
            "polish plain",
            json!({"text":"원문 문장입니다.","humanize":false}),
            done.clone(),
        ),
        (
            "polish humanize",
            json!({"text":"원문\n둘째","humanize":true}),
            done,
        ),
        (
            "polish incomplete",
            json!({"text":"원문","humanize":false}),
            json!({"candidates":[{"finishReason":"MAX_TOKENS","content":{"parts":[{"text":"x"}]}}]}),
        ),
        (
            "polish empty",
            json!({"text":"원문","humanize":false}),
            json!({"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"  ","thought":false}]}}]}),
        ),
        (
            "polish blank input",
            json!({"text":"   ","humanize":false}),
            Value::Null,
        ),
        (
            "polish unknown field",
            json!({"text":"a","humanize":false,"x":1}),
            Value::Null,
        ),
    ] {
        out.push(record(name, vec![reply], |send| {
            super::polish::run(
                &super::manifest::Provider::GeminiText,
                plan(base, path, "POST", Some(body)),
                send,
            )
        }));
    }
    out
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
fn the_text_editor_is_told_to_keep_the_language_the_text_is_written_in() {
    let rules = |case: &Value| -> String {
        let body: Value = serde_json::from_str(case["sent"][0]["body"].as_str().unwrap()).unwrap();
        body["systemInstruction"]["parts"][0]["text"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let cases = polish_cases();
    let (plain, natural) = (rules(&cases[0]), rules(&cases[1]));
    for text in [&plain, &natural] {
        assert!(text.is_ascii(), "{text}");
        assert!(text.contains("Edit the text in the language it is written in."));
        assert!(text.contains("Reply with the edited text only."));
    }
    assert!(!plain.contains("read naturally") && natural.contains("read naturally"));
}

#[test]
fn text_and_generation_adapters_send_and_parse_exactly_the_recorded_bytes() {
    let actual = json!({"polish": polish_cases(), "generation": generation_cases()});
    let golden: Value = serde_json::from_str(include_str!("adapters_golden.json")).unwrap();
    for kind in ["polish", "generation"] {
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
