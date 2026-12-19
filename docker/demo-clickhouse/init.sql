CREATE TABLE IF NOT EXISTS demo.events
(
  id UInt64,
  event_name String,
  created_at DateTime
)
ENGINE = MergeTree
ORDER BY id;

INSERT INTO demo.events VALUES
  (1, 'page_view', '2025-01-15 09:00:00'),
  (2, 'signup', '2025-01-15 09:05:00'),
  (3, 'purchase', '2025-01-15 09:12:00');