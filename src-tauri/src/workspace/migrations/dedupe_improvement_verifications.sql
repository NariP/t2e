ALTER TABLE improvement_proposals ADD COLUMN state TEXT NOT NULL DEFAULT 'proposed' CHECK(state IN ('proposed','applied','dismissed','rolled_back'));
ALTER TABLE improvement_proposals ADD COLUMN applied_at INTEGER;
ALTER TABLE improvement_proposals ADD COLUMN applied_seq INTEGER;
ALTER TABLE improvement_proposals ADD COLUMN applied_runner TEXT;
ALTER TABLE improvement_proposals ADD COLUMN applied_skill TEXT;

UPDATE improvement_proposals AS p
SET state='applied', applied_skill='repeat-' || tp.id,
    applied_seq=coalesce((SELECT max(o.message_id) FROM prompt_observations o
        WHERE o.org=p.org AND o.space_id=p.space_id AND o.pattern=p.pattern),0)
FROM today_proposals tp JOIN proposal_data pd ON pd.proposal_id=tp.id AND pd.org=tp.org
WHERE p.org IS NOT NULL AND (p.org=tp.org OR (p.org='' AND tp.org='personal' AND p.space_id='today')) AND tp.state='saved'
  AND pd.kind='skill' AND pd.fingerprint='improvement:' || p.id;

DELETE FROM improvement_verifications
WHERE proposal_id NOT IN (
    SELECT id FROM improvement_proposals WHERE org IS NOT NULL AND state='applied'
) OR id NOT IN (
    SELECT max(id) FROM improvement_verifications GROUP BY proposal_id
);
DROP INDEX IF EXISTS proposal_metrics;
CREATE UNIQUE INDEX improvement_verifications_proposal ON improvement_verifications(proposal_id);
