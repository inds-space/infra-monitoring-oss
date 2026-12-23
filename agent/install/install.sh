#!/usr/bin/env bash
set -euo pipefail

: "${MONITOR_AGENT_ID:?MONITOR_AGENT_ID is required}"
: "${MONITOR_AGENT_TOKEN:?MONITOR_AGENT_TOKEN is required}"

source_binary="${1:-$(dirname "$0")/monitor-agent}"
install -m 0755 "$source_binary" /usr/local/bin/monitor-agent
install -m 0600 /dev/null /etc/monitor-agent.env
{
  printf 'MONITOR_AGENT_ID=%q\n' "$MONITOR_AGENT_ID"
  printf 'MONITOR_AGENT_TOKEN=%q\n' "$MONITOR_AGENT_TOKEN"
  printf 'MONITOR_AGENT_ENDPOINT=%q\n' "${MONITOR_AGENT_ENDPOINT:-wss://new.status.example.com/agent/ws}"
  if [[ -n "${MONITOR_AGENT_GITHUB_TOKEN:-}" ]]; then
    printf 'MONITOR_AGENT_GITHUB_TOKEN=%q\n' "$MONITOR_AGENT_GITHUB_TOKEN"
  fi
} > /etc/monitor-agent.env

install -m 0644 /dev/stdin /etc/systemd/system/monitor-agent.service <<'UNIT'
[Unit]
Description=IND's Space monitoring agent
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=/etc/monitor-agent.env
Environment=MONITOR_AGENT_SUPERVISED=1
ExecStart=/usr/local/bin/monitor-agent run
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now monitor-agent.service
