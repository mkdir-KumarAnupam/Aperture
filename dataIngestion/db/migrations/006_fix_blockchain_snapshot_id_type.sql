-- ============================================================================
-- Migration 006: Align blockchain snapshot_id columns with UUID snapshot IDs
--
-- trend_snapshots.id is UUID (001_initial_analytics_schema.sql), whereas
-- blockchain_anchors.snapshot_id and integrity_alerts.snapshot_id were created
-- as INTEGER. Converting both to TEXT supports both canonical UUIDs and
-- legacy integer test IDs seamlessly.
-- ============================================================================

ALTER TABLE blockchain_anchors
  ALTER COLUMN snapshot_id TYPE TEXT USING snapshot_id::text;

ALTER TABLE integrity_alerts
  ALTER COLUMN snapshot_id TYPE TEXT USING snapshot_id::text;
