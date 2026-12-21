ALTER TABLE inbox_handoffs ADD COLUMN message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL;
CREATE INDEX inbox_handoff_message ON inbox_handoffs(message_id);
UPDATE inbox_handoffs SET message_id=(
    SELECT max(m.id) FROM messages m
    WHERE m.thread_id=inbox_handoffs.thread_id AND m.inbox_alert=1
      AND instr(m.body,'알림 #'||inbox_handoffs.notice_id||' · ')>0)
WHERE thread_id IS NOT NULL;
