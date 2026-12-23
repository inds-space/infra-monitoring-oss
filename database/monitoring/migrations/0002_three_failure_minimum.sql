UPDATE monitors
SET failure_threshold = 3,
    updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE failure_threshold < 3;
