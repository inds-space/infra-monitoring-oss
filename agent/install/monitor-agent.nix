{ config, lib, ... }:

let
  cfg = config.services.monitor-agent;
in
{
  options.services.monitor-agent = {
    enable = lib.mkEnableOption "IND's Space monitoring agent";
    binary = lib.mkOption {
      type = lib.types.str;
      default = "/usr/local/bin/monitor-agent";
      description = "Absolute path to the monitor-agent binary.";
    };
    environmentFile = lib.mkOption {
      type = lib.types.str;
      default = "/run/secrets/monitor-agent.env";
      description = "Credential environment file managed outside the Nix store.";
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.services.monitor-agent = {
      description = "IND's Space monitoring agent";
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      serviceConfig = {
        EnvironmentFile = cfg.environmentFile;
        Environment = "MONITOR_AGENT_SUPERVISED=1";
        ExecStart = "${cfg.binary} run";
        Restart = "always";
        RestartSec = 5;
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
      };
    };
  };
}
