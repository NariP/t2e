DROP TRIGGER memories_ad;
DROP TRIGGER memories_ai;
DROP TRIGGER memories_au;
DROP TABLE memories_fts;
CREATE VIRTUAL TABLE memories_fts USING fts5(body,excerpt,content='memories',content_rowid='id',tokenize='trigram');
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
INSERT INTO memories_fts(memories_fts) VALUES('rebuild');

CREATE VIRTUAL TABLE messages_fts USING fts5(body,content='messages',content_rowid='id',tokenize='trigram');
CREATE TRIGGER messages_ai AFTER INSERT ON messages WHEN new.internal=0 BEGIN
    INSERT INTO messages_fts(rowid,body) VALUES(new.id,new.body);
END;
CREATE TRIGGER messages_ad AFTER DELETE ON messages WHEN old.internal=0 BEGIN
    INSERT INTO messages_fts(messages_fts,rowid,body) VALUES('delete',old.id,old.body);
END;
CREATE TRIGGER messages_au AFTER UPDATE OF body,internal ON messages BEGIN
    INSERT INTO messages_fts(messages_fts,rowid,body) SELECT 'delete',old.id,old.body WHERE old.internal=0;
    INSERT INTO messages_fts(rowid,body) SELECT new.id,new.body WHERE new.internal=0;
END;
INSERT INTO messages_fts(rowid,body) SELECT id,body FROM messages WHERE internal=0;
