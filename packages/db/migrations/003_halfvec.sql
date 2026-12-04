-- Passage vectors in half precision (pgvector halfvec): half the bytes for each vector and its HNSW index, and
-- the eval showed no loss at any stage (RUN-REPORT, Tier B2 item 4). FAQ vectors stay in full precision.
-- Also removes the side-by-side copy used for that measurement, if present.
DROP INDEX IF EXISTS chunks_embedding_half_idx;
ALTER TABLE chunks DROP COLUMN IF EXISTS embedding_half;
DROP INDEX IF EXISTS chunks_embedding_idx;
ALTER TABLE chunks ALTER COLUMN embedding TYPE halfvec(384) USING embedding::halfvec(384);
CREATE INDEX chunks_embedding_idx ON chunks USING hnsw (embedding halfvec_cosine_ops) WITH (m = 16, ef_construction = 64);
