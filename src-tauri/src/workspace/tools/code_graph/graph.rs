use super::index::{File, Index};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, VecDeque},
    path::Path,
};

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

fn modules(file: &File) -> Vec<String> {
    let stem = file.path.rsplit_once('.').unwrap().0;
    let mut names = vec![stem.to_owned()];
    if stem.ends_with("/index")
        || stem.ends_with("/mod")
        || stem.ends_with("/__init__")
        || file.lang == "go"
    {
        names.push(parent(stem).into());
    }
    names
}

fn candidates(file: &File, module: &str) -> Vec<String> {
    let local = if file.prefixed {
        file.path.split_once('/').map_or("", |(_, p)| p)
    } else {
        &file.path
    };
    let dir = parent(local);
    let mut out = vec![];
    match file.lang {
        "rs" => {
            let mut parts = module.trim_end_matches("::").split("::").peekable();
            let mut base = dir;
            if parts.peek() == Some(&"crate") {
                parts.next();
                if let Some((prefix, _)) = local.rsplit_once("src/") {
                    out.push(format!(
                        "{prefix}src/{}",
                        parts.clone().collect::<Vec<_>>().join("/")
                    ));
                }
                base = "";
            } else if parts.peek() == Some(&"self") {
                parts.next();
            } else if parts.peek() == Some(&"super") {
                let base_file = file.path.rsplit('/').next().unwrap_or("");
                if !matches!(base_file, "mod.rs" | "main.rs" | "lib.rs") {
                    parts.next();
                }
                while parts.peek() == Some(&"super") {
                    parts.next();
                    base = parent(base)
                }
            } else {
                out.push(format!(
                    "{}/{}",
                    local.trim_end_matches(".rs"),
                    module.replace("::", "/")
                ));
            }
            out.push(format!("{base}/{}", parts.collect::<Vec<_>>().join("/")));
        }
        "py" => {
            let name = module.trim_start_matches('.');
            let mut base = dir;
            for _ in 1..module.len() - name.len() {
                base = parent(base)
            }
            let path = name.replace('.', "/");
            out.push(format!("{base}/{path}"));
            if name == module {
                out.push(path)
            }
        }
        "go" => out.push(module.into()),
        _ => {
            let path = module
                .rsplit_once('.')
                .filter(|(_, ext)| matches!(*ext, "js" | "ts" | "jsx" | "tsx" | "mjs" | "cjs"))
                .map_or(module, |(stem, _)| stem);
            out.push(format!("{dir}/{path}"));
            if !module.starts_with('.') {
                out.push(path.into())
            }
        }
    }
    out
}

fn normalized(path: &str) -> Option<String> {
    let mut parts = vec![];
    for item in path.split('/') {
        match item {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(item),
        }
    }
    Some(parts.join("/"))
}

struct Graph<'a> {
    files: &'a [File],
    imports: Vec<BTreeSet<usize>>,
    definitions: HashMap<&'a str, Vec<usize>>,
    references: HashMap<&'a str, Vec<usize>>,
}

