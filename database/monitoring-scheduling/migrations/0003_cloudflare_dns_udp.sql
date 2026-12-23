-- Companion to database/monitoring/migrations/0003_cloudflare_dns_udp.sql.
-- Schedules live in their own D1 database with no foreign key to monitors, so
-- the retired tcp schedule has to be removed explicitly or the coordinator would
-- keep dispatching checks for a monitor that no longer exists.

DELETE FROM schedules WHERE id = 'schedule:cloudflare-dns-tcp';
