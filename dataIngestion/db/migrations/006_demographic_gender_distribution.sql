-- Add gender_distribution column to trend_demographic_snapshots
-- Matches dataIngestion/worker.js and aperture-frontend/lib/trends-service.ts

ALTER TABLE trend_demographic_snapshots
  ADD COLUMN IF NOT EXISTS gender_distribution JSONB;
