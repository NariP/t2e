SELECT 'memories', count(*) FROM memories m JOIN spaces s ON s.id=m.space
WHERE m.scope_kind='project' AND m.org<>'' AND m.org<>s.org
UNION ALL
SELECT 'bot_log', count(*) FROM bot_log b JOIN spaces s ON s.id=b.bot WHERE b.org<>s.org
UNION ALL
SELECT 'bot_proposals', count(*) FROM bot_proposals b JOIN spaces s ON s.id=b.bot WHERE b.org<>s.org
UNION ALL
SELECT 'improvement_proposals', count(*) FROM improvement_proposals p JOIN spaces s ON s.id=p.space WHERE p.org<>s.org
UNION ALL
SELECT 'prompt_observations', count(*) FROM prompt_observations p JOIN spaces s ON s.id=p.space WHERE p.org<>s.org
UNION ALL
SELECT 'proposal_tool', count(*) FROM proposal_tool p JOIN threads t ON t.id=p.thread JOIN spaces s ON s.id=t.space
WHERE NOT (s.id='today' AND s.org='') AND p.org<>s.org
UNION ALL
SELECT 'soul_change_notice', count(*) FROM soul_change_notice n JOIN spaces s ON s.id=n.bot WHERE n.org<>s.org
UNION ALL
SELECT 'journal', count(*) FROM journal j JOIN spaces s ON s.id=j.project WHERE j.org<>s.org
