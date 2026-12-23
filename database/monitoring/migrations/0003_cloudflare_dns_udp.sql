-- Cloudflare Workers refuse `connect()` to Cloudflare-owned addresses, so the
-- `cloudflare-dns-tcp` monitor could never succeed: every check returned
-- "proxy request failed, cannot connect to the specified address", which drove
-- the shared `component:cloudflare-dns` to DOWN on the public status page and
-- held a critical incident open. 1.1.1.1:53 was reachable throughout.
--
-- Drop the monitor. Its ON DELETE CASCADE clears the poisoned monitor_state,
-- latest_results, uptime_daily rows (which had pinned the component near 50%
-- uptime) and the stuck incident with its events and notification records.
-- The replacement `cloudflare-dns-udp` monitor arrives with seed.sql and runs a
-- real DNS query from the AWS Lambda, which has no such egress restriction.

DELETE FROM monitors WHERE id = 'cloudflare-dns-tcp';