impl<'a> Graph<'a> {
    fn new(files: &'a [File]) -> Self {
        let mut modules_by_name: HashMap<_, Vec<usize>> = HashMap::new();
        let mut graph = Self {
            files,
            imports: vec![BTreeSet::new(); files.len()],
            definitions: HashMap::new(),
            references: HashMap::new(),
        };
        for (id, file) in files.iter().enumerate() {
            for name in modules(file) {
                let local = if file.prefixed {
                    name.split_once('/').map_or("", |(_, path)| path)
                } else {
                    &name
                };
                let mut suffix = local;
                loop {
                    modules_by_name
                        .entry((file.repo, file.lang, suffix.to_owned()))
                        .or_default()
                        .push(id);
                    if !matches!(file.lang, "py" | "go") {
                        break;
                    }
                    let Some((_, tail)) = suffix.split_once('/') else {
                        break;
                    };
                    suffix = tail;
                }
            }
            for d in &file.facts.defs {
                let ids = graph.definitions.entry(&d.name).or_default();
                if ids.last() != Some(&id) {
                    ids.push(id)
                }
            }
            for symbol in file.facts.refs.keys() {
                graph.references.entry(symbol).or_default().push(id)
            }
        }
        for (id, file) in files.iter().enumerate() {
            for module in &file.facts.imports {
                'resolve: for path in candidates(file, module) {
                    let Some(path) = normalized(&path) else {
                        continue;
                    };
                    let mut key = path.as_str();
                    loop {
                        let mut found = false;
                        for lang in [
                            file.lang,
                            if file.lang == "ts" {
                                "js"
                            } else if file.lang == "js" {
                                "ts"
                            } else {
                                file.lang
                            },
                        ] {
                            if let Some(ids) =
                                modules_by_name.get(&(file.repo, lang, key.to_owned()))
                            {
                                graph.imports[id].extend(ids.iter().copied().filter(|v| *v != id));
                                found = true;
                            }
                        }
                        if found {
                            break 'resolve;
                        }
                        if !matches!(file.lang, "rs" | "go") || !key.contains('/') {
                            break;
                        }
                        key = parent(key);
                    }
                }
            }
        }
        graph
    }

    fn affinity(&self, caller: usize, target: usize) -> u8 {
        let a = &self.files[caller];
        let b = &self.files[target];
        if caller == target {
            5
        } else if a.repo != b.repo
            || a.lang != b.lang && !matches!((a.lang, b.lang), ("js", "ts") | ("ts", "js"))
        {
            0
        } else if self.imports[caller].contains(&target) {
            4
        } else if parent(&a.path) == parent(&b.path) {
            3
        } else {
            1
        }
    }

    fn rank(&self, args: &Value) -> Vec<f64> {
        let focus = args["focusFiles"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let query = args["query"].as_str().unwrap_or("").trim().to_lowercase();
        let mut seed = vec![];
        let mut edges = vec![];
        for (id, file) in self.files.iter().enumerate() {
            let focused = focus.iter().any(|p| {
                p.as_str()
                    .is_some_and(|p| Path::new(&file.path).ends_with(p))
            });
            let matched = !query.is_empty()
                && (file.path.to_lowercase().contains(&query)
                    || file
                        .facts
                        .defs
                        .iter()
                        .any(|d| d.name.to_lowercase().contains(&query))
                    || file
                        .facts
                        .refs
                        .keys()
                        .any(|s| s.to_lowercase().contains(&query)));
            let weight = if focused {
                40.0
            } else if matched {
                16.0
            } else if focus.is_empty() && file.dirty {
                8.0
            } else {
                1.0
            };
            seed.push(weight);
            let mut links = BTreeMap::new();
            for &dest in &self.imports[id] {
                links.insert(dest, 3.0);
            }
            for symbol in file.facts.refs.keys() {
                let Some(ids) = self.definitions.get(symbol.as_str()) else {
                    continue;
                };
                let weight = 1.0 / (ids.len() as f64).sqrt();
                for &dest in ids.iter().take(128) {
                    if dest != id && self.affinity(id, dest) > 0 {
                        *links.entry(dest).or_default() += weight;
                    }
                }
            }
            if !links.is_empty() {
                let total = links.values().sum::<f64>();
                for v in links.values_mut() {
                    *v /= total
                }
            }
            edges.push(links)
        }
        let total = seed.iter().sum::<f64>();
        for v in &mut seed {
            *v /= total
        }
        let mut scores = seed.clone();
        for _ in 0..18 {
            let sink: f64 = edges
                .iter()
                .zip(&scores)
                .filter(|(e, _)| e.is_empty())
                .map(|(_, v)| v)
                .sum();
            let mut next: Vec<_> = seed.iter().map(|v| v * (0.15 + 0.85 * sink)).collect();
            for (links, score) in edges.iter().zip(scores) {
                for (&id, weight) in links {
                    next[id] += 0.85 * score * weight
                }
            }
            scores = next;
        }
        scores
    }

    fn map(&self, args: &Value) -> Value {
        let scores = self.rank(args);
        let mut ids: Vec<_> = (0..self.files.len()).collect();
        ids.sort_by(|&a, &b| {
            scores[b]
                .total_cmp(&scores[a])
                .then_with(|| self.files[a].path.cmp(&self.files[b].path))
        });
        let limit = super::super::number(args, "maxFiles", 15, 40).max(1) as usize;
        let files: Vec<_> = ids
            .into_iter()
            .take(limit)
            .map(|i| {
                let file = &self.files[i];
                let imports: Vec<_> = self.imports[i]
                    .iter()
                    .map(|&j| &self.files[j].path)
                    .collect();
                json!({
                    "path":file.path,
                    "language":file.lang,
                    "dirty":file.dirty,
                    "score":scores[i],
                    "imports":imports,
                    "symbols":file.facts.defs
                })
            })
            .collect();
        json!({"files":files})
    }

    fn impact(&self, symbol: &str, args: &Value) -> Value {
        let depth = super::super::number(args, "depth", 2, 3).max(1);
        let limit = super::super::number(args, "limit", 25, 60).max(1) as usize;
        let tests = args["includeTests"] != false;
        let file = args["file"].as_str().unwrap_or("");
        let mut queue = VecDeque::new();
        let mut visited = BTreeSet::new();
        let mut definitions = vec![];
        for &id in self.definitions.get(symbol).into_iter().flatten() {
            let f = &self.files[id];
            if !file.is_empty() && !Path::new(&f.path).ends_with(file) {
                continue;
            }
            for d in &f.facts.defs {
                if d.name == symbol {
                    definitions.push(json!({"path":f.path,"line":d.line,"kind":d.kind,"signature":d.signature,"dirty":f.dirty}))
                }
            }
            queue.push_back((id, symbol, 1));
        }
        let mut affected = vec![];
        let mut related = vec![];
        let mut seen = BTreeSet::new();
        while let Some((target, name, hop)) = queue.pop_front() {
            if !visited.insert((target, name)) {
                continue;
            }
            let Some(callers) = self.references.get(name) else {
                continue;
            };
            let defs = &self.definitions[name];
            for &id in callers {
                let f = &self.files[id];
                let is_test = test_path(&f.path);
                if is_test && !tests {
                    continue;
                }
                let affinity = self.affinity(id, target);
                if affinity == 0
                    || defs
                        .iter()
                        .any(|&other| self.affinity(id, other) > affinity)
                {
                    continue;
                }
                let lines = &f.facts.refs[name];
                let mut enclosing = BTreeSet::new();
                for &line in lines {
                    if let Some(d) = f
                        .facts
                        .defs
                        .iter()
                        .filter(|d| d.line <= line && line <= d.end)
                        .min_by_key(|d| d.end - d.line)
                    {
                        if d.name != name
                            && enclosing.insert(d.name.as_str())
                            && hop < depth
                            && !is_test
                        {
                            queue.push_back((id, &d.name, hop + 1))
                        }
                    }
                }
                if id == target || !seen.insert(id) {
                    continue;
                }
                let item = json!({"path":f.path,"dirty":f.dirty,"depth":hop,"symbol":name,"lines":lines,"enclosingSymbols":enclosing});
                if is_test {
                    related.push(item)
                } else {
                    affected.push(item)
                }
            }
        }
        let summary = json!({"totalDefinitions":definitions.len(),"affectedFiles":affected.len(),"relatedTestFiles":related.len()});
        affected.truncate(limit);
        related.truncate(limit);
        definitions.truncate(limit);
        json!({"symbol":symbol,"definitions":definitions,"affected":affected,"relatedTests":related,"summary":summary})
    }
}

fn test_path(path: &str) -> bool {
    let base = path.rsplit('/').next().unwrap_or("");
    path.split('/')
        .any(|s| matches!(s, "test" | "tests" | "__tests__"))
        || base.starts_with("test_")
        || ["_test.", "_tests.", ".test.", ".spec."]
            .iter()
            .any(|p| base.contains(p))
}

pub(super) fn run(index: Index, args: &Value, symbol: Option<&str>) -> Value {
    let graph = Graph::new(&index.files);
    if let Some(name) = symbol {
        let mut result = graph.impact(name, args);
        result["summary"]["dirtyOverlayFiles"] = json!(index.dirty);
        result
    } else {
        let mut result = graph.map(args);
        result["repositoryCount"] = json!(index.count);
        result["indexedFiles"] = json!(index.files.len());
        result["dirtyOverlayFiles"] = json!(index.dirty);
        result
    }
}
