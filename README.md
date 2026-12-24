# Infra Monitoring

Track service availability and device presence with Cloudflare Workers, a Rust agent and an optional AWS Lambda for UDP. A public status page shows component health and 30 days of history. Separate views let operators inspect failures and manage checks.

## How a check runs

1. A Durable Object sets an alarm for the next scheduled check or device deadline. Each schedule has a fixed anchor and interval. A late alarm runs only the latest missed slot of each schedule, so a delay cannot skip a monitor, shift future checks or cause a burst of catch-up traffic.
2. The coordinator claims the occurrence and dispatches HTTP and TCP checks to Workers. UDP probes go to Lambda with a signed request. The Rust agent sends WebSocket heartbeats for devices that cannot accept inbound connections.
3. Healthy probes write the latest result and daily totals directly to D1. Failures and recoveries go through incident processing. A device counts as down after it misses as many heartbeat deadlines in a row as its failure threshold, whether its agent stopped cleanly or lost its connection. A 60-second confirmation window suppresses notifications for short outages. Failed notifications are retried with increasing delays, up to 15 minutes apart, for as long as the outage lasts.

For example, a monitor anchored at 12:00 with a 30-second interval keeps its 12:01:00 slot even if the previous alarm fires at 12:00:37.

## Check the source

Use Node.js 24, npm and stable Rust with Cargo. These checks use local D1 storage and dry-run Worker builds.

```sh
npm ci
npm test
npm run check:workers
cargo test --locked --manifest-path agent/Cargo.toml
```

## Configure an installation

This is a source release. The sample checks, schedules and notification rules start disabled.

1. Create two D1 databases. Apply the corresponding schema.sql in database/monitoring and database/monitoring-scheduling. Optionally load each seed.sql once. Migrations are for older installations. Reapplying the seeds resets the example checks.
2. Replace the two placeholder database IDs in workers/*/wrangler.jsonc. Replace example.com hosts in the Worker configs, source, agent and installers. Update the host assertions in tests/repository.test.mjs to match.
3. Protect both monitoring.example.com and dash.monitoring.example.com with Cloudflare Access **before** routing traffic. The application trusts identity headers from Access. Restrict the admin host to administrators, keep alternate ingress disabled and leave DEV_BYPASS_ACCESS unset. Only new.status.example.com is intended for public use.
4. Set the same high-entropy INTERNAL_ADMIN_TOKEN secret on the coordinator and status Workers. Connect the four Workers using the service names in their configs. Keep the coordinator and probe Workers internal. Configure DISCORD_WEBHOOK only if using Discord.
5. Call POST /internal/bootstrap through a private service binding to the coordinator with the admin bearer token. This schedules alarms and returns the UDP public JWK. For UDP, supply its n and e as MonitorPublicModulus and MonitorPublicExponent in aws/udp-monitoring/template.json, supply your Lambda execution role ARN and set UDP_FUNCTION_URL on the coordinator. Leave UDP disabled if unused.
6. Enable a monitor and its matching schedule, then call bootstrap again. For device presence, create a presence monitor and configure MONITOR_AGENT_ID, MONITOR_AGENT_TOKEN and MONITOR_AGENT_ENDPOINT on the device. Use your public status host with the /agent/ws path over WSS.

Agent updates default to off. Setting MONITOR_AGENT_AUTO_UPDATE=1 allows the agent to install binaries from this repository's GitHub releases. Fork maintainers should change the release URL before opting in.

## License

[MIT](LICENSE)
