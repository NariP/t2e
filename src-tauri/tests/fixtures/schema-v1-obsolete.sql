-- Legacy tables retained by older profiles but absent from new v1 workspaces.
CREATE TABLE inquiry_candidates(notice INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE);
CREATE TABLE inquiry_rules(addon TEXT NOT NULL,org TEXT NOT NULL,source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,config TEXT NOT NULL,since INTEGER NOT NULL,PRIMARY KEY(addon,org),UNIQUE(org,source));
CREATE TABLE inquiry_runs(addon TEXT NOT NULL,org TEXT NOT NULL,notice INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,state TEXT NOT NULL,detail TEXT NOT NULL,PRIMARY KEY(addon,org,notice));
CREATE TABLE skill_routes(id TEXT PRIMARY KEY,actor TEXT NOT NULL REFERENCES spaces(id),topic TEXT NOT NULL,organization TEXT NOT NULL,source TEXT NOT NULL REFERENCES spaces(id),runner TEXT NOT NULL,folder TEXT NOT NULL,workflow TEXT NOT NULL,UNIQUE(actor,topic,organization));
CREATE INDEX skill_routes_workflow ON skill_routes(workflow);
CREATE TABLE skill_drafts(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,route TEXT NOT NULL REFERENCES skill_routes(id) ON DELETE CASCADE,revision TEXT NOT NULL,report TEXT NOT NULL,PRIMARY KEY(thread,route));
CREATE TABLE skill_last(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,topic TEXT NOT NULL);
CREATE TABLE migration_last_report(singleton INTEGER PRIMARY KEY CHECK(singleton=1),report TEXT NOT NULL);
CREATE TABLE browser_publications(ticket TEXT PRIMARY KEY,org TEXT NOT NULL,origin TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE INDEX browser_pub_org ON browser_publications(org,created);
