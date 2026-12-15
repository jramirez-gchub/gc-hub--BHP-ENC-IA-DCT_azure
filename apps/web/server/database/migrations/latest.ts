// Name of the newest migration (ADR 0025 section 9). A file of its own, without the migration code: the app imports it
// (through schema-version.ts) to check the schema at startup, and the code of the migrations stays out of the app.
// Change it in the same change that adds a migration to index.ts (a test of the database suite checks both).
export const LATEST_MIGRATION = '0005_episode_path_occupancy'
