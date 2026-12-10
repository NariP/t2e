use tauri::Manager;
#[tauri::command]
pub async fn youtube_control(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    org: String,
    tab: String,
    action: String,
    value: Option<f64>,
) -> Result<serde_json::Value, String> {
    if webview.label() != "main" {
        return Err("앱에서만 사용할 수 있습니다.".into());
    }
    super::require_addon(&app.state::<crate::profile::ProfileRoot>())?;
    let store = crate::browser::scope(&app, &org)?;
    let tab = uuid::Uuid::parse_str(&tab).map_err(|_| "유효한 재생 탭을 선택해 주세요.")?;
    let label = crate::browser::tab_label(store, tab);
    let prefix = &label[..label.len() - 32];
    let view = app
        .get_webview(&label)
        .ok_or("YouTube 탭을 먼저 열어 주세요.")?;
    let host = view
        .url()
        .map_err(|_| "주소 오류")?
        .host_str()
        .unwrap_or("")
        .to_string();
    if view.url().map_err(|_| "주소 오류")?.scheme() != "https"
        || !["www.youtube.com", "youtube.com", "music.youtube.com"].contains(&host.as_str())
    {
        return Err("YouTube 페이지에서만 제어할 수 있습니다.".into());
    }
    if ["play", "search_play", "next"].contains(&action.as_str()) {
        for (other_label, other) in app.webviews() {
            if other_label != label
                && other_label.starts_with(prefix)
                && other.url().ok().is_some_and(|url| {
                    matches!(
                        url.host_str(),
                        Some("www.youtube.com" | "youtube.com" | "music.youtube.com")
                    )
                })
            {
                let _ = other.eval("document.querySelectorAll('video').forEach(v=>v.pause())");
            }
        }
    }
    if action == "video_view" {
        let enabled = value == Some(1.0);
        let css="body *{visibility:hidden!important} #movie_player,#movie_player *{visibility:visible!important} #movie_player{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;z-index:2147483000!important;background:#000!important} #movie_player .html5-video-container{position:absolute!important;inset:0!important;width:100%!important;height:100%!important} #movie_player video{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;object-fit:contain!important} html,body{overflow:hidden!important}";
        let js = if enabled {
            format!("(()=>{{let s=document.getElementById('t2e-video-view');if(!s){{s=document.createElement('style');s.id='t2e-video-view';document.head.append(s)}}s.textContent={};}})()",serde_json::to_string(css).unwrap())
        } else {
            "document.getElementById('t2e-video-view')?.remove()".into()
        };
        view.eval(js).map_err(|_| "영상 화면 전환 실패")?;
        return Ok(serde_json::json!({"visible":enabled}));
    }
    if action == "catalog" {
        let js = format!("({})()", include_str!("youtube-catalog.js"));
        let (tx, rx) = std::sync::mpsc::channel();
        view.eval_with_callback(js, move |result| {
            let _ = tx.send(result);
        })
        .map_err(|_| "검색 결과 읽기 실패")?;
        return tauri::async_runtime::spawn_blocking(move || {
            let result = rx
                .recv_timeout(std::time::Duration::from_secs(5))
                .map_err(|_| "검색 결과 확인 시간 초과")?;
            serde_json::from_str(&result).map_err(|_| "검색 응답 오류".into())
        })
        .await
        .map_err(|_| "검색 결과 오류")?;
    }
    let numeric = match action.as_str() {
        "volume" => {
            let n = value
                .filter(|n| n.is_finite() && (0.0..=1.0).contains(n))
                .ok_or("음량 범위 오류")?;
            format!("v.volume={n};v.muted=false;")
        }
        "seek" => {
            let n = value
                .filter(|n| n.is_finite() && *n >= 0.0)
                .ok_or("재생 위치 오류")?;
            format!("if(Number.isFinite(v.duration))v.currentTime=Math.min({n},v.duration);")
        }
        _ => String::new(),
    };
    let code=match action.as_str(){
 "play"|"search_play"=>"v.play().catch(()=>v.dataset.t2ePlayError='YouTube 화면에서 재생 버튼을 눌러 주세요.');",
 "pause"=>"v.pause();delete v.dataset.t2ePlayError;",
 "previous"=>"",
 "volume"|"seek"=>numeric.as_str(),
 "next"=>"",
 "mute"=>"v.muted=!v.muted;","state"|"repeat"|"shuffle"=>"",_=>return Err("지원하지 않는 재생 제어입니다.".into())};
    let search = if action == "search_play" {
        format!(
            "const search=({})();if(search)return search;",
            include_str!("youtube-search.js")
        )
    } else {
        String::new()
    };
    let modes = format!(
        "const modes=({})({},v);if(modes.error)return {{ready:true,error:modes.error}};",
        include_str!("youtube-modes.js"),
        serde_json::to_string(&action).unwrap()
    );
    let queue = format!(
        "const queue=({})({},v,modes);if(queue.error||queue.navigated)return queue;",
        include_str!("youtube-queue.js"),
        serde_json::to_string(&action).unwrap()
    );
    let metadata = r#"const data=document.querySelector('#movie_player')?.getVideoData?.();const videoId=data?.video_id||new URL(location.href).searchParams.get('v');const title=data?.title||(document.querySelector('h1.ytd-watch-metadata')?.textContent||document.title).trim().replace(/ - YouTube$/,'');const thumbnail=videoId&&/^[a-zA-Z0-9_-]{11}$/.test(videoId)?'https://i.ytimg.com/vi/'+videoId+'/hqdefault.jpg':'';"#;
    let js=format!("(()=>{{{}const v=document.querySelector('video');if(!v)return {{ready:false}};{}{}{}{}return {{...modes,...queue,ready:true,paused:v.paused,ended:v.ended,videoId,muted:v.muted,title,thumbnail,currentTime:v.currentTime,duration:Number.isFinite(v.duration)?v.duration:0,volume:v.volume,error:v.dataset.t2ePlayError||undefined}}}})()",search,modes,queue,code,metadata);
    let (tx, rx) = std::sync::mpsc::channel();
    view.eval_with_callback(js, move |result| {
        let _ = tx.send(result);
    })
    .map_err(|_| "재생 제어 실패")?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| "재생 상태 확인 시간 초과")?;
        serde_json::from_str(&result).map_err(|_| "재생 응답 오류".into())
    })
    .await
    .map_err(|_| "재생 제어 오류")?
}
